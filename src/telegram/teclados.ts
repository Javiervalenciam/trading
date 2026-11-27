/**
 * Botones de Telegram (teclado "inline", debajo de cada mensaje).
 *
 * Cada botón equivale EXACTAMENTE a escribir un comando: su `callback_data` es
 * el texto del comando y pasa por el mismo `ejecutarComando`, con las mismas
 * comprobaciones de usuario. Un botón no puede hacer nada que no se pueda
 * hacer escribiendo.
 */

import { SECCIONES_GUIA } from "./guia.js";
import type { ExtrasComando } from "./mensajes.js";

export interface Boton {
  texto: string;
  comando: string;
}
export type Teclado = Boton[][];

/** Lo único que se acepta como callback_data: un comando corto en minúsculas. */
export const COMANDO_BOTON = /^\/[a-z0-9_]{1,30}$/;

const b = (texto: string, comando: string): Boton => ({ texto, comando });
const MENU_BOTON: Boton[] = [b("🏠 Menú", "/menu")];

export const TECLADO_MENU: Teclado = [
  [b("📊 Estado", "/estado"), b("💰 Balance", "/balance")],
  [b("👛 Cartera", "/cartera"), b("💱 Operaciones", "/operaciones")],
  [b("🧩 Última decisión", "/ultima"), b("📅 Historial", "/historial")],
  [b("🧠 Opinión IA", "/ia"), b("🔌 Elegir IA", "/cerebros")],
  [b("⚙️ Configuración", "/parametros"), b("📖 Guía", "/guia")],
  [b("⏸ Pausa", "/pausa"), b("▶️ Reanudar", "/reanudar"), b("⏹ Parar", "/confirmar_parar")],
];

export const TECLADO_GUIA: Teclado = [
  ...SECCIONES_GUIA.reduce<Boton[][]>((filas, x, i) => {
    if (i % 2 === 0) filas.push([]);
    filas.at(-1)!.push(b(x.boton, `/guia_${x.id}`));
    return filas;
  }, []),
  MENU_BOTON,
];

const recortar = (t: string, n = 40) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Teclado que acompaña a la respuesta de un comando (null = sin botones). */
export function tecladoPara(comando: string, extras: ExtrasComando = {}): Teclado | null {
  const c = comando.trim().split(/\s+/)[0]?.toLowerCase().split("@")[0] ?? "";
  if (c === "/start" || c === "/menu" || c === "/ayuda") return TECLADO_MENU;
  if (c === "/guia" || c.startsWith("/guia_")) return TECLADO_GUIA;
  if (c === "/confirmar_parar") return [[b("⏹ Sí, parar ahora", "/parar")], [b("↩️ No, volver al menú", "/menu")]];
  if ((c === "/cerebros" || /^\/(on|off)_\d+$/.test(c) || c === "/ia_on" || c === "/ia_off") && extras.cerebros) {
    return [
      ...extras.cerebros
        .lista()
        .map((f) => [b(`${f.encendido ? "✅" : "⛔"} ${f.n}. ${recortar(f.nombre)}`, `/${f.encendido ? "off" : "on"}_${f.n}`)]),
      [b("🔕 Apagar todas", "/ia_off"), b("🔌 Encender todas", "/ia_on")],
      MENU_BOTON,
    ];
  }
  return [MENU_BOTON];
}

/** Formato que espera la API de Telegram. */
export const replyMarkup = (t: Teclado) => ({
  inline_keyboard: t.map((fila) => fila.map((x) => ({ text: x.texto, callback_data: x.comando }))),
});

/** Comandos cuya respuesta sustituye al mensaje del botón (en vez de mandar uno nuevo). */
export const editaEnSitio = (comando: string) =>
  /^\/(cerebros|on_\d+|off_\d+|ia_on|ia_off|menu|guia|guia_[a-z]+|confirmar_parar)$/.test(comando);
