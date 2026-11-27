/**
 * Bot de Telegram — control remoto de SOLO REDUCCIÓN DE RIESGO.
 *
 * Reglas (ver SECURITY.md):
 *   - Solo responde a usuarios de la lista blanca (`TELEGRAM_CHAT_IDS`), en chat
 *     privado, y solo si `chat.id === from.id`. A los demás los ignora.
 *   - Por Telegram se puede consultar (/estado, /pnl), pausar (/pausa), parar
 *     (/parar) y elegir qué IA usar (/cerebros).
 *   - Los BOTONES equivalen a escribir un comando: su dato es el texto del
 *     comando, se valida con una lista blanca de formato y pasa por las mismas
 *     comprobaciones de usuario y frecuencia. NO se puede operar, ni cambiar límites, ni tocar la
 *     configuración. Un atacante con tu cuenta de Telegram solo puede apagar el bot.
 *   - En modo REAL (con PRIVATE_KEY) tampoco se puede /reanudar: hay que hacerlo
 *     en local. En dry-run sí.
 *   - Al arrancar descarta las actualizaciones pendientes y los mensajes de hace
 *     más de 60 s, para que un comando antiguo no se ejecute tarde.
 *   - Formato HTML con TODO dato variable escapado (`esc()` en formato.ts): nada
 *     externo puede inyectar etiquetas. Si el HTML falla, se reenvía en plano.
 *   - Solo habla con `api.telegram.org`. Nada de URLs configurables.
 *
 * Funciona con long polling saliente: no abre ningún puerto, ideal para Colab.
 */

import type { TraderLike as Trader } from "../loop/trader.js";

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
interface CallbackTg {
  id: string;
  from: UsuarioTg;
  data?: string;
  message?: { message_id: number; chat: { id: number; type: string } };
}
interface ActualizacionTg {
  update_id: number;
  message?: MensajeTg;
  callback_query?: CallbackTg;
}

/** ¿Este mensaje viene de un usuario autorizado, en chat privado? */
export function mensajeAutorizado(m: MensajeTg, permitidos: readonly number[]): boolean {
  if (!m.from || m.from.is_bot) return false;
  if (m.chat.type !== "private") return false;
  if (m.chat.id !== m.from.id) return false;
  return permitidos.includes(m.from.id);
}

export * from "./mensajes.js";
import { COMANDOS, DESCRIPCION_BOT, DESCRIPCION_CORTA, ejecutarComando, type ExtrasComando } from "./mensajes.js";
import { esc } from "./formato.js";
import { COMANDO_BOTON, editaEnSitio, replyMarkup, tecladoPara, type Teclado } from "./teclados.js";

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

  /**
   * Envía un mensaje con formato HTML. Si Telegram no puede interpretarlo (p. ej.
   * un corte por longitud dejó una etiqueta a medias), lo reenvía como texto plano.
   */
  private async enviar(chatId: number, html: string, teclado?: Teclado | null): Promise<void> {
    const texto = html.length > 4000 ? html.slice(0, 3990) + "…" : html;
    const markup = teclado ? { reply_markup: replyMarkup(teclado) } : {};
    try {
      await this.llamar("sendMessage", {
        chat_id: chatId,
        text: texto,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...markup,
      });
    } catch (e) {
      if (!/parse entities|can't parse/i.test(String((e as Error).message))) throw e;
      const plano = texto.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
      await this.llamar("sendMessage", { chat_id: chatId, text: plano, ...markup });
    }
  }

  /** Sustituye el texto y los botones de un mensaje (al tocar un botón de menú). */
  private async editar(chatId: number, messageId: number, html: string, teclado: Teclado | null): Promise<void> {
    const texto = html.length > 4000 ? html.slice(0, 3990) + "…" : html;
    try {
      await this.llamar("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text: texto,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(teclado ? { reply_markup: replyMarkup(teclado) } : {}),
      });
    } catch (e) {
      if (/not modified/i.test(String((e as Error).message))) return; // mismo contenido: nada que hacer
      await this.enviar(chatId, html, teclado); // mensaje viejo o borrado: se manda uno nuevo
    }
  }

  /** Envía un mensaje (HTML) a todos los usuarios autorizados. */
  async notificar(texto: string, teclado?: Teclado | null): Promise<void> {
    for (const id of this.o.chatIds) {
      try {
        await this.enviar(id, texto, teclado);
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
          { offset: this.offset, timeout: 25, allowed_updates: ["message", "callback_query"] },
          this.abort.signal,
        );
        for (const u of lote) {
          this.offset = u.update_id + 1;
          if (u.message) await this.manejar(u.message);
          else if (u.callback_query) await this.manejarBoton(u.callback_query);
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

    const respuesta = await this.ejecutar(m.text);
    await this.enviar(m.chat.id, respuesta, tecladoPara(m.text, this.o.extras));
  }

  private async ejecutar(texto: string): Promise<string> {
    try {
      return await ejecutarComando(texto, this.o.trader, this.o.extras);
    } catch (e) {
      console.error("Error ejecutando comando de Telegram:", e);
      return "😕 Algo falló al ejecutar el comando. Queda anotado en el registro del PC.";
    }
  }

  /** Procesa la pulsación de un botón (público para poder testearlo). */
  async manejarBoton(cq: CallbackTg): Promise<void> {
    const chat = cq.message?.chat;
    const comoMensaje: MensajeTg = { date: this.ahora() / 1000, from: cq.from, chat: chat ?? { id: 0, type: "desconocido" } };
    // Siempre se responde al toque (si no, Telegram deja el botón "cargando").
    const responder = (texto?: string) =>
      this.llamar("answerCallbackQuery", { callback_query_id: cq.id, ...(texto ? { text: texto } : {}) }).catch(() => {});
    if (!chat || !mensajeAutorizado(comoMensaje, this.o.chatIds)) {
      await responder();
      await this.alertarIntruso(comoMensaje);
      return;
    }
    const comando = String(cq.data ?? "");
    if (!COMANDO_BOTON.test(comando)) {
      await responder("Botón no válido");
      return;
    }
    const t = this.ahora();
    const prev = this.ultimoComando.get(chat.id) ?? 0;
    if (t - prev < INTERVALO_MIN_COMANDO_MS) {
      await responder("Un momento…");
      return;
    }
    this.ultimoComando.set(chat.id, t);
    await responder();
    const respuesta = await this.ejecutar(comando);
    const teclado = tecladoPara(comando, this.o.extras);
    if (editaEnSitio(comando) && cq.message) await this.editar(chat.id, cq.message.message_id, respuesta, teclado);
    else await this.enviar(chat.id, respuesta, teclado);
  }

  /** Avisa a los dueños de un intento no autorizado (como máximo cada 10 min). */
  private async alertarIntruso(m: MensajeTg): Promise<void> {
    const t = this.ahora();
    if (t - this.ultimaAlertaIntruso < INTERVALO_ALERTA_INTRUSO_MS) return;
    this.ultimaAlertaIntruso = t;
    const quien = m.from?.id ?? "desconocido";
    console.warn(`[seguridad] Mensaje de Telegram no autorizado (id ${quien}, chat ${m.chat.type}). Ignorado.`);
    await this.notificar(
      `<b>🔒 Aviso de seguridad</b>\n` +
        `Alguien (id ${esc(quien)}) intentó usar tu bot sin permiso. No se le hizo caso.\n\n` +
        `<i>Si no fuiste tú desde otra cuenta y se repite, cambia el token en @BotFather (/revoke).</i>`,
    );
  }
}
