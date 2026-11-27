/**
 * Bot de Telegram — control remoto de SOLO REDUCCIÓN DE RIESGO.
 *
 * Reglas (ver SECURITY.md):
 *   - Solo responde a usuarios de la lista blanca (`TELEGRAM_CHAT_IDS`), en chat
 *     privado, y solo si `chat.id === from.id`. A los demás los ignora.
 *   - Por Telegram se puede consultar (/estado, /pnl), pausar (/pausa) y parar
 *     (/parar). NO se puede operar, ni cambiar límites, ni tocar la
 *     configuración. Un atacante con tu cuenta de Telegram solo puede apagar el bot.
 *   - En modo REAL (con PRIVATE_KEY) tampoco se puede /reanudar: hay que hacerlo
 *     en local. En dry-run sí.
 *   - Al arrancar descarta las actualizaciones pendientes y los mensajes de hace
 *     más de 60 s, para que un comando antiguo no se ejecute tarde.
 *   - Texto plano siempre (sin parse_mode): no hay inyección de formato.
 *   - Solo habla con `api.telegram.org`. Nada de URLs configurables.
 *
 * Funciona con long polling saliente: no abre ningún puerto, ideal para Colab.
 */

import type { Trader } from "../loop/trader.js";
import { lineaOperacion, type Operacion } from "../operaciones/registro.js";

const API = "https://api.telegram.org";
const EDAD_MAX_MENSAJE_S = 60;
const INTERVALO_MIN_COMANDO_MS = 1_000;
const INTERVALO_ALERTA_INTRUSO_MS = 10 * 60_000;

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface UsuarioTg {
  id: number;
  is_bot?: boolean;
}
interface MensajeTg {
  date: number;
  text?: string;
  from?: UsuarioTg;
  chat: { id: number; type: string };
}
interface ActualizacionTg {
  update_id: number;
  message?: MensajeTg;
}

/** ¿Este mensaje viene de un usuario autorizado, en chat privado? */
export function mensajeAutorizado(m: MensajeTg, permitidos: readonly number[]): boolean {
  if (!m.from || m.from.is_bot) return false;
  if (m.chat.type !== "private") return false;
  if (m.chat.id !== m.from.id) return false;
  return permitidos.includes(m.from.id);
}

const dinero = (n: number) => (n >= 0 ? "+" : "") + n.toFixed(2);

/**
 * Lista ÚNICA de comandos: alimenta el menú de Telegram (botón "Menú") y /ayuda.
 * Ninguno opera ni cambia límites: solo consultar, pausar o parar.
 */
export const COMANDOS: readonly { comando: string; descripcion: string }[] = [
  { comando: "estado", descripcion: "Qué está haciendo el bot ahora mismo" },
  { comando: "balance", descripcion: "Balance de hoy: cuánto gana o pierde" },
  { comando: "historial", descripcion: "Balances de los últimos días y acumulado" },
  { comando: "operaciones", descripcion: "Últimas compras y ventas ejecutadas" },
  { comando: "ultima", descripcion: "Última decisión del bot y por qué la tomó" },
  { comando: "explicar", descripcion: "Cómo funciona el bot, en palabras sencillas" },
  { comando: "parametros", descripcion: "Par, tamaño, límites de riesgo y horario" },
  { comando: "pausa", descripcion: "Deja de operar y cancela las órdenes" },
  { comando: "reanudar", descripcion: "Vuelve a operar (solo con dinero ficticio)" },
  { comando: "parar", descripcion: "Parada de emergencia" },
  { comando: "ayuda", descripcion: "Lista de comandos" },
];

export const AYUDA =
  "Comandos del bot (también en el botón «Menú»):\n\n" +
  COMANDOS.map((c) => `/${c.comando} — ${c.descripcion}`).join("\n") +
  "\n\nPor seguridad, desde Telegram solo se puede consultar, pausar o parar. Nunca operar ni cambiar límites.";

export const DESCRIPCION_BOT =
  "Bot de trading en pruebas. Opera con dinero FICTICIO usando precios reales de Binance. " +
  "Te avisa de cada operación, te explica sus decisiones y al final del día te envía el balance. " +
  "Solo responde a su dueño.";
export const DESCRIPCION_CORTA = "Bot de trading en pruebas (dinero ficticio). Solo responde a su dueño.";

