import { test } from "node:test";
import assert from "node:assert/strict";
import { ErrorBinance, VenueBinanceTestnet, firmar } from "../src/venue/binanceTestnet.js";
import type { FuenteMercado, SnapshotLibro } from "../src/venue/binanceFuentes.js";
import { cargarConfig } from "../src/config/index.js";
import { evaluarGuardias } from "../src/seguridad/guardias.js";
import { redactar } from "../src/seguridad/redactar.js";

const CLAVE = "A".repeat(64);
const SECRETO = "S".repeat(64);

class FuenteFalsa implements FuenteMercado {
  readonly tipo = "ws" as const;
  l: SnapshotLibro | null = null;
  async iniciar() {}
  detener() {}
  libro() {
    return this.l;
  }
  drenarTrades() {
    return [];
  }
}

interface Peticion {
  metodo: string;
  url: URL;
  cabeceras: Record<string, string>;
}

/** Exchange simulado: enruta por método y ruta, y registra cada petición. */
function exchangeFalso() {
  const peticiones: Peticion[] = [];
  const estado = {
    serverTime: 1_000_000,
    trades: [] as any[],
    siguienteId: 1000,
    ordenes: [] as any[],
    errorOrden: null as null | { code: number; msg: string },
    caidaRed: false,
    limite: false,
  };
  const json = (cuerpo: unknown, status = 200, cabeceras: Record<string, string> = {}) =>
    new Response(JSON.stringify(cuerpo), { status, headers: cabeceras });

  const fetchImpl = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const metodo = init?.method ?? "GET";
    peticiones.push({ metodo, url: u, cabeceras: (init?.headers ?? {}) as Record<string, string> });
    if (estado.caidaRed) throw new TypeError("fetch failed");
    if (estado.limite) return json({ code: -1003, msg: "Too many requests" }, 429, { "retry-after": "30" });
    const ruta = `${metodo} ${u.pathname}`;
    switch (ruta) {
      case "GET /api/v3/time":
        return json({ serverTime: estado.serverTime });
      case "GET /api/v3/exchangeInfo":
        return json({
          symbols: [
            {
              status: "TRADING",
              baseAsset: "BTC",
              quoteAsset: "USDT",
              filters: [
                { filterType: "PRICE_FILTER", tickSize: "0.01" },
                { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
                { filterType: "NOTIONAL", minNotional: "5" },
              ],
            },
          ],
        });
      case "GET /api/v3/account":
        return json({ canTrade: true, balances: [{ asset: "BTC", free: "1.0" }, { asset: "USDT", free: "10000" }] });
      case "DELETE /api/v3/openOrders":
        return json({ code: -2011, msg: "Unknown order sent." }, 400);
      case "DELETE /api/v3/order":
        return json({});
      case "GET /api/v3/myTrades": {
        const desde = Number(u.searchParams.get("fromId") ?? 0);
        return json(estado.trades.filter((t) => t.id >= desde));
      }
      case "GET /api/v3/openOrders":
        return json(estado.ordenes);
      case "POST /api/v3/order":
        if (estado.errorOrden) return json(estado.errorOrden, 400);
        return json({ orderId: estado.siguienteId++ });
      default:
        return json({ code: -1, msg: `ruta no simulada: ${ruta}` }, 404);
    }
  };
  return { fetchImpl, peticiones, estado };
}

async function venueDePrueba(opciones: { comisionBps?: number } = {}) {
  const ex = exchangeFalso();
  const fuente = new FuenteFalsa();
  let t = 1_000_000;
  const venue = new VenueBinanceTestnet({
    par: "BTCUSDT",
    apiKey: CLAVE,
    apiSecret: SECRETO,
    comisionBps: opciones.comisionBps ?? 10,
    fuente,
    fetchImpl: ex.fetchImpl,
    ahora: () => t,
    intervaloFillsMs: 0,
    intervaloReconciliarMs: 0,
  });
  const log = console.log;
  console.log = () => {};
  await venue.iniciar();
  console.log = log;
  fuente.l = { bids: [{ precio: 99.9, tamano: 5 }], asks: [{ precio: 100.1, tamano: 5 }], ts: t };
  await venue.leerLibro();
  ex.peticiones.length = 0; // solo interesan las posteriores al arranque
  return { venue, ex, fuente, avanzar: (ms: number) => (t += ms), ahora: () => t };
}

const trade = (id: number, orderId: number, precio: number, qty: number, isBuyer: boolean, commission: string, commissionAsset: string) => ({
  id,
  orderId,
  price: String(precio),
  qty: String(qty),
  isBuyer,
  commission,
  commissionAsset,
});

// ------------------------------------------------------------------ firma

test("firma: coincide con el vector oficial de la documentación de Binance", () => {
  const secreto = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j"; // escaner:permitir (clave de ejemplo pública de la doc)
  const consulta =
    "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559";
  assert.equal(
    firmar(consulta, secreto),
    "c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71", // escaner:permitir
  );
});

