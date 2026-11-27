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
import { instalarRedaccionConsola } from "./seguridad/redactar.js";
import { aplicarGuardias } from "./seguridad/guardias.js";
import { BotTelegram } from "./telegram/bot.js";
import { NotificadorOperaciones } from "./telegram/notificador.js";
import { RegistroOperaciones } from "./operaciones/registro.js";

async function main(): Promise<void> {
  // Lo primero: que ningún secreto pueda llegar a la consola.
  instalarRedaccionConsola();

  await cargarDotEnv();
  const config = cargarConfig();

  // Si algo es inseguro (URL de API sospechosa, modo real sin confirmar,
  // clave privada en Colab, bot de Telegram abierto...), no se arranca.
  aplicarGuardias(config);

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
  await venue.iniciar?.(); // p. ej. binance-paper: metadatos del par + conexión de datos
  const trader = new Trader(config, venue, modelo);
  const servidor = crearServidor(config, trader);

  servidor.escuchar();

  // Registro de operaciones (data/operaciones.jsonl) para analizar la rentabilidad.
  const operaciones = new RegistroOperaciones(config.servidor.dataDir);

  // Control remoto por Telegram (solo reducción de riesgo; ver SECURITY.md).
  let bot: BotTelegram | null = null;
  let notificador: NotificadorOperaciones | null = null;
  if (config.telegram.token) {
    bot = new BotTelegram({
      token: config.telegram.token,
      chatIds: config.telegram.chatIds,
      trader,
      extras: { operaciones: (n) => operaciones.ultimas(n) },
    });
    await bot.iniciar();
    const b = bot;
    notificador = new NotificadorOperaciones({
      enviar: (t) => b.notificar(t),
      trader,
      par: config.mercado.par,
      agruparMs: config.telegram.agruparSeg * 1_000,
      resumenMs: config.telegram.resumenMin * 60_000,
    });
    notificador.iniciar();
    console.log(`Telegram activo para ${config.telegram.chatIds.length} usuario(s) autorizado(s).`);
  }

  // Cada bloque con fills: se guardan y (si hay Telegram) se avisan agrupados.
  trader.suscribir((evento) => {
    void operaciones.registrar(evento).then((ops) => {
      if (ops.length > 0) notificador?.encolar(evento, ops);
    });
  });

  // Cierre ordenado: cancela órdenes vivas antes de salir.
  const cerrar = () => {
    console.log("\nDeteniendo el trader...");
    notificador?.detener();
    bot?.detener();
    venue.detener?.();
    servidor.cerrar();
    void trader.parar("cierre del proceso").finally(() => process.exit(0));
  };
  process.on("SIGINT", cerrar);
  process.on("SIGTERM", cerrar);

  await trader.arrancar();
}

main().catch((e) => {
  console.error("Error fatal:", e);
  process.exit(1);
});
