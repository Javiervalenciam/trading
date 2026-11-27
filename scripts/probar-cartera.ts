/**
 * Prueba rápida, sin arrancar el bot: crea la cartera espejo (precios reales de
 * Binance) y hace UNA consulta a cada cerebro ENCENDIDO para ver cuántos tokens
 * gasta de verdad. Uso:  npx tsx scripts/probar-cartera.ts
 */
import { cargarConfig, cargarDotEnv } from "../src/config/index.js";
import { instalarRedaccionConsola } from "../src/seguridad/redactar.js";
import { crearMesaCartera } from "../src/cartera/mesa.js";
import { ModeloMock } from "../src/jev/modelo.js";
import { LEYENDA_COMPACTA, PROMPT_UNICO } from "../src/cerebro/comite.js";
import { ProveedorCompatibleOpenAI } from "../src/cerebro/proveedores.js";

instalarRedaccionConsola();
await cargarDotEnv();
const config = cargarConfig();

const mesa = await crearMesaCartera(config, new ModeloMock());
console.log("\nMercados que opera:");
for (const m of mesa.mercados) {
  const p = mesa.preciosArranque[m.moneda]!;
  console.log(
    `  ${m.par.padEnd(10)} saldo ${mesa.billetera.saldo(m.moneda)} ≈ ${(mesa.billetera.saldo(m.moneda) * p).toFixed(2)} USD · ` +
      `orden ${m.tamanoOrden.toPrecision(4)} (≈ ${(m.tamanoOrden * p).toFixed(2)} USD) · mínimo Binance ${m.venue.minimos.notional} USD`,
  );
}
console.log("No se operan:", mesa.omitidas.map((o) => `${o.moneda} (${o.motivo})`).join("; ") || "—");
console.log(`Valor total: ${mesa.billetera.valorUsd(mesa.preciosArranque).toFixed(2)} USD`);
mesa.detener();

if (config.cerebro.openrouterApiKey) {
  const p = new ProveedorCompatibleOpenAI(
    "https://openrouter.ai/api/v1",
    config.cerebro.openrouterApiKey,
    config.cerebro.openrouterModelo,
    30_000,
    undefined,
    config.cerebro.maxTokens,
  );
  const datos = { fee: 10, usdt: 0.03, m: { XRP: { p: 0.95, c5: -0.2, c60: 0.8, vol: 14, spr: 1.1, inv: 0, ops: 0, pnl: 0 } } };
  const r = await p.pedirJSON(PROMPT_UNICO, `${LEYENDA_COMPACTA}\n${JSON.stringify(datos)}`);
  console.log(`\nOpenRouter (${config.cerebro.openrouterModelo}) respondió:`, JSON.stringify(r));
  console.log(`Tokens: ${p.consumo.tokensEntrada} de entrada + ${p.consumo.tokensSalida} de salida`);
}
process.exit(0);
