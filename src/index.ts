/**
 * Punto de entrada — jev-trader-es.
 *
 * Ensambla la configuración, el modelo de decisión, el venue, el loop 24/7
 * y el servidor del dashboard, y arranca todo.
 */

import { cargarConfig, cargarDotEnv } from "./config/index.js";
import { ClienteJev, ModeloMock, type ModeloDecision } from "./jev/modelo.js";
import { crearVenue } from "./venue/index.js";
import { Trader, type TraderLike } from "./loop/trader.js";
import { crearMesaCartera, type MesaCartera } from "./cartera/mesa.js";
import { QUOTE, esOperable } from "./cartera/billetera.js";
import { SelectorCerebros } from "./cerebro/selector.js";
import { crearServidor } from "./servidor/servidor.js";
import { instalarRedaccionConsola } from "./seguridad/redactar.js";
import { aplicarGuardias } from "./seguridad/guardias.js";
import { BotTelegram } from "./telegram/bot.js";
import { TECLADO_MENU, type Teclado } from "./telegram/teclados.js";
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
import { ANALISTA_UNICO, ComiteIA, analistasPara, resumenCompacto } from "./cerebro/comite.js";
import { ProveedorCompatibleOpenAI, ProveedorGemini, type ProveedorIA } from "./cerebro/proveedores.js";
import {
  iaCorto,
  mensajeCambioIA,
  mensajeCartera,
  mensajeHistorial,
  mensajeIA,
  mensajeParametros,
  mensajeSaludo,
} from "./telegram/mensajes.js";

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

  const esCartera = config.mercado.venue === "binance-cartera";
  const modoTexto = esCartera
    ? "tu cartera copiada, dinero ficticio"
    : config.mercado.venue === "binance-paper"
      ? "dinero ficticio, precios reales"
      : config.mercado.venue === "binance-testnet"
        ? "testnet de Binance"
        : config.cadena.dryRun
          ? "simulación"
          : "DINERO REAL";

  // Cartera espejo: un trader por moneda de tu Binance. Si no, un solo mercado.
  let mesa: MesaCartera | null = null;
  let trader: TraderLike;
  let par: string;
  let detenerVenue: () => void;
  if (esCartera) {
    const m = await crearMesaCartera(config, modelo);
    mesa = m;
    trader = m;
    par = m.pares.join(",");
    detenerVenue = () => m.detener();
    console.log(`Cartera espejo: ${m.mercados.map((x) => x.moneda).join(", ")} (dinero ficticio, precios reales).`);
  } else {
    const venue = crearVenue(config);
    await venue.iniciar?.(); // p. ej. binance-paper: metadatos del par + conexión de datos
    trader = new Trader(config, venue, modelo);
    par = venue.par;
    detenerVenue = () => venue.detener?.();
  }
  const servidor = crearServidor(config, trader);

  servidor.escuchar();

  // Registro de operaciones (data/operaciones.jsonl) para analizar la rentabilidad.
  const operaciones = new RegistroOperaciones(config.servidor.dataDir);
  // Jornada y balances diarios (data/jornadas/, data/balances.jsonl).
  const jornada = new RegistroJornada(config.servidor.dataDir, par, modoTexto);
  const pendientes = await jornada.pendientesDeCierre();
  await jornada.abrir();

  const ficticio = config.cadena.dryRun;
  const textoHorario = horario ? describirHorario(horario) : "24/7";

  // Cerebro de IA (opcional): un proveedor por clave configurada.
  const proveedoresIA: ProveedorIA[] = [];
  if (config.cerebro.geminiApiKey) {
    try {
      proveedoresIA.push(
        new ProveedorGemini(
          config.cerebro.geminiApiKey,
          config.cerebro.geminiModelo,
          30_000,
          undefined,
          config.cerebro.geminiModeloRespaldo,
          config.cerebro.maxTokens,
        ),
      );
    } catch (e) {
      console.error("IA Gemini no disponible:", e);
    }
  }
  if (config.cerebro.openrouterApiKey) {
    try {
      proveedoresIA.push(
        new ProveedorCompatibleOpenAI(
          "https://openrouter.ai/api/v1",
          config.cerebro.openrouterApiKey,
          config.cerebro.openrouterModelo,
          30_000,
          undefined,
          config.cerebro.maxTokens,
        ),
      );
    } catch (e) {
      console.error("IA OpenRouter no disponible:", e);
    }
  }
  for (const c of config.cerebro.compatibles) {
    try {
      proveedoresIA.push(new ProveedorCompatibleOpenAI(c.url, c.apiKey, c.modelo, 30_000, undefined, config.cerebro.maxTokens));
    } catch (e) {
      console.error("IA compatible no disponible:", e);
    }
  }
  // Qué cerebros están encendidos (menú /cerebros; se recuerda en data/cerebros.json).
  const selector = new SelectorCerebros(proveedoresIA, config.servidor.dataDir, config.cerebro.activos);
  let comite: ComiteIA | null = null;
  const nombresIA = () => selector.activos().map((p) => p.nombre);
  const iaLinea = () => iaCorto(comite?.directriz ?? null, selector.activos().length);
  const controlCerebros = {
    lista: () => selector.lista(),
    fijar: (n: number, on: boolean) => selector.fijar(n, on),
    todos: (on: boolean) => selector.todos(on),
    hoy: () => ({
      llamadas: comite?.llamadasHoy ?? 0,
      ahorradas: comite?.ahorradasHoy ?? 0,
      max: config.cerebro.maxLlamadasDia,
      intervaloMin: config.cerebro.intervaloMin,
    }),
  };

  // Texto de /cartera: saldos ficticios frente a los reales de partida.
  const textoCartera = mesa
    ? () => {
        const m = mesa!;
        const precios = m.precios();
        const operando = new Set(m.mercados.map((x) => x.moneda));
        const actuales = m.billetera.actuales;
        const monedas = [...new Set([...Object.keys(m.billetera.inicial), ...Object.keys(actuales)])];
        return mensajeCartera({
          filas: monedas.map((moneda) => ({
            moneda,
            inicial: m.billetera.inicial[moneda] ?? 0,
            actual: actuales[moneda] ?? 0,
            precio: moneda === QUOTE || moneda === "USD" ? 1 : (precios[moneda] ?? 0),
            operando: operando.has(moneda),
          })),
          valorInicial: m.billetera.valorUsd(m.preciosArranque, m.billetera.inicial),
          valorActual: m.billetera.valorUsd(precios),
          valorSiNoHiciera: m.billetera.valorUsd(precios, m.billetera.inicial),
          comisionesUsd: m.billetera.comisionesUsd,
          sinSaldo: m.billetera.sinSaldo,
          escala: config.cartera.escala,
          omitidas: m.omitidas.filter((o) => esOperable(o.moneda)),
        });
      }
    : undefined;

  const textoParametros = () =>
    mensajeParametros({
      par,
      venue: modoTexto,
      tamanoOrden: config.estrategia.tamanoOrden,
      inventarioMax: config.estrategia.inventarioMax,
      perdidaDiariaMaxUsd: config.riesgo.perdidaDiariaMaxUsd,
      spreadMinBps: config.riesgo.spreadMinBps,
      comisionBps: config.mercado.comisionMakerBps,
      bloqueMs: config.mercado.bloqueMs,
      horario: textoHorario,
      ia: iaLinea(),
      ficticio,
    });

  // Control remoto por Telegram (solo reducción de riesgo; ver SECURITY.md).
  let bot: BotTelegram | null = null;
  let notificador: NotificadorOperaciones | null = null;
  if (config.telegram.token) {
    bot = new BotTelegram({
      token: config.telegram.token,
      chatIds: config.telegram.chatIds,
      trader,
      extras: {
        par,
        operaciones: (n) => operaciones.ultimas(n),
        balanceHoy: async () => {
          const b = jornada.balanceActual();
          if (!b) return "Sin datos de hoy todavía.";
          return textoBalance(b, [...(await jornada.historico()).filter((x) => x.fecha !== b.fecha), b], true);
        },
        historial: async () => mensajeHistorial(await jornada.historico(10)),
        parametros: textoParametros,
        ia: () => mensajeIA(comite?.directriz ?? null, nombresIA(), config.cerebro.intervaloMin),
        iaCorto: iaLinea,
        cerebros: controlCerebros,
        cartera: textoCartera,
      },
    });
    await bot.iniciar();
    const b = bot;
    notificador = new NotificadorOperaciones({
      enviar: (t) => b.notificar(t),
      trader,
      par,
      agruparMs: config.telegram.agruparSeg * 1_000,
      resumenMs: config.telegram.resumenMin * 60_000,
    });
    notificador.iniciar();
    console.log(`Telegram activo para ${config.telegram.chatIds.length} usuario(s) autorizado(s).`);
  }
  const avisar = async (texto: string, teclado?: Teclado) => {
    console.log(texto.replace(/<[^>]+>/g, ""));
    await bot?.notificar(texto, teclado);
  };

  if (proveedoresIA.length > 0) {
    const comision = config.mercado.comisionMakerBps;
    comite = new ComiteIA({
      proveedores: proveedoresIA,
      activos: () => selector.activos(),
      trader,
      par,
      comisionBps: comision,
      intervaloMs: config.cerebro.intervaloMin * 60_000,
      // Modo ahorro: un solo analista, datos compactos, tope diario y sin repetir si nada cambió.
      analistas: config.cerebro.analistas === 1 ? [ANALISTA_UNICO] : analistasPara(config.cerebro.analistas),
      maxLlamadasDia: config.cerebro.maxLlamadasDia,
      saltarSinCambios: true,
      datos:
        config.cerebro.analistas === 1
          ? () => {
              if (mesa) return mesa.resumenIA();
              const r = resumenCompacto(trader.historialReciente(4000), comision);
              return r ? { fee: comision, m: { [par]: r } } : null;
            }
          : undefined,
      avisar: (d, anterior, motivo) => void avisar(mensajeCambioIA(d, anterior, motivo)),
    });
    comite.iniciar();
    const on = nombresIA();
    console.log(
      `Cerebro de IA: ${on.length ? on.join(", ") : "todos apagados (/cerebros para encender)"} · ` +
        `cada ${config.cerebro.intervaloMin} min · máx ${config.cerebro.maxLlamadasDia || "sin tope"} consultas/día.`,
    );
  }

  // Días anteriores que quedaron sin cerrar (PC apagado antes de hora): su balance.
  for (const dia of pendientes) await avisar(await jornada.cerrar(dia, "apagado"));

  await avisar(
    mensajeSaludo({
      par,
      ficticio,
      finHoy: finHoy && !config.jornada.ignorarHorario ? finHoy : null,
      ia: iaLinea(),
    }),
    TECLADO_MENU,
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
    comite?.detener();
    await notificador?.tic(true); // envía las operaciones que quedaran pendientes
    await jornada.guardar();
    await mesa?.billetera.guardar();
    await avisar((await jornada.cerrarHoy(motivo)) ?? "Jornada cerrada.");
    notificador?.detener();
    bot?.detener();
    detenerVenue();
    servidor.cerrar();
    process.exit(0);
  };
  const reloj = setInterval(() => {
    void mesa?.billetera.guardar().catch((e) => console.error("No se pudo guardar la cartera:", e));
    void jornada.guardar().catch((e) => console.error("No se pudo guardar la jornada:", e));
    if (finHoy && !config.jornada.ignorarHorario && Date.now() >= finHoy.getTime()) void cerrarJornada("horario");
  }, 60_000);

  // Ctrl+C / cierre del proceso: guarda el día (no lo cierra: se puede retomar hoy).
  const cerrar = () => {
    console.log("\nDeteniendo el trader...");
    clearInterval(reloj);
    comite?.detener();
    notificador?.detener();
    bot?.detener();
    detenerVenue();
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