const ACCIONES: Record<string, string> = {
  mantener: "esperar, sin poner órdenes",
  cotizar_compra: "poner una orden de compra",
  cotizar_venta: "poner una orden de venta",
  cotizar_ambos: "cotizar en los dos lados",
  ensanchar: "cotizar con más margen (spread más ancho)",
  aplanar: "cerrar la posición abierta",
};
const accion = (a: string) => ACCIONES[a] ?? a;

export const EXPLICACION =
  "CÓMO FUNCIONA EL BOT\n\n" +
  "1) Cada segundo lee el libro de órdenes y los últimos trades del par en Binance (precios reales).\n" +
  "2) Calcula con código el estado del mercado: precio medio, spread, volatilidad, desequilibrio entre compradores y vendedores, y su propia posición.\n" +
  "3) Un modelo evalúa el contexto: régimen del mercado, si el flujo es «tóxico» (gente mejor informada) y hacia dónde se inclina el precio.\n" +
  "4) La política decide qué hacer: esperar, comprar, vender, cotizar con más margen o cerrar la posición.\n" +
  "5) Fija los precios con el modelo Avellaneda-Stoikov: se ofrece a comprar un poco por debajo y a vender un poco por encima, ajustando según lo que ya tiene.\n" +
  "6) El motor de riesgo tiene la última palabra y veta lo peligroso: spread demasiado pequeño, demasiado inventario o pérdida diaria máxima alcanzada.\n" +
  "7) Coloca órdenes «solo maker»: nunca cruza el precio, espera a que otro le compre o le venda.\n\n" +
  "CÓMO GANA (O PIERDE)\n" +
  "Gana la diferencia entre el precio al que compra y al que vende (el spread). Pierde si el precio se mueve en su contra con posición abierta, y paga comisión en cada operación (0,10 %). " +
  "Por eso solo es rentable si el spread que captura supera las comisiones.\n\n" +
  "IMPORTANTE: ahora mismo es DINERO FICTICIO. Estas pruebas sirven para medir si la estrategia sería rentable antes de arriesgar nada.";

export interface ExtrasComando {
  /** Últimas operaciones ejecutadas (para /operaciones). */
  operaciones?: (n: number) => Operacion[];
  /** Texto del balance del día en curso (para /balance). */
  balanceHoy?: () => Promise<string>;
  /** Texto con los balances de días anteriores (para /historial). */
  historial?: () => Promise<string>;
  /** Parámetros no secretos (para /parametros). */
  parametros?: () => string;
}

/** Explica en lenguaje llano la última decisión del bot. */
export function explicarUltima(trader: Trader): string {
  const e = trader.instantanea;
  if (!e) return "Todavía no ha tomado ninguna decisión.";
  const hora = new Date(e.ts).toLocaleTimeString("es-ES");
  const j = e.juicios;
  const lineas = [
    `ÚLTIMA DECISIÓN (${hora}, bloque ${e.bloque})`,
    `Decidió: ${accion(e.decision.accion)}.`,
    `Por qué: ${e.decision.motivo}`,
  ];
  if (e.vetos.length > 0) lineas.push(`Vetos de riesgo: ${e.vetos.join("; ")}`);
  lineas.push(
    "",
    `Mercado: precio ${e.estado.mid} · spread ${Number(e.estado.spreadBps).toFixed(1)} bps`,
  );
  if (j) {
    lineas.push(
      `Lectura del modelo: régimen ${j.regimen} (${Math.round(j.regimenProb * 100)} %), ` +
        `probabilidad de subida ${Math.round(j.probAlza * 100)} %, ` +
        `flujo tóxico ${Math.round(j.toxicidadFlujo * 100)} %, ` +
        `riesgo de selección adversa ${Math.round(j.riesgoSeleccionAdversa * 100)} %.`,
    );
  } else {
    lineas.push("El modelo no respondió a tiempo en este bloque: por regla, se mantiene.");
  }
  if (e.orden) {
    lineas.push(
      `Orden: ${e.orden.lado} ${e.orden.tamano} a ${e.orden.precio} → ${
        e.orden.estado === "revertida" ? "rechazada (cruzaría el precio o es demasiado pequeña)" : e.orden.estado
      }.`,
    );
  }
  return lineas.join("\n");
}

