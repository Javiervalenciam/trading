/**
 * Punto de entrada — jev-trader-es.
 *
 * Ensambla la configuración, el modelo de decisión, el venue, el loop 24/7
 * y el servidor del dashboard, y arranca todo.
 */

import { cargarConfig, cargarDotEnv } from "./config/index.js";
import { ClienteJev, ModeloMock, type ModeloDecision } from "./jev/modelo.js";
import { crearVenue } from "./venue/index.js";
import { Trader } from "./loop/trader.js";
import { crearServidor } from "./servidor/servidor.js";

async function main(): Promise<void> {
  await cargarDotEnv();
  const config = cargarConfig();

  // Selección del modelo de decisión.
  let modelo: ModeloDecision;
  if (config.modelo === "jev") {
    try {
      modelo = new ClienteJev({
        apiKey: config.jev.apiKey,
        baseUrl: config.jev.baseUrl,
        endpoint: config.jev.endpoint,
        modelo: config.jev.modelo,
      });
      console.log(`Modelo Jev activo (${config.jev.modelo}) via ${config.jev.baseUrl}`);
    } catch (e) {
      console.warn(
        `No se pudo iniciar el cliente Jev (${(e as Error).message}). ` +
          `Se usa el modelo mock.`,
      );
      modelo = new ModeloMock();
    }
  } else {
    modelo = new ModeloMock();
    console.log("Modelo mock activo (heurística de momentum, sin coste).");
  }

  const venue = crearVenue(config);
  const trader = new Trader(config, venue, modelo);
  const servidor = crearServidor(config, trader);

  servidor.escuchar();

  // Cierre ordenado.
  const cerrar = () => {
    console.log("\nDeteniendo el trader...");
    trader.detener();
    servidor.cerrar();
    process.exit(0);
  };
  process.on("SIGINT", cerrar);
  process.on("SIGTERM", cerrar);

  await trader.arrancar();
}

main().catch((e) => {
  console.error("Error fatal:", e);
  process.exit(1);
});
