import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ComiteIA,
  consolidar,
  resumirMercado,
  validarOpinion,
  type Directriz,
  type Opinion,
} from "../src/cerebro/comite.js";
import {
  ErrorLimiteIA,
  ProveedorCompatibleOpenAI,
  ProveedorGemini,
  motivoUrlInvalida,
  type ProveedorIA,
} from "../src/cerebro/proveedores.js";
import { cargarConfig } from "../src/config/index.js";
import { evaluarGuardias } from "../src/seguridad/guardias.js";
import { esc, num, usd } from "../src/telegram/formato.js";
import { explicarUltima, mensajeIA } from "../src/telegram/mensajes.js";
import type { Trader } from "../src/loop/trader.js";
import type { EventoBloque } from "../src/types.js";

const CLAVE = "clave-de-prueba-0123456789abcdef";

const op = (postura: Opinion["postura"], confianza: number, sesgo: Opinion["sesgo"] = "neutral"): Opinion => ({
  analista: "x",
  proveedor: "p",
  postura,
  confianza,
  sesgo,
  razon: "r",
});

// ---------------------------------------------------------------- validación

test("validación: acepta una opinión correcta y recorta la confianza a [0, 1]", () => {
  const o = validarOpinion({ postura: "prudente", confianza: 7, sesgo: "bajista", razon: "Tendencia bajista fuerte" }, "riesgo", "Gemini");
  assert.deepEqual(o, { analista: "riesgo", proveedor: "Gemini", postura: "prudente", confianza: 1, sesgo: "bajista", razon: "Tendencia bajista fuerte" });
});

test("validación: rechaza posturas inventadas (la IA no puede pedir 'comprar todo')", () => {
  for (const malo of [
    { postura: "comprar", confianza: 0.9 },
    { postura: "agresivo", confianza: 0.9 },
    { postura: "normal" }, // sin confianza
    "texto suelto",
    null,
    [1, 2, 3],
  ]) {
    assert.equal(validarOpinion(malo, "a", "p"), null, JSON.stringify(malo));
  }
});

test("validación: la razón se limpia de caracteres de control y se recorta a 200", () => {
  const o = validarOpinion({ postura: "normal", confianza: 0.5, razon: "a\u0000b\nc" + "x".repeat(500) }, "a", "p")!;
  assert.ok(!/[\u0000-\u001f]/.test(o.razon));
  assert.equal(o.razon.length, 200);
});

// ---------------------------------------------------------------- juez

test("juez: unanimidad normal → normal ×1", () => {
  const d = consolidar([op("normal", 0.8), op("normal", 0.6), op("normal", 0.9)])!;
  assert.equal(d.modo, "normal");
  assert.equal(d.multiplicador, 1);
});

test("juez: una pausa con confianza alta basta para pausar", () => {
  assert.equal(consolidar([op("normal", 0.9), op("normal", 0.9), op("pausar", 0.8)])!.modo, "pausar");
});

test("juez: mayoría ponderada de prudencia → prudente ×0,5", () => {
  const d = consolidar([op("prudente", 0.8), op("pausar", 0.3), op("normal", 0.5)])!;
  assert.equal(d.modo, "prudente");
  assert.equal(d.multiplicador, 0.5);
});

test("juez: el multiplicador NUNCA supera 1 (la IA no puede aumentar el riesgo)", () => {
  for (const combo of [[op("normal", 1)], [op("prudente", 1)], [op("pausar", 1)], [op("normal", 0), op("prudente", 0)]]) {
    const d = consolidar(combo)!;
    assert.ok(d.multiplicador >= 0 && d.multiplicador <= 1);
  }
  assert.equal(consolidar([]), null, "sin opiniones no hay directriz");
});

// ---------------------------------------------------------------- proveedores

test("proveedores: lista blanca de hosts; https salvo en localhost", () => {
  assert.equal(motivoUrlInvalida("https://openrouter.ai/api/v1"), null);
  assert.equal(motivoUrlInvalida("http://127.0.0.1:11434/v1"), null);
  assert.match(motivoUrlInvalida("https://openrouter.ai.evil.com/v1")!, /lista blanca/);
  assert.match(motivoUrlInvalida("http://api.openai.com/v1")!, /https/);
  assert.match(motivoUrlInvalida("https://u:p@api.openai.com/v1")!, /credenciales/);
});