test("constructor: rechaza claves vacías o con formato inválido", () => {
  const base = { par: "BTCUSDT", comisionBps: 10, fuente: new FuenteFalsa() };
  assert.throws(() => new VenueBinanceTestnet({ ...base, apiKey: "", apiSecret: SECRETO }), /BINANCE_TESTNET/);
  assert.throws(() => new VenueBinanceTestnet({ ...base, apiKey: CLAVE, apiSecret: "corta" }), /BINANCE_TESTNET/);
  assert.throws(() => new VenueBinanceTestnet({ ...base, apiKey: CLAVE + "!", apiSecret: SECRETO }));
});

// ------------------------------------------------------------- seguridad

test("seguridad: todo va solo a testnet.binance.vision y el secreto nunca viaja", async () => {
  const ex = exchangeFalso();
  const v = new VenueBinanceTestnet({
    par: "BTCUSDT",
    apiKey: CLAVE,
    apiSecret: SECRETO,
    comisionBps: 10,
    fuente: new FuenteFalsa(),
    fetchImpl: ex.fetchImpl,
    ahora: () => 1_000_000,
  });
  const silencio = console.log;
  console.log = () => {};
  const fuente = (v as any).fuente as FuenteFalsa;
  fuente.l = { bids: [{ precio: 99.9, tamano: 1 }], asks: [{ precio: 100.1, tamano: 1 }], ts: 1_000_000 };
  await v.iniciar();
  console.log = silencio;

  assert.ok(ex.peticiones.length >= 5);
  for (const p of ex.peticiones) {
    assert.equal(p.url.hostname, "testnet.binance.vision", `host inesperado: ${p.url.hostname}`);
    assert.equal(p.url.protocol, "https:");
    assert.ok(!p.url.href.includes(SECRETO), "el secreto no puede aparecer en la URL");
    assert.ok(!p.url.href.includes(CLAVE), "la clave va en cabecera, no en la URL");
  }
  const firmadas = ex.peticiones.filter((p) => p.url.searchParams.has("signature"));
  assert.ok(firmadas.length >= 3);
  for (const p of firmadas) {
    assert.equal(p.cabeceras["X-MBX-APIKEY"], CLAVE);
    // La firma debe ser la HMAC del resto del query string.
    const { searchParams } = p.url;
    const firma = searchParams.get("signature")!;
    searchParams.delete("signature");
    assert.equal(firma, firmar(searchParams.toString(), SECRETO));
    assert.ok(searchParams.has("timestamp") && searchParams.has("recvWindow"));
  }
});

test("seguridad: el reloj del servidor corrige el desfase del equipo", async () => {
  const ex = exchangeFalso();
  ex.estado.serverTime = 1_000_000 + 7_000; // el servidor va 7 s por delante
  const fuente = new FuenteFalsa();
  const v = new VenueBinanceTestnet({
    par: "BTCUSDT", apiKey: CLAVE, apiSecret: SECRETO, comisionBps: 10, fuente,
    fetchImpl: ex.fetchImpl, ahora: () => 1_000_000,
  });
  const silencio = console.log;
  console.log = () => {};
  await v.iniciar();
  console.log = silencio;
  const cuenta = ex.peticiones.find((p) => p.url.pathname === "/api/v3/account")!;
  assert.equal(Number(cuenta.url.searchParams.get("timestamp")), 1_007_000);
});

test("seguridad: las claves de testnet se redactan de cualquier salida", () => {
  const env = { BINANCE_TESTNET_API_KEY: CLAVE, BINANCE_TESTNET_API_SECRET: SECRETO };
  const out = redactar(`clave ${CLAVE} secreto ${SECRETO}`, env);
  assert.ok(!out.includes(CLAVE) && !out.includes(SECRETO));
});

// ----------------------------------------------------------------- órdenes

test("órdenes: LIMIT_MAKER con cantidad y precio en el formato del par", async () => {
  const { venue, ex } = await venueDePrueba();
  const o = await venue.colocar({ lado: "compra", precio: 99.95, tamano: 0.0556, cancelar: [] });
  assert.equal(o.estado, "colocada");
  assert.equal(o.tamano, 0.055, "se redondea hacia abajo al paso del lote");
  const post = ex.peticiones.find((p) => p.metodo === "POST")!;
  const q = post.url.searchParams;
  assert.equal(q.get("type"), "LIMIT_MAKER");
  assert.equal(q.get("side"), "BUY");
  assert.equal(q.get("quantity"), "0.055");
  assert.equal(q.get("price"), "99.95");
  assert.deepEqual(venue.ordenesVivas(), [o.orderId]);
});

test("órdenes: cancela las indicadas antes de colocar la nueva", async () => {
  const { venue, ex } = await venueDePrueba();
  const a = await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  ex.peticiones.length = 0;
  const b = await venue.colocar({ lado: "compra", precio: 99.8, tamano: 0.1, cancelar: [a.orderId!] });
  assert.deepEqual(ex.peticiones.map((p) => p.metodo), ["DELETE", "POST"]);
  assert.deepEqual(venue.ordenesVivas(), [b.orderId]);
});

