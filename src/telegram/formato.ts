/**
 * Formato de los mensajes de Telegram: estilo común, números en español y
 * escape seguro.
 *
 * Los mensajes usan `parse_mode: "HTML"` para poder poner negritas y cursivas.
 * Regla de seguridad: TODO dato variable pasa por `esc()` antes de entrar en un
 * mensaje (precios, motivos, vetos, textos de la IA...), así nada externo puede
 * inyectar etiquetas ni romper el formato.
 */

/** Escapa un texto para el modo HTML de Telegram. */
export const esc = (s: unknown): string =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const negrita = (s: unknown) => `<b>${esc(s)}</b>`;
export const cursiva = (s: unknown) => `<i>${esc(s)}</i>`;

export const LINEA = "━━━━━━━━━━━━━━━━━━";

/** 1234.5 → "1.234,50" */
export function num(n: number, decimales = 2): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("es-ES", {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
    useGrouping: "always", // es-ES no agrupa 4 cifras por defecto (1234 → "1.234")
  } as unknown as Intl.NumberFormatOptions);
}

/** Entero con separador de miles: 12000 → "12.000" */
export const entero = (n: number) => num(Math.round(n), 0);

/** Dinero con signo: +1,23 USD / −0,45 USD */
export function usd(n: number): string {
  if (Math.abs(n) < 0.005) return "0,00 USD";
  return `${n > 0 ? "+" : "−"}${num(Math.abs(n))} USD`;
}

/** Dinero sin signo: 1.234,56 USD */
export const usdPlano = (n: number) => `${num(n)} USD`;

/** Porcentaje con signo: +0,12 % */
export function pct(n: number): string {
  if (Math.abs(n) < 0.005) return "0,00 %";
  return `${n > 0 ? "+" : "−"}${num(Math.abs(n))} %`;
}

/** Precio con los decimales justos (sirve para BTC y para monedas de 0,00001). */
export function precio(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "—";
  const d = Math.min(10, Math.max(2, 4 - Math.floor(Math.log10(Math.abs(n)))));
  return num(n, d);
}

/** Cantidad de monedas: sin decimales si es grande, con decimales si es pequeña. */
export function cantidad(n: number): string {
  const a = Math.abs(n);
  if (a >= 100) return entero(n);
  if (a >= 1) return num(n, 2);
  return num(n, 6).replace(/0+$/, "").replace(/,$/, "");
}

/** 🟢 si sube, 🔴 si baja, ⚪ si nada. */
export const semaforo = (n: number) => (n > 0.005 ? "🟢" : n < -0.005 ? "🔴" : "⚪");

/** "BTCUSDT" → "BTC" (moneda que se compra y se vende). */
export function monedaBase(par: string): string {
  if (par.includes(",")) return par.split(",").map(monedaBase).join(" · "); // cartera: varios mercados
  for (const q of ["FDUSD", "USDT", "USDC", "BUSD", "TUSD", "USD", "EUR", "BTC", "ETH", "BNB"]) {
    if (par.endsWith(q) && par.length > q.length) return par.slice(0, -q.length);
  }
  return par;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "viernes 27 de noviembre" */
export const fechaLarga = (f: Date) => `${DIAS[f.getDay()]} ${f.getDate()} de ${MESES[f.getMonth()]}`;

/** "09:53" en hora local. */
export const hora = (ts: number | Date) => {
  const f = new Date(ts);
  return `${String(f.getHours()).padStart(2, "0")}:${String(f.getMinutes()).padStart(2, "0")}`;
};

/** Barra de progreso de 10 casillas: ▰▰▰▱▱▱▱▱▱▱ */
export function barra(fraccion: number, casillas = 10): string {
  const llenas = Math.round(Math.max(0, Math.min(1, fraccion)) * casillas);
  return "▰".repeat(llenas) + "▱".repeat(casillas - llenas);
}

/** Pie común: recuerda siempre si el dinero es ficticio. */
export const pie = (ficticio: boolean) =>
  ficticio ? cursiva("Dinero ficticio · precios reales de Binance") : negrita("⚠️ DINERO REAL");
