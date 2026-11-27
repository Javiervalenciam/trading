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

export const AYUDA =
  "Comandos:\n" +
  "/estado  estado del bot\n" +
  "/pnl  resultado del día\n" +
  "/operaciones  últimas operaciones ejecutadas\n" +
  "/rentabilidad  PnL neto, comisiones y fills\n" +
  "/pausa  deja de cotizar y cancela órdenes\n" +
  "/reanudar  vuelve a cotizar (solo en dry-run)\n" +
  "/parar  parada de emergencia\n" +
  "/ayuda  esta ayuda";

export interface ExtrasComando {
  /** Últimas operaciones ejecutadas (para /operaciones). */
  operaciones?: (n: number) => Operacion[];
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

    case "/estado":
      return (
        `Modo: ${r.dryRun ? "DRY-RUN (simulado)" : "REAL"}\n` +
        `Estado: ${!r.corriendo ? "parado" : r.pausado ? `pausado (${r.motivoParada})` : "operando"}\n` +
        `Respaldo: ${r.nivelRespaldo ?? "—"}\n` +
        `Inventario: ${r.inventario}\n` +
        `Bloques: ${r.totales.bloques} · fills: ${r.totales.fills}`
      );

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
      return "Pausado. No se cotiza y se cancelaron las órdenes vivas.";

    case "/reanudar":
      if (!r.dryRun) {
        return "En modo REAL no se puede reanudar por Telegram. Hazlo en local.";
      }
      if (!r.corriendo) return "El trader está parado: reinicia el proceso.";
      trader.reanudar();
      return "Reanudado (dry-run).";

    case "/parar":
      await trader.parar("Telegram");
      return "PARADA DE EMERGENCIA ejecutada. Para volver a operar, reinicia el proceso en local.";

    default:
      return "Comando no reconocido. /ayuda";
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
    await this.notificar("Bot iniciado. /ayuda para ver los comandos.");
    void this.bucle();
  }

  detener(): void {
    this.activo = false;
    this.abort?.abort();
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