test("Gemini: clave en cabecera (nunca en la URL), JSON pedido y respuesta parseada", async () => {
  let url = "";
  let init: RequestInit | undefined;
  const p = new ProveedorGemini(CLAVE, "gemini-flash-latest", 5_000, async (u, i) => {
    url = u;
    init = i;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '```json\n{"postura":"normal","confianza":0.6}\n```' }] } }] }));
  });
  const r = await p.pedirJSON("sistema", "usuario");
  assert.deepEqual(r, { postura: "normal", confianza: 0.6 });
  assert.ok(url.startsWith("https://generativelanguage.googleapis.com/"));
  assert.ok(!url.includes(CLAVE));
  assert.equal((init!.headers as Record<string, string>)["x-goog-api-key"], CLAVE);
  assert.equal(JSON.parse(String(init!.body)).generationConfig.responseMimeType, "application/json");
});

test("Gemini: si el modelo principal está saturado (503) pasa al de respaldo; con 429 no", async () => {
  const pedidos: string[] = [];
  let estado = 503;
  const p = new ProveedorGemini(CLAVE, "gemini-flash-latest", 5_000, async (u) => {
    const modelo = decodeURIComponent(u.split("/models/")[1]!.split(":")[0]!);
    pedidos.push(modelo);
    if (modelo === "gemini-flash-latest") return new Response("{}", { status: estado });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"postura":"normal","confianza":0.5}' }] } }] }));
  });
  assert.deepEqual(await p.pedirJSON("s", "u"), { postura: "normal", confianza: 0.5 });
  assert.deepEqual(pedidos, ["gemini-flash-latest", "gemini-flash-lite-latest"]);
  estado = 429;
  pedidos.length = 0;
  await assert.rejects(() => p.pedirJSON("s", "u"), ErrorLimiteIA);
  assert.deepEqual(pedidos, ["gemini-flash-latest"], "sin cuota no se gasta otra petición");
});

test("compatible OpenAI: Bearer en cabecera y 429 se convierte en ErrorLimiteIA", async () => {
  let cab: Record<string, string> = {};
  const p = new ProveedorCompatibleOpenAI("https://openrouter.ai/api/v1", CLAVE, "nousresearch/hermes-4-70b", 5_000, async (_u, i) => {
    cab = i!.headers as Record<string, string>;
    return new Response("{}", { status: 429 });
  });
  await assert.rejects(() => p.pedirJSON("s", "u"), ErrorLimiteIA);
  assert.equal(cab.authorization, `Bearer ${CLAVE}`);
  assert.throws(() => new ProveedorCompatibleOpenAI("https://evil.example/v1", CLAVE, "m"), /lista blanca/);
});

// ---------------------------------------------------------------- comité

function evento(ts: number, mid: number): EventoBloque {
  return {
    ts,
    bloque: ts,
    estado: { mid, spreadBps: 20, volRealizadaBps: 5, desequilibrio: 0.1, flujoComprador: 0.5, desviacionVwapBps: 1, ratioInventario: 0.2, drawdown: 0 },
    juicios: { toxicidadFlujo: 0.3, probAlza: 0.5 },
    decision: { accion: "mantener" },
    vetos: [],
    fills: [],
    totales: { pnlUsd: -1, comisionesUsd: 0.5 },
    nivelRespaldo: "NORMAL",
  } as unknown as EventoBloque;
}

test("resumen del mercado: solo números del pasado, cambios por ventana", () => {
  const t0 = 1_000_000_000;
  const evs = Array.from({ length: 61 }, (_, i) => evento(t0 + i * 60_000, 100 + i)); // +1 por minuto
  const r = resumirMercado(evs, "BTCUSDT", 10)!;
  assert.equal(r.precio, 160);
  assert.equal(r.cambio_pct["1m"], Number(((160 - 159) / 159 * 100).toFixed(3)));
  assert.equal(r.comision_bps_por_lado, 10);
  assert.equal(resumirMercado([], "X", 10), null);
});

function traderFalso(evs: EventoBloque[]) {
  const aplicadas: { multiplicador: number; pausar: boolean }[] = [];
  const t = {
    historialReciente: () => evs,
    fijarDirectrizIA: (d: { multiplicador: number; pausar: boolean }) => void aplicadas.push(d),
  } as unknown as Trader;
  return { t, aplicadas };
}

const proveedor = (respuesta: unknown | Error): ProveedorIA => ({
  nombre: "falso",
  pedirJSON: async () => {
    if (respuesta instanceof Error) throw respuesta;
    return respuesta;
  },
});