/** Ejecuta un comando y devuelve la respuesta. Pura respecto a Telegram (testeable). */
export async function ejecutarComando(
  texto: string,
  trader: Trader,
  extras: ExtrasComando = {},
): Promise<string> {
  const comando = texto.trim().split(/\s+/)[0]?.toLowerCase().split("@")[0] ?? "";
  const r = trader.resumen;

  switch (comando) {
    case "/start":
    case "/ayuda":
      return AYUDA;

    case "/estado": {
      const ult = trader.instantanea;
      return (
        `ESTADO: ${!r.corriendo ? "⏹ parado" : r.pausado ? `⏸ en pausa (${r.motivoParada})` : "▶️ operando"}\n` +
        `Dinero: ${r.dryRun ? "FICTICIO (pruebas)" : "REAL"}\n` +
        `Salud del sistema: ${r.nivelRespaldo ?? "—"}${r.nivelRespaldo === "NORMAL" ? " (todo bien)" : ""}\n` +
        `Ahora mismo decide: ${ult ? accion(ult.decision.accion) : "—"}\n` +
        `Posición abierta: ${r.inventario}\n` +
        `Hoy: ${r.totales.bloques} decisiones, ${r.totales.cotizaciones} órdenes, ${r.totales.fills} ejecutadas\n` +
        `Resultado de la sesión: ${dinero(r.totales.pnlUsd)} USD\n\n` +
        `/ultima para ver por qué decide eso · /balance para el resultado del día`
      );
    }

    case "/balance":
      return (await extras.balanceHoy?.()) ?? "El balance diario no está disponible.";

    case "/historial":
      return (await extras.historial?.()) ?? "No hay historial disponible.";

    case "/ultima":
      return explicarUltima(trader);

    case "/explicar":
      return EXPLICACION;

    case "/parametros":
      return extras.parametros?.() ?? "Parámetros no disponibles.";

    case "/pnl":
      return (
        `PnL del día: ${dinero(r.pnlDiarioUsd)} USD\n` +
        `PnL total: ${dinero(r.totales.pnlUsd)} USD (${dinero(r.totales.pnlPct)}%)\n` +
        `Equity: ${r.equityUsd.toFixed(2)} USD`
      );

    case "/operaciones": {
      const ops = extras.operaciones?.(10) ?? [];
      return ops.length === 0
        ? "Todavía no hay operaciones ejecutadas."
        : ops.map(lineaOperacion).join("\n");
    }

    case "/rentabilidad":
      return (
        `PnL neto: ${dinero(r.totales.pnlUsd)} USD (${dinero(r.totales.pnlPct)} %)\n` +
        `  realizado: ${dinero(r.totales.pnlRealizadoUsd)} USD\n` +
        `  comisiones: -${r.totales.comisionesUsd.toFixed(2)} USD\n` +
        `Fills: ${r.totales.fills} · órdenes: ${r.totales.cotizaciones}\n` +
        `Equity: ${r.equityUsd.toFixed(2)} USD · ${r.dryRun ? "dinero ficticio" : "REAL"}`
      );

    case "/pausa":
      await trader.pausar("Telegram");
      return "⏸ En pausa. No pone órdenes nuevas y se cancelaron las que había. /reanudar para seguir.";

    case "/reanudar":
      if (!r.dryRun) {
        return "En modo REAL no se puede reanudar por Telegram. Hazlo en local.";
      }
      if (!r.corriendo) return "El trader está parado: reinicia el proceso.";
      trader.reanudar();
      return "▶️ Reanudado (dinero ficticio).";

    case "/parar":
      await trader.parar("Telegram");
      return "⏹ PARADA DE EMERGENCIA: órdenes canceladas y bot detenido. Volverá a arrancar en la próxima jornada (o reinícialo en el PC).";

    default:
      return "No conozco ese comando. Pulsa «Menú» o escribe /ayuda.";
  }
}

export interface OpcionesBot {
  token: string;
  chatIds: readonly number[];
  trader: Trader;
  fetchImpl?: FetchLike;
  ahora?: () => number;
  extras?: ExtrasComando;
}

export class BotTelegram {
  private activo = false;
  private offset = 0;
  private ultimoComando = new Map<number, number>();
  private ultimaAlertaIntruso = 0;
  private readonly http: FetchLike;
  private readonly ahora: () => number;
  private abort: AbortController | null = null;

  constructor(private readonly o: OpcionesBot) {
    if (!o.token) throw new Error("TELEGRAM_BOT_TOKEN vacío");
    if (o.chatIds.length === 0) throw new Error("TELEGRAM_CHAT_IDS vacío: bot abierto no permitido");
    this.http = o.fetchImpl ?? ((u, i) => fetch(u, i));
    this.ahora = o.ahora ?? Date.now;
  }

