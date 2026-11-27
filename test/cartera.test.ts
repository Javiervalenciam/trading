import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Billetera, parsearSaldos } from "../src/cartera/billetera.js";
import { SelectorCerebros } from "../src/cerebro/selector.js";
import { ANALISTA_UNICO, ComiteIA, huellaMercado } from "../src/cerebro/comite.js";
import { ErrorLimiteIA, type ProveedorIA } from "../src/cerebro/proveedores.js";
import { ejecutarComando } from "../src/telegram/mensajes.js";
import type { TraderLike } from "../src/loop/trader.js";

const tmp = () => mkdtempSync(join(tmpdir(), "cartera-"));

test("cartera: parsea saldos y descarta entradas raras", () => {
  assert.deepEqual(parsearSaldos("XRP:2.5, bnb=0.004 ; WLD:30, <b>:1, MAL:-3"), { XRP: 2.5, BNB: 0.004, WLD: 30 });
});

test("billetera: no vende más de lo que hay ni compra sin USDT", () => {
  const b = new Billetera({ XRP: 3, USDT: 2 }, 10);
  assert.equal(b.ajustar("XRPUSDT", "venta", 1, 5), 3, "recorta la venta al saldo");
  const compra = b.ajustar("XRPUSDT", "compra", 1, 5);
  assert.ok(compra < 2 && compra > 1.99, "solo lo que alcanza con 2 USDT y la comisión");
  assert.equal(b.sinSaldo, 2);
});

test("billetera: el USDT reservado por una compra no lo puede usar otro mercado", () => {
  const b = new Billetera({ USDT: 10 }, 0);
  assert.equal(b.ajustar("XRPUSDT", "compra", 1, 8), 8);
  assert.equal(b.ajustar("DOGEUSDT", "compra", 1, 8), 2);
  b.liberar("XRPUSDT");
  assert.equal(b.usdtLibre("DOGEUSDT"), 10);
});

test("billetera: los fills mueven saldos y cobran comisión", () => {
  const b = new Billetera({ WLD: 30, USDT: 0 }, 10);
  b.aplicarFill("WLDUSDT", { lado: "venta", precio: 0.25, tamano: 20, txHash: null, orderId: 1, simulado: true, comisionUsd: 0.005 });
  assert.equal(b.saldo("WLD"), 10);
  assert.ok(Math.abs(b.saldo("USDT") - 4.995) < 1e-9);
  assert.ok(Math.abs(b.valorUsd({ WLD: 0.25 }) - 7.495) < 1e-9);
});

test("billetera: se guarda y se retoma, salvo si cambia la cartera inicial", async () => {
  const dir = tmp();
  const b = Billetera.enDirectorio({ XRP: 3 }, 10, dir);
  b.aplicarFill("XRPUSDT", { lado: "venta", precio: 1, tamano: 1, txHash: null, orderId: 1, simulado: true, comisionUsd: 0 });
  await b.guardar();
  assert.equal(Billetera.enDirectorio({ XRP: 3 }, 10, dir).saldo("XRP"), 2);
  assert.equal(Billetera.enDirectorio({ XRP: 5 }, 10, dir).saldo("XRP"), 5);
});

