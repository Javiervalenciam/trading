import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VenueBinancePaper } from "../src/venue/binancePaper.js";
import {
  FuenteRest,
  FuenteWS,
  normalizarSimbolo,
  type FuenteMercado,
  type SnapshotLibro,
  type TradeBinance,
} from "../src/venue/binanceFuentes.js";
import { RegistroOperaciones } from "../src/operaciones/registro.js";
import { NotificadorOperaciones } from "../src/telegram/notificador.js";
import { cargarConfig } from "../src/config/index.js";
import { evaluarGuardias } from "../src/seguridad/guardias.js";
import type { Trader } from "../src/loop/trader.js";
import type { EventoBloque } from "../src/types.js";

class FuenteFalsa implements FuenteMercado {
  readonly tipo = "rest" as const;
  l: SnapshotLibro | null = null;
  cola: TradeBinance[] = [];
  async iniciar() {}
  detener() {}
  libro() {
    return this.l;
  }
  drenarTrades() {
    const x = this.cola;
    this.cola = [];
    return x;
  }
}

const exchangeInfo = () =>
  new Response(
    JSON.stringify({
      symbols: [
        {
          status: "TRADING",
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.01" },
            { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
            { filterType: "NOTIONAL", minNotional: "5" },
          ],
        },
      ],
    }),
  );

async function venueDePrueba(comisionBps = 10) {
  const fuente = new FuenteFalsa();
  let t = 1_000_000;
  const avanzar = (ms: number) => (t += ms);
  const venue = new VenueBinancePaper({
    par: "BTC-USDT",
    comisionBps,
    fuente,
    fetchImpl: async () => exchangeInfo(),
    ahora: () => t,
    latenciaMs: 150,
  });
  const silencio = console.log;
  console.log = () => {};
  await venue.iniciar();
  console.log = silencio;
  const poner = (bid = 99.9, ask = 100.1) => {
    fuente.l = { bids: [{ precio: bid, tamano: 5 }], asks: [{ precio: ask, tamano: 5 }], ts: t };
  };
  poner();
  await venue.leerLibro();
  return { venue, fuente, poner, avanzar, ahora: () => t };
}

const trade = (ts: number, precio: number, tamano: number, lado: "compra" | "venta"): TradeBinance => ({
  id: ts,
  ts,
  precio,
  tamano,
  lado,
});

// ---------------------------------------------------------------- símbolo

test("símbolo: normaliza BTC-USDT y rechaza entradas peligrosas", () => {
  assert.equal(normalizarSimbolo("btc-usdt"), "BTCUSDT");
  assert.throws(() => normalizarSimbolo("../etc/passwd"));
  assert.throws(() => normalizarSimbolo("BTCUSDT?x=1"));
  assert.throws(() => normalizarSimbolo("AB"));
});

// ------------------------------------------------------------ venue paper

test("paper: lee tick y paso del par desde exchangeInfo", async () => {
  const { venue } = await venueDePrueba();
  assert.equal(venue.tamTick, 0.01);
  assert.equal(venue.par, "BTCUSDT");
  assert.equal(venue.dryRun, true);
});

test("paper: una orden post-only que cruzaría el libro se rechaza", async () => {
  const { venue } = await venueDePrueba();
  const o = await venue.colocar({ lado: "compra", precio: 100.1, tamano: 1, cancelar: [] });
  assert.equal(o.estado, "revertida");
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("paper: rechaza órdenes por debajo del notional mínimo", async () => {
  const { venue } = await venueDePrueba();
  const o = await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.01, cancelar: [] }); // ~1 USD < 5
  assert.equal(o.estado, "revertida");
});