test("órdenes: lo que cruzaría el libro o es demasiado pequeño no sale a la red", async () => {
  const { venue, ex } = await venueDePrueba();
  assert.equal((await venue.colocar({ lado: "compra", precio: 100.1, tamano: 0.1, cancelar: [] })).estado, "revertida");
  assert.equal((await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.0001, cancelar: [] })).estado, "revertida");
  assert.equal(ex.peticiones.length, 0);
});

test("órdenes: un rechazo del exchange es 'revertida'; un fallo de red es 'perdida'", async () => {
  const { venue, ex } = await venueDePrueba();
  const w = console.warn;
  const e = console.error;
  console.warn = console.error = () => {};
  ex.estado.errorOrden = { code: -2010, msg: "Account has insufficient balance" };
  assert.equal((await venue.colocar({ lado: "venta", precio: 100.2, tamano: 0.1, cancelar: [] })).estado, "revertida");
  ex.estado.errorOrden = null;
  ex.estado.caidaRed = true;
  assert.equal((await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] })).estado, "perdida");
  console.warn = w;
  console.error = e;
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("límites: tras un 429 no se hacen más peticiones durante el Retry-After", async () => {
  const { venue, ex, avanzar } = await venueDePrueba();
  const e = console.error;
  console.error = () => {};
  ex.estado.limite = true;
  await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  const antes = ex.peticiones.length;
  avanzar(5_000);
  await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  assert.equal(ex.peticiones.length, antes, "en pausa: ninguna petición nueva");
  console.error = e;
});

// ------------------------------------------------------------------- fills

test("fills: se leen una sola vez; comisión en USDT, en moneda base y en BNB (estimada)", async () => {
  const { venue, ex } = await venueDePrueba({ comisionBps: 10 });
  ex.estado.trades = [
    trade(1, 7, 100, 0.5, true, "0.05", "USDT"), // 0,05 USDT directos
    trade(2, 8, 200, 0.5, false, "0.0005", "BTC"), // 0,0005 BTC × 200 = 0,1 USD
    trade(3, 9, 100, 1, true, "0.001", "BNB"), // BNB: 100 × 1 × 10 bps = 0,1 USD
  ];
  const fills = await venue.leerFills();
  assert.equal(fills.length, 3);
  assert.deepEqual(fills.map((f) => f.lado), ["compra", "venta", "compra"]);
  assert.ok(Math.abs(fills[0]!.comisionUsd! - 0.05) < 1e-12);
  assert.ok(Math.abs(fills[1]!.comisionUsd! - 0.1) < 1e-12);
  assert.ok(Math.abs(fills[2]!.comisionUsd! - 0.1) < 1e-12);
  assert.deepEqual(await venue.leerFills(), [], "no se repiten");
});

test("fills: uno parcial mantiene viva la orden y el completo la retira", async () => {
  const { venue, ex } = await venueDePrueba();
  const o = await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  const id = o.orderId!;
  ex.estado.trades = [trade(1, id, 99.9, 0.04, true, "0.004", "USDT")];
  ex.estado.ordenes = [{ orderId: id }];
  await venue.leerFills();
  assert.deepEqual(venue.ordenesVivas(), [id]);
  ex.estado.trades.push(trade(2, id, 99.9, 0.06, true, "0.006", "USDT"));
  await venue.leerFills();
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("reconciliación: una orden que ya no está abierta en el exchange se retira", async () => {
  const { venue, ex } = await venueDePrueba();
  await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  ex.estado.ordenes = []; // el exchange ya no la tiene
  await venue.leerFills();
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("cancelarTodo: ignora 'no había órdenes' (-2011) y vacía las vivas", async () => {
  const { venue } = await venueDePrueba();
  await venue.colocar({ lado: "compra", precio: 99.9, tamano: 0.1, cancelar: [] });
  await venue.cancelarTodo(); // el exchange falso responde -2011
  assert.deepEqual(venue.ordenesVivas(), []);
});

test("ErrorBinance conserva el código", () => {
  const e = new ErrorBinance(-2010, "x", 400);
  assert.equal(e.codigo, -2010);
});

// --------------------------------------------------------------- guardias

test("guardias: binance-testnet exige claves y rechaza claves de la red real en el entorno", () => {
  const c = structuredClone(cargarConfig());
  c.mercado.venue = "binance-testnet";
  assert.ok(evaluarGuardias(c, {}).errores.some((e) => e.includes("BINANCE_TESTNET_API_KEY")));

  c.binance.testnetApiKey = CLAVE;
  c.binance.testnetApiSecret = SECRETO;
  assert.deepEqual(evaluarGuardias(c, {}).errores, []);

  const r = evaluarGuardias(c, { BINANCE_API_KEY: "otra-clave-real" });
  assert.ok(r.errores.some((e) => e.includes("red REAL")));
});