test("comité: aplica la directriz al trader y avisa solo cuando cambia el modo", async () => {
  const { t, aplicadas } = traderFalso([evento(1, 100), evento(2, 101)]);
  const avisos: string[] = [];
  let ahora = 10_000;
  const c = new ComiteIA({
    proveedores: [proveedor({ postura: "prudente", confianza: 0.9, sesgo: "bajista", razon: "cae" })],
    trader: t,
    par: "BTCUSDT",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: (d, anterior, motivo) => void avisos.push(`${motivo}:${anterior}->${d?.modo ?? "normal"}`),
    ahora: () => ahora,
  });
  const d = await c.revisar();
  assert.equal(d?.modo, "prudente");
  assert.equal(d?.opiniones.length, 3, "los 3 analistas, repartidos entre los proveedores");
  assert.deepEqual(aplicadas.at(-1), { multiplicador: 0.5, pausar: false });
  ahora += 600_000;
  await c.revisar();
  assert.deepEqual(avisos, ["cambio:normal->prudente"], "sin cambio no hay aviso nuevo");
});

test("comité: más cerebros = más analistas (3 a 5) y la asignación rota cada ronda", async () => {
  const { t } = traderFalso([evento(1, 100)]);
  const uso: string[][] = [];
  let ronda: string[] = [];
  const prov = (n: string): ProveedorIA => ({
    nombre: n,
    pedirJSON: async (sistema) => {
      ronda.push(`${n}:${/TU ROL: ([^.]+)/.exec(sistema)?.[1]}`);
      return { postura: "normal", confianza: 0.5 };
    },
  });
  let ahora = 0;
  const c = new ComiteIA({
    proveedores: ["A", "B", "C", "D", "E"].map(prov),
    trader: t,
    par: "BTCUSDT",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: () => {},
    ahora: () => ahora,
  });
  for (let i = 0; i < 2; i++) {
    ronda = [];
    const d = await c.revisar();
    assert.equal(d?.opiniones.length, 5, "5 cerebros → 5 analistas");
    uso.push(ronda.sort());
    ahora += 600_000;
  }
  assert.notDeepEqual(uso[0], uso[1], "la ronda siguiente reparte distinto");
  assert.equal(new Set(uso[0]!.map((x) => x.split(":")[0])).size, 5, "cada cerebro atiende a un analista distinto");
});

test("comité: un cerebro que falla 3 veces seguidas descansa y sus analistas pasan a los sanos", async () => {
  const { t } = traderFalso([evento(1, 100)]);
  let ahora = 0;
  const usados: string[] = [];
  const bueno = (n: string): ProveedorIA => ({ nombre: n, pedirJSON: async () => (usados.push(n), { postura: "normal", confianza: 0.5 }) });
  const malo: ProveedorIA = { nombre: "malo", pedirJSON: async () => (usados.push("malo"), Promise.reject(new Error("timeout"))) };
  const c = new ComiteIA({ proveedores: [bueno("A"), bueno("B"), malo], trader: t, par: "X", comisionBps: 10, intervaloMs: 600_000, avisar: () => {}, ahora: () => ahora });
  const e = console.error;
  const w = console.warn;
  console.error = console.warn = () => {};
  for (let i = 0; i < 3; i++) {
    await c.revisar();
    ahora += 600_000;
  }
  usados.length = 0;
  const d = await c.revisar();
  console.error = e;
  console.warn = w;
  assert.ok(!usados.includes("malo"), "el cerebro que falla ya no recibe trabajo");
  assert.equal(d?.opiniones.length, 3, "los 3 analistas siguen trabajando con los cerebros sanos");
  assert.ok(c.proveedores.includes("malo (descansando)"));
});

test("comité: si la IA deja de responder, la directriz caduca y vuelve a normal (fallo seguro)", async () => {
  const { t, aplicadas } = traderFalso([evento(1, 100)]);
  const avisos: string[] = [];
  let ahora = 0;
  let respuesta: unknown = { postura: "pausar", confianza: 0.9 };
  const c = new ComiteIA({
    proveedores: [{ nombre: "x", pedirJSON: async () => { if (respuesta instanceof Error) throw respuesta; return respuesta; } }],
    trader: t,
    par: "BTCUSDT",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: (_d, _a, motivo) => void avisos.push(motivo),
    ahora: () => ahora,
  });
  const e = console.error;
  console.error = () => {};
  await c.revisar();
  assert.deepEqual(aplicadas.at(-1), { multiplicador: 0, pausar: true });
  respuesta = new Error("sin conexión");
  ahora += 600_000 * 3; // pasan 30 min sin respuestas válidas
  await c.revisar();
  console.error = e;
  assert.deepEqual(aplicadas.at(-1), { multiplicador: 1, pausar: false });
  assert.deepEqual(avisos, ["cambio", "caducada"]);
});