  private async llamar<T>(metodo: string, cuerpo: object, señal?: AbortSignal): Promise<T> {
    const r = await this.http(`${API}/bot${this.o.token}/${metodo}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cuerpo),
      signal: señal,
    });
    const datos = (await r.json()) as { ok: boolean; result: T; description?: string };
    if (!datos.ok) throw new Error(`Telegram ${metodo}: ${datos.description ?? "error"}`);
    return datos.result;
  }

  /** Envía texto plano a todos los usuarios autorizados. */
  async notificar(texto: string): Promise<void> {
    for (const id of this.o.chatIds) {
      try {
        await this.llamar("sendMessage", { chat_id: id, text: texto.slice(0, 3500) });
      } catch (e) {
        console.error("No se pudo notificar por Telegram:", e);
      }
    }
  }

  async iniciar(): Promise<void> {
    this.activo = true;
    // Descarta lo pendiente: un comando viejo no debe ejecutarse al arrancar.
    try {
      await this.llamar("deleteWebhook", { drop_pending_updates: true });
    } catch (e) {
      console.error("Telegram deleteWebhook falló:", e);
    }
    await this.configurarMenu();
    void this.bucle();
  }

  detener(): void {
    this.activo = false;
    this.abort?.abort();
  }

  /** Menú de comandos y descripción del bot, en español (idempotente). */
  async configurarMenu(): Promise<void> {
    const commands = COMANDOS.map((c) => ({ command: c.comando, description: c.descripcion }));
    const pasos: [string, object][] = [
      ["setMyCommands", { commands }],
      ["setMyCommands", { commands, language_code: "es" }],
      ["setMyDescription", { description: DESCRIPCION_BOT }],
      ["setMyShortDescription", { short_description: DESCRIPCION_CORTA }],
      ["setChatMenuButton", { menu_button: { type: "commands" } }],
    ];
    for (const [metodo, cuerpo] of pasos) {
      try {
        await this.llamar(metodo, cuerpo);
      } catch (e) {
        console.error(`Telegram ${metodo} falló:`, e);
      }
    }
  }

  private async bucle(): Promise<void> {
    while (this.activo) {
      this.abort = new AbortController();
      try {
        const lote = await this.llamar<ActualizacionTg[]>(
          "getUpdates",
          { offset: this.offset, timeout: 25, allowed_updates: ["message"] },
          this.abort.signal,
        );
        for (const u of lote) {
          this.offset = u.update_id + 1;
          if (u.message) await this.manejar(u.message);
        }
      } catch (e) {
        if (!this.activo) return;
        console.error("Telegram getUpdates falló:", e);
        await new Promise((r) => setTimeout(r, 5_000));
      }
    }
  }

  /** Procesa un mensaje entrante (público para poder testearlo). */
  async manejar(m: MensajeTg): Promise<void> {
    if (!mensajeAutorizado(m, this.o.chatIds)) {
      await this.alertarIntruso(m);
      return;
    }
    if (!m.text?.startsWith("/")) return;

    const t = this.ahora();
    if (t / 1000 - m.date > EDAD_MAX_MENSAJE_S) return; // mensaje viejo
    const prev = this.ultimoComando.get(m.chat.id) ?? 0;
    if (t - prev < INTERVALO_MIN_COMANDO_MS) return; // limita la frecuencia
    this.ultimoComando.set(m.chat.id, t);

    let respuesta: string;
    try {
      respuesta = await ejecutarComando(m.text, this.o.trader, this.o.extras);
    } catch (e) {
      console.error("Error ejecutando comando de Telegram:", e);
      respuesta = "Error al ejecutar el comando (ver log).";
    }
    await this.llamar("sendMessage", { chat_id: m.chat.id, text: respuesta });
  }

  /** Avisa a los dueños de un intento no autorizado (como máximo cada 10 min). */
  private async alertarIntruso(m: MensajeTg): Promise<void> {
    const t = this.ahora();
    if (t - this.ultimaAlertaIntruso < INTERVALO_ALERTA_INTRUSO_MS) return;
    this.ultimaAlertaIntruso = t;
    const quien = m.from?.id ?? "desconocido";
    console.warn(`[seguridad] Mensaje de Telegram no autorizado (id ${quien}, chat ${m.chat.type}). Ignorado.`);
    await this.notificar(
      `Aviso: alguien (id ${quien}) ha escrito al bot sin estar autorizado. Se ignoró. ` +
        `Si el token se ha filtrado, revócalo en @BotFather.`,
    );
  }
}