const prov = (nombre: string, r: unknown = { postura: "normal", confianza: 0.5 }): ProveedorIA & { n: number } => {
  const p = {
    nombre,
    n: 0,
    pedirJSON: async () => {
      p.n++;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return p;
};

test("selector: por defecto solo el primer cerebro; on/off se recuerda", async () => {
  const dir = tmp();
  const ps = [prov("A"), prov("B"), prov("C")];
  const s = new SelectorCerebros(ps, dir);
  assert.deepEqual(s.activos().map((p) => p.nombre), ["A"]);
  await s.fijar(3, true);
  await s.fijar(1, false);
  assert.deepEqual(new SelectorCerebros(ps, dir).activos().map((p) => p.nombre), ["C"]);
  assert.deepEqual(new SelectorCerebros(ps, tmp(), "todos").activos().length, 3);
  assert.deepEqual(new SelectorCerebros(ps, tmp(), "ninguno").activos().length, 0);
});

function comite(ps: ProveedorIA[], extra: Partial<ConstructorParameters<typeof ComiteIA>[0]> = {}) {
  let datos: unknown = { m: { XRP: { p: 1, c5: 0.1, c60: 0.2, vol: 10, spr: 5, inv: 0, ops: 0, pnl: 0 } } };
  let ahora = 1_000_000;
  const c = new ComiteIA({
    proveedores: ps,
    trader: { historialReciente: () => [], fijarDirectrizIA: () => {} },
    par: "X",
    comisionBps: 10,
    intervaloMs: 600_000,
    avisar: () => {},
    analistas: [ANALISTA_UNICO],
    datos: () => datos,
    ahora: () => ahora,
    ...extra,
  });
  return { c, avanzar: (ms = 600_000) => (ahora += ms), cambiar: (d: unknown) => (datos = d) };
}

test("modo ahorro: UNA sola consulta por revisión, aunque haya varios cerebros", async () => {
  const ps = [prov("A"), prov("B"), prov("C")];
  const { c } = comite(ps);
  const d = await c.revisar();
  assert.equal(d?.opiniones.length, 1);
  assert.equal(ps.reduce((s, p) => s + p.n, 0), 1);
});

test("modo ahorro: si el mercado no cambió, no vuelve a preguntar", async () => {
  const a = prov("A");
  const { c, avanzar, cambiar } = comite([a], { saltarSinCambios: true });
  await c.revisar();
  avanzar();
  await c.revisar();
  assert.equal(a.n, 1, "segunda revisión ahorrada");
  assert.equal(c.ahorradasHoy, 1);
  cambiar({ m: { XRP: { p: 1, c5: -3, c60: -4, vol: 80, spr: 5, inv: 0.9, ops: 3, pnl: -2 } } });
  avanzar();
  await c.revisar();
  assert.equal(a.n, 2, "con cambios sí pregunta");
});

test("modo ahorro: respeta el tope diario de consultas", async () => {
  const a = prov("A");
  const { c, avanzar, cambiar } = comite([a], { maxLlamadasDia: 2 });
  for (let i = 0; i < 5; i++) {
    cambiar({ i });
    await c.revisar();
    avanzar();
  }
  assert.equal(a.n, 2);
});

test("modo ahorro: si un cerebro falla, prueba UNO más y para", async () => {
  const malo = prov("malo", new Error("caído"));
  const bueno = prov("bueno");
  const otro = prov("otro");
  const { c } = comite([malo, bueno, otro]);
  const e = console.error;
  console.error = () => {};
  const d = await c.revisar();
  console.error = e;
  assert.equal(d?.opiniones[0]?.proveedor, "bueno");
  assert.equal(otro.n, 0);
});

test("modo ahorro: con todos los cerebros apagados no gasta nada", async () => {
  const a = prov("A");
  const { c } = comite([a], { activos: () => [] });
  assert.equal(await c.revisar(), null);
  assert.equal(a.n, 0);
});

test("modo ahorro: sin cuota en todos, espera más", async () => {
  const a = prov("A", new ErrorLimiteIA("429"));
  const { c, avanzar } = comite([a]);
  const e = console.error;
  console.error = () => {};
  await c.revisar();
  avanzar();
  await c.revisar();
  console.error = e;
  assert.equal(a.n, 1);
});

test("huella: ignora el precio exacto y ruido pequeño", () => {
  const base = { m: { X: { p: 1, c5: 0.1, vol: 11, inv: 0.01, ops: 0 } } };
  assert.equal(huellaMercado(base), huellaMercado({ m: { X: { p: 1.01, c5: 0.2, vol: 12, inv: 0.02, ops: 0 } } }));
  assert.notEqual(huellaMercado(base), huellaMercado({ m: { X: { p: 1, c5: 2, vol: 11, inv: 0.01, ops: 0 } } }));
});

test("telegram: /cerebros lista y /off_N, /on_N, /ia_off cambian la selección", async () => {
  const s = new SelectorCerebros([prov("Gemini"), prov("openrouter.ai (mistral)")], tmp(), "todos");
  const trader = { resumen: { dryRun: true } } as unknown as TraderLike;
  const extras = { cerebros: { lista: () => s.lista(), fijar: (n: number, on: boolean) => s.fijar(n, on), todos: (on: boolean) => s.todos(on) } };
  assert.match(await ejecutarComando("/cerebros", trader, extras), /\/off_1/);
  assert.match(await ejecutarComando("/off_1", trader, extras), /Apagado/);
  assert.deepEqual(s.activos().map((p) => p.nombre), ["openrouter.ai (mistral)"]);
  assert.match(await ejecutarComando("/off_9", trader, extras), /No existe/);
  await ejecutarComando("/ia_off", trader, extras);
  assert.equal(s.activos().length, 0);
  await ejecutarComando("/on_2", trader, extras);
  assert.equal(s.activos().length, 1);
});
