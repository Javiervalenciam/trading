#!/usr/bin/env node
/**
 * Lista pares USDT de Binance con su spread, para elegir uno con el que probar.
 * Solo datos PÚBLICOS (sin API key). Una sola consulta de cada tipo.
 *
 *   node scripts/pares-binance.mjs [volumenMinMillones=5] [spreadMinBps=5] [n=15]
 *
 * Qué mirar:
 *   - spread (bps): debe superar con holgura ~2 × la comisión maker (10 bps ⇒ >20 bps)
 *     para que un market maker pueda ganar algo.
 *   - spread (ticks): si es 1, el bot solo puede ponerse en cola en el mejor precio
 *     (no hay hueco para mejorarlo). Con 3+ ticks tiene margen para cotizar dentro.
 *   - vol 24 h: más volumen = más trades que rellenen tus órdenes (y más competencia).
 */

const HOST = "https://data-api.binance.vision";
const [volMin = 5, spreadMin = 5, topN = 15] = process.argv.slice(2).map(Number);

async function get(ruta) {
  const r = await fetch(HOST + ruta, { headers: { "user-agent": "pares-binance/1.0" } });
  if (!r.ok) throw new Error(`Binance HTTP ${r.status} en ${ruta}`);
  return r.json();
}

const [libros, tickers] = await Promise.all([get("/api/v3/ticker/bookTicker"), get("/api/v3/ticker/24hr")]);
const volumen = new Map(tickers.map((t) => [t.symbol, Number(t.quoteVolume)]));

const candidatos = libros
  .filter((b) => b.symbol.endsWith("USDT") && Number(b.bidPrice) > 0 && Number(b.askPrice) > 0)
  .map((b) => {
    const bid = Number(b.bidPrice);
    const ask = Number(b.askPrice);
    return { simbolo: b.symbol, bid, ask, mid: (bid + ask) / 2, bps: ((ask - bid) / ((bid + ask) / 2)) * 1e4, vol: volumen.get(b.symbol) ?? 0 };
  })
  .filter((c) => c.vol >= volMin * 1e6 && c.bps >= spreadMin)
  .sort((a, b) => b.bps - a.bps)
  .slice(0, topN);

if (candidatos.length === 0) {
  console.log("Ningún par cumple los filtros. Baja el volumen o el spread mínimo.");
  process.exit(0);
}

const info = await get(`/api/v3/exchangeInfo?symbols=${encodeURIComponent(JSON.stringify(candidatos.map((c) => c.simbolo)))}`);
const tick = new Map(
  info.symbols.map((s) => [s.symbol, Number(s.filters.find((f) => f.filterType === "PRICE_FILTER")?.tickSize)]),
);

console.log(`Pares USDT · vol24h ≥ ${volMin}M · spread ≥ ${spreadMin} bps (datos públicos, ahora mismo)\n`);
console.log("par           spread bps  ticks   vol24h(M)   precio");
for (const c of candidatos) {
  const t = tick.get(c.simbolo);
  const ticks = t ? Math.round((c.ask - c.bid) / t) : "?";
  console.log(
    `${c.simbolo.padEnd(13)} ${c.bps.toFixed(1).padStart(9)}  ${String(ticks).padStart(5)}  ${(c.vol / 1e6).toFixed(1).padStart(9)}   ${c.mid}`,
  );
}
console.log("\nOjo: los spreads cambian cada segundo; un spread alto suele significar poca liquidez y mucha selección adversa.");