test("comité: un JSON malicioso o roto se descarta sin efecto", async () => {
  const { t, aplicadas } = traderFalso([evento(1, 100)]);
  const c = new ComiteIA({
    proveedores: [proveedor({ postura: "<b>comprar todo</b>", confianza: 1, multiplicador: 50 })],
    trader: t,
    par: "BTCUSDT",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: () => {},
  });
  assert.equal(await c.revisar(), null);
  assert.deepEqual(aplicadas, []);
});

test("comité: sin cuota (429) espera más antes de volver a preguntar", async () => {
  const { t } = traderFalso([evento(1, 100)]);
  let llamadas = 0;
  let ahora = 0;
  const c = new ComiteIA({
    proveedores: [{ nombre: "x", pedirJSON: async () => { llamadas++; throw new ErrorLimiteIA("429"); } }],
    trader: t,
    par: "BTCUSDT",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: () => {},
    ahora: () => ahora,
  });
  const e = console.error;
  console.error = () => {};
  await c.revisar();
  const tras1 = llamadas;
  ahora += 600_000; // un intervalo: todavía en espera (backoff ×2)
  await c.revisar();
  console.error = e;
  assert.equal(llamadas, tras1, "no vuelve a gastar cuota durante la espera");
});

// ---------------------------------------------------------------- guardias y mensajes

test("guardias: proveedor de IA fuera de la lista blanca o intervalo absurdo bloquea", () => {
  const c = structuredClone(cargarConfig());
  c.cerebro.compatibles = [
    { prefijo: "IA_COMPATIBLE", url: "https://openrouter.ai/api/v1", apiKey: CLAVE, modelo: "nousresearch/hermes-4-405b" },
    { prefijo: "IA_COMPATIBLE2", url: "https://evil.example/v1", apiKey: CLAVE, modelo: "m" },
  ];
  const r = evaluarGuardias(c, {});
  assert.ok(r.errores.some((e) => e.includes("IA_COMPATIBLE2_URL")), "el segundo proveedor también se valida");
  assert.ok(!r.errores.some((e) => e.startsWith("IA_COMPATIBLE_URL")), "el primero (OpenRouter) es válido");
  c.cerebro.compatibles = [];
  c.cerebro.geminiApiKey = CLAVE;
  c.cerebro.intervaloMin = 0.1;
  assert.ok(evaluarGuardias(c, {}).errores.some((e) => e.includes("CEREBRO_INTERVALO_MIN")));
});

test("mensajes: todo texto de la IA se escapa (no puede inyectar HTML en Telegram)", () => {
  const d: Directriz = {
    modo: "prudente",
    multiplicador: 0.5,
    sesgo: "neutral",
    ts: 0,
    opiniones: [{ analista: "riesgo", proveedor: "x<script>", postura: "prudente", confianza: 0.8, sesgo: "neutral", razon: '<a href="http://evil">clic</a>' }],
  };
  const m = mensajeIA(d, ["<b>falso</b>"], 10);
  assert.ok(!m.includes("<a href"));
  assert.ok(m.includes("&lt;a href"));
  assert.ok(!m.includes("<b>falso</b>"));
});

test("mensajes: formato español y escape básico", () => {
  assert.equal(num(1234.5), "1.234,50");
  assert.equal(usd(-0.456), "−0,46 USD");
  assert.equal(usd(0.001), "0,00 USD");
  assert.equal(esc("a<b>&c"), "a&lt;b&gt;&amp;c");
  const t = { instantanea: { ts: 0, bloque: 1, decision: { accion: "mantener", motivo: "<x>" }, vetos: ["RARO: <y>"], estado: { mid: 1, spreadBps: 1 }, juicios: null, orden: null } } as unknown as Trader;
  const u = explicarUltima(t);
  assert.ok(!u.includes("<y>") && u.includes("&lt;y&gt;"));
});