test("paper: fill conservador — igualar el precio NO rellena; cruzarlo estrictamente SÍ, con comisión", async () => {
  const { venue, fuente, poner, avanzar, ahora } = await venueDePrueba(10);
  const o = await venue.colocar({ lado: "compra", precio: 99.95, tamano: 1, cancelar: [] });
  assert.equal(o.estado, "simulada");
  avanzar(500); // supera la latencia simulada

  // Un vendedor agresor al MISMO precio: asumimos cola por delante ⇒ sin fill.
  fuente.cola.push(trade(ahora(), 99.95, 5, "venta"));
  poner();
  await venue.leerLibro();
  assert.deepEqual(await venue.leerFills(), []);

  // Un vendedor agresor a un precio ESTRICTAMENTE menor ⇒ nos rellenan.
  fuente.cola.push(trade(ahora(), 99.9, 1, "venta"));
  poner();
  await venue.leerLibro();
  const fills = await venue.leerFills();
  assert.equal(fills.length, 1);
  assert.equal(fills[0]!.precio, 99.95);
  assert.ok(Math.abs((fills[0]!.comisionUsd ?? 0) - 0.09995) < 1e-9, "comisión = precio × tamaño × 10 bps");
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("paper: los trades anteriores a la latencia simulada no cuentan", async () => {
  const { venue, fuente, poner, ahora } = await venueDePrueba();
  await venue.colocar({ lado: "compra", precio: 99.95, tamano: 1, cancelar: [] });
  fuente.cola.push(trade(ahora() + 10, 99.0, 10, "venta")); // dentro de los 150 ms de latencia
  poner();
  await venue.leerLibro();
  assert.deepEqual(await venue.leerFills(), []);
});

test("paper: solo se rellena cuando el volumen que cruzó alcanza el tamaño de la orden", async () => {
  const { venue, fuente, poner, avanzar, ahora } = await venueDePrueba();
  await venue.colocar({ lado: "compra", precio: 99.95, tamano: 1, cancelar: [] });
  avanzar(500);
  fuente.cola.push(trade(ahora(), 99.9, 0.4, "venta"));
  poner();
  await venue.leerLibro();
  assert.deepEqual(await venue.leerFills(), []);
  fuente.cola.push(trade(ahora(), 99.9, 0.7, "venta"));
  poner();
  await venue.leerLibro();
  assert.equal((await venue.leerFills()).length, 1);
});

test("paper: una venta se rellena con un agresor comprador a precio estrictamente mayor", async () => {
  const { venue, fuente, poner, avanzar, ahora } = await venueDePrueba();
  await venue.colocar({ lado: "venta", precio: 100.05, tamano: 1, cancelar: [] });
  avanzar(500);
  fuente.cola.push(trade(ahora(), 100.1, 1, "compra"));
  poner();
  await venue.leerLibro();
  assert.equal((await venue.leerFills())[0]?.lado, "venta");
});

test("paper: cancelar quita la orden y cancelarTodo vacía el libro", async () => {
  const { venue } = await venueDePrueba();
  const a = await venue.colocar({ lado: "compra", precio: 99.9, tamano: 1, cancelar: [] });
  const b = await venue.colocar({ lado: "compra", precio: 99.8, tamano: 1, cancelar: [a.orderId!] });
  assert.deepEqual(venue.ordenesVivas(), [b.orderId]);
  await venue.cancelarTodo();
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("paper: un feed obsoleto lanza error (el respaldo del trader lo gestiona)", async () => {
  const { venue, avanzar } = await venueDePrueba();
  avanzar(10_000);
  await assert.rejects(() => venue.leerLibro(), /obsoleto/);
});

test("paper: rechaza una comisión absurda", () => {
  assert.throws(() => new VenueBinancePaper({ par: "BTCUSDT", comisionBps: 500, fuente: new FuenteFalsa() }));
});

// ------------------------------------------------------------- fuentes

test("WebSocket: interpreta aggTrade (lado del agresor) y libro parcial", () => {
  class WSFalso {
    onopen = null;
    onmessage = null;
    onclose = null;
    onerror = null;
    close() {}
  }
  const f = new FuenteWS("BTCUSDT", WSFalso as never, () => 42);
  f.alMensaje(JSON.stringify({ stream: "btcusdt@aggTrade", data: { e: "aggTrade", a: 7, p: "100.5", q: "0.2", T: 123, m: true } }));
  f.alMensaje(JSON.stringify({ stream: "btcusdt@aggTrade", data: { e: "aggTrade", a: 8, p: "100.6", q: "0.1", T: 124, m: false } }));
  f.alMensaje(JSON.stringify({ stream: "btcusdt@depth10@100ms", data: { lastUpdateId: 1, bids: [["100", "2"]], asks: [["101", "3"]] } }));
  f.alMensaje("no es json");
  const t = f.drenarTrades();
  assert.equal(t[0]!.lado, "venta"); // m=true ⇒ el comprador era maker ⇒ agresor vendedor
  assert.equal(t[1]!.lado, "compra");
  assert.deepEqual(f.libro(), { bids: [{ precio: 100, tamano: 2 }], asks: [{ precio: 101, tamano: 3 }], ts: 42 });
  assert.deepEqual(f.drenarTrades(), []);
});

test("REST: el primer ciclo fija el punto de partida y el 429 pausa las peticiones", async () => {
  let llamadas = 0;
  let modo: "ok" | "429" = "ok";
  let reloj = 0;
  const http = async (url: string) => {
    llamadas++;
    if (modo === "429") return new Response("", { status: 429, headers: { "retry-after": "30" } });
    if (url.includes("/depth")) return new Response(JSON.stringify({ bids: [["100", "1"]], asks: [["101", "1"]] }));
    return new Response(JSON.stringify([{ a: 10, p: "100", q: "1", T: 1, m: false }]));
  };
  const f = new FuenteRest("BTCUSDT", 1_000, http, () => reloj);
  await f.ciclo();
  assert.deepEqual(f.drenarTrades(), [], "el primer ciclo no devuelve trades históricos");
  await f.ciclo();
  assert.equal(f.drenarTrades().length, 1);

  modo = "429";
  await assert.rejects(() => f.ciclo(), /limita/);
  const antes = llamadas;
  reloj += 1_000; // dentro de los 30 s de pausa
  await f.ciclo();
  assert.equal(llamadas, antes, "no se hacen peticiones mientras dura la pausa");
});

// --------------------------------------------------- registro y notificador

const eventoConFills = (ts: number, fills: { lado: "compra" | "venta"; precio: number; tamano: number }[], nivel = "NORMAL") =>
  ({
    bloque: 1,
    ts,
    fill: null,
    fills: fills.map((f) => ({ ...f, txHash: null, orderId: 1, simulado: true, comisionUsd: 0.1 })),
    posicion: { lado: "largo", tamano: 2, precioEntrada: 100, pnlNoRealizadoUsd: 0 },
    totales: { pnlUsd: -0.2 },
    nivelRespaldo: nivel,
  }) as unknown as EventoBloque;

test("registro: guarda cada fill en JSONL y conserva las últimas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ops-"));
  try {
    const r = new RegistroOperaciones(dir);
    const ops = await r.registrar(
      eventoConFills(1_700_000_000_000, [
        { lado: "compra", precio: 100, tamano: 1 },
        { lado: "venta", precio: 101, tamano: 1 },
      ]),
    );
    assert.equal(ops.length, 2);
    const lineas = (await readFile(join(dir, "operaciones.jsonl"), "utf8")).trim().split("\n");
    assert.equal(lineas.length, 2);
    assert.equal(JSON.parse(lineas[0]!).lado, "compra");
    assert.equal(r.ultimas(1)[0]?.lado, "venta");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function notificadorDePrueba(resumenMs = 60_000) {
  const enviados: string[] = [];
  let t = 0;
  const trader = {
    resumen: {
      dryRun: true,
      inventario: 2,
      nivelRespaldo: "NORMAL",
      totales: { bloques: 100, cotizaciones: 40, fills: 3, pnlUsd: -1.5, pnlPct: -0.15, comisionesUsd: 0.3 },
    },
  } as unknown as Trader;
  const n = new NotificadorOperaciones({
    enviar: async (x) => void enviados.push(x),
    trader,
    par: "BTCUSDT",
    agruparMs: 30_000,
    resumenMs,
    ahora: () => t,
  });
  return { n, enviados, avanzar: (ms: number) => (t += ms) };
}

test("notificador: agrupa las operaciones en un solo mensaje cada 30 s", async () => {
  const { n, enviados, avanzar } = notificadorDePrueba(0);
  const e1 = eventoConFills(1_700_000_000_000, [{ lado: "compra", precio: 100, tamano: 1 }]);
  const e2 = eventoConFills(1_700_000_001_000, [{ lado: "venta", precio: 101, tamano: 1 }]);
  // Las operaciones se construyen a mano para no depender del disco:
  n.encolar(e1, [{ ts: 1, bloque: 1, lado: "compra", precio: 100, tamano: 1, comisionUsd: 0.1, posicion: 1, pnlUsd: 0 }]);
  n.encolar(e2, [{ ts: 2, bloque: 2, lado: "venta", precio: 101, tamano: 1, comisionUsd: 0.1, posicion: 0, pnlUsd: 0.8 }]);
  avanzar(10_000);
  await n.tic();
  assert.equal(enviados.length, 0, "aún no han pasado 30 s");
  avanzar(21_000);
  await n.tic();
  assert.equal(enviados.length, 1);
  assert.match(enviados[0]!, /2 nuevas operaciones/);
  assert.match(enviados[0]!, /Compró/);
  assert.match(enviados[0]!, /Vendió/);
});

test("notificador: resumen periódico y aviso inmediato si el respaldo se degrada", async () => {
  const { n, enviados, avanzar } = notificadorDePrueba(60_000);
  avanzar(61_000);
  await n.tic();
  assert.match(enviados[0]!, /Resumen · BTC ·/);
  assert.match(enviados[0]!, /Dinero ficticio/);
  assert.match(enviados[0]!, /Resultado: <b>−1,50 USD<\/b>/);
  assert.match(enviados[0]!, /Comisiones: 0,30 USD/);

  n.encolar(eventoConFills(1, [], "PAUSA"), []);
  await Promise.resolve();
  assert.ok(enviados.some((m) => m.includes("Atención") && m.includes("No llegan datos")));
});

// ---------------------------------------------------------------- guardia

test("guardias: comisión simulada fuera de rango en binance-paper bloquea; muy baja avisa", () => {
  const c = structuredClone(cargarConfig());
  c.mercado.venue = "binance-paper";
  c.mercado.comisionMakerBps = 500;
  assert.ok(evaluarGuardias(c, {}).errores.some((e) => e.includes("FEE_MAKER_BPS")));
  c.mercado.comisionMakerBps = 1;
  const r = evaluarGuardias(c, {});
  assert.deepEqual(r.errores, []);
  assert.ok(r.avisos.some((a) => a.includes("FEE_MAKER_BPS")));
});
