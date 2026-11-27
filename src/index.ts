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
import {
  RegistroJornada,
  dentroDeHorario,
  describirHorario,
  finDeJornada,
  parsearHorario,
  textoBalance,
} from "./operaciones/jornada.js";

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

  // Horario de trabajo: fuera de él no se arranca (el programador de tareas lo
  // lanzará en la próxima jornada).
  const horario = config.jornada.horario ? parsearHorario(config.jornada.horario) : null;
  const finHoy = horario ? finDeJornada(new Date(), horario) : null;
  if (horario && !config.jornada.ignorarHorario && !dentroDeHorario(new Date(), horario)) {
    console.log(`Fuera del horario de trabajo (${describirHorario(horario)}). No se arranca.`);
    return;
  }

  const modoTexto =
    config.mercado.venue === "binance-paper"
      ? "dinero ficticio, precios reales"
      : config.mercado.venue === "binance-testnet"
        ? "testnet de Binance"
        : config.cadena.dryRun
          ? "simulación"
          : "DINERO REAL";

  const venue = crearVenue(config);
  await venue.iniciar?.(); // p. ej. binance-paper: metadatos del par + conexión de datos
  const trader = new Trader(config, venue, modelo);
  const servidor = crearServidor(config, trader);

  servidor.escuchar();

  // Registro de operaciones (data/operaciones.jsonl) para analizar la rentabilidad.
  const operaciones = new RegistroOperaciones(config.servidor.dataDir);
  // Jornada y balances diarios (data/jornadas/, data/balances.jsonl).
  const jornada = new RegistroJornada(config.servidor.dataDir, venue.par, modoTexto);
  const pendientes = await jornada.pendientesDeCierre();
  await jornada.abrir();

  const textoHistorial = async () => {
    const h = await jornada.historico(10);
    if (h.length === 0) return "Todavía no hay días cerrados. El primer balance llegará al final de la jornada.";
    const total = h.reduce((s, b) => s + b.pnlUsd, 0);
    return (
      "📅 ÚLTIMOS DÍAS\n" +
      h
        .map((b) => `${b.fecha.slice(8, 10)}/${b.fecha.slice(5, 7)}  ${b.pnlUsd >= 0 ? "🟢 +" : "🔴 −"}${Math.abs(b.pnlUsd).toFixed(2)} USD · ${b.fills} ops`)
        .join("\n") +
      `\n\nAcumulado: ${total >= 0 ? "+" : "−"}${Math.abs(total).toFixed(2)} USD`
    );
  };
  const textoParametros = () =>
    `PARÁMETROS (solo lectura)\n` +
    `Mercado: ${venue.par} en ${config.mercado.venue} (${modoTexto})\n` +
    `Decide cada: ${config.mercado.bloqueMs / 1000} s · modelo: ${config.modelo}\n` +
    `Tamaño por orden: ${config.estrategia.tamanoOrden} · posición máxima: ${config.estrategia.inventarioMax}\n` +
    `Spread mínimo para operar: ${config.riesgo.spreadMinBps} bps · comisión: ${config.mercado.comisionMakerBps} bps\n` +
    `Pérdida diaria máxima: ${config.riesgo.perdidaDiariaMaxUsd} USD · drawdown máx.: ${config.riesgo.drawdownMax * 100} %\n` +
    `Horario: ${horario ? describirHorario(horario) : "24/7"}\n\n` +
    `Se cambian solo en el archivo .env del PC (nunca desde Telegram).`;

  // Control remoto por Telegram (solo reducción de riesgo; ver SECURITY.md).
  let bot: BotTelegram | null = null;
  let notificador: NotificadorOperaciones | null = null;
  if (config.telegram.token) {
    bot = new BotTelegram({
      token: config.telegram.token,
      chatIds: config.telegram.chatIds,
      trader,
      extras: {
        operaciones: (n) => operaciones.ultimas(n),
        balanceHoy: async () => {
          const b = jornada.balanceActual();
          if (!b) return "Sin datos de hoy.";
          const txt = textoBalance(b, [...(await jornada.historico()).filter((x) => x.fecha !== b.fecha), b]);
          return "(parcial: la jornada sigue abierta)\n" + txt.replace(/\n\(Jornada cerrada manualmente\.\)$/, "");
        },
        historial: textoHistorial,
        parametros: textoParametros,
      },
    });
    await bot.iniciar();
    const b = bot;
    notificador = new NotificadorOperaciones({
      enviar: (t) => b.notificar(t),
      trader,
      par: venue.par,
      agruparMs: config.telegram.agruparSeg * 1_000,
      resumenMs: config.telegram.resumenMin * 60_000,
    });
    notificador.iniciar();
    console.log(`Telegram activo para ${config.telegram.chatIds.length} usuario(s) autorizado(s).`);
  }
  const avisar = async (texto: string) => {
    console.log(texto);
    await bot?.notificar(texto);
  };

  // Días anteriores que quedaron sin cerrar (PC apagado antes de hora): su balance.
  for (const dia of pendientes) await avisar(await jornada.cerrar(dia, "apagado"));

  await avisar(
    `▶️ Bot en marcha · ${venue.par} · ${modoTexto}\n` +
      (finHoy && !config.jornada.ignorarHorario
        ? `Jornada de hoy hasta las ${finHoy.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}. Al cerrar te envío el balance del día.\n`
        : "") +
      `Pulsa «Menú» para ver los comandos.`,
  );

  // Cada bloque: jornada y resumen observan; los fills se guardan y se avisan agrupados.
  trader.suscribir((evento) => {
    jornada.observar(evento);
    notificador?.observar(evento);
    void operaciones.registrar(evento).then((ops) => notificador?.encolar(evento, ops));
  });

  // Fin de jornada: cierra, envía el balance y apaga. Cada minuto guarda el estado del día.
  let cerrando = false;
  const cerrarJornada = async (motivo: "horario" | "manual") => {
    if (cerrando) return;
    cerrando = true;
    await trader.parar(motivo === "horario" ? "fin de jornada" : "cierre manual");
    await notificador?.tic(); // envía las operaciones que quedaran pendientes
    await jornada.guardar();
    await avisar((await jornada.cerrarHoy(motivo)) ?? "Jornada cerrada.");
    notificador?.detener();
    bot?.detener();
    venue.detener?.();
    servidor.cerrar();
    process.exit(0);
  };
  const reloj = setInterval(() => {
    void jornada.guardar().catch((e) => console.error("No se pudo guardar la jornada:", e));
    if (finHoy && !config.jornada.ignorarHorario && Date.now() >= finHoy.getTime()) void cerrarJornada("horario");
  }, 60_000);

  // Ctrl+C / cierre del proceso: guarda el día (no lo cierra: se puede retomar hoy).
  const cerrar = () => {
    console.log("\nDeteniendo el trader...");
    clearInterval(reloj);
    notificador?.detener();
    bot?.detener();
    venue.detener?.();
    servidor.cerrar();
    void trader
      .parar("cierre del proceso")
      .then(() => jornada.guardar())
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", cerrar);
  process.on("SIGTERM", cerrar);

  await trader.arrancar();
}

main().catch((e) => {
  console.error("Error fatal:", e);
  process.exit(1);
});
