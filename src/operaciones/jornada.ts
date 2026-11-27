/**
 * Jornada de trabajo y balance diario.
 *
 * - Horario: el bot solo opera dentro del horario configurado (por defecto
 *   L-V 08:00-17:00 y S 08:00-11:00, hora local del PC). Al llegar al final
 *   cierra la jornada, envía el balance del día por Telegram y se apaga.
 * - Si el PC se reinicia a mitad del día, cada arranque es una "sesión" y el
 *   balance del día suma todas las sesiones.
 * - Si el PC se apaga antes del cierre, el siguiente arranque detecta la
 *   jornada sin cerrar y envía su balance (con lo último que se guardó).
 *
 * Archivos (en DATA_DIR, fuera de git):
 *   jornadas/AAAA-MM-DD.json   estado del día, guardado cada minuto
 *   balances.jsonl             un balance cerrado por línea (histórico)
 */

import { mkdir, readFile, readdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { EventoBloque, Totales } from "../types.js";
import {
  LINEA,
  cantidad,
  cursiva,
  entero,
  esc,
  fechaLarga,
  monedaBase,
  negrita,
  num,
  pct,
  semaforo,
  usd,
  usdPlano,
} from "../telegram/formato.js";

// ---------------------------------------------------------------- horario

/** Minutos desde medianoche [inicio, fin) por día de la semana (0 = domingo). */
export type Horario = Map<number, [number, number]>;

const DIAS: Record<string, number> = { D: 0, L: 1, M: 2, X: 3, J: 4, V: 5, S: 6 };
const ORDEN_DIAS = ["L", "M", "X", "J", "V", "S", "D"];

function minutos(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) throw new Error(`Hora no válida en HORARIO: "${hhmm}"`);
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 24 || mi > 59) throw new Error(`Hora no válida en HORARIO: "${hhmm}"`);
  return h * 60 + mi;
}

/**
 * "L-V 08:00-17:00; S 08:00-11:00"  →  horario por día.
 * Días: L M X J V S D. Rangos ("L-V") o listas ("L,X,V").
 */
export function parsearHorario(texto: string): Horario {
  const h: Horario = new Map();
  for (const tramo of texto.split(";").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([LMXJVSD](?:\s*[-,]\s*[LMXJVSD])*)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/i.exec(tramo);
    if (!m) throw new Error(`Tramo no válido en HORARIO: "${tramo}" (ej.: "L-V 08:00-17:00")`);
    const ini = minutos(m[2]!);
    const fin = minutos(m[3]!);
    if (fin <= ini) throw new Error(`En "${tramo}" la hora de fin debe ser posterior al inicio.`);
    const dias = m[1]!.toUpperCase().replace(/\s/g, "");
    const lista: number[] = [];
    for (const parte of dias.split(",")) {
      const [a, b] = parte.split("-");
      if (b === undefined) lista.push(DIAS[a!]!);
      else {
        const ia = ORDEN_DIAS.indexOf(a!);
        const ib = ORDEN_DIAS.indexOf(b);
        for (let i = ia; i <= ib; i++) lista.push(DIAS[ORDEN_DIAS[i]!]!);
      }
    }
    for (const d of lista) h.set(d, [ini, fin]);
  }
  return h;
}

const minutosDe = (f: Date) => f.getHours() * 60 + f.getMinutes();

export function dentroDeHorario(f: Date, h: Horario): boolean {
  const r = h.get(f.getDay());
  return !!r && minutosDe(f) >= r[0] && minutosDe(f) < r[1];
}

/** Fecha/hora en que termina la jornada de hoy (o null si hoy no se trabaja). */
export function finDeJornada(f: Date, h: Horario): Date | null {
  const r = h.get(f.getDay());
  if (!r) return null;
  const fin = new Date(f);
  fin.setHours(Math.floor(r[1] / 60), r[1] % 60, 0, 0);
  return fin;
}

export function describirHorario(h: Horario): string {
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const grupos = new Map<string, string[]>();
  for (const letra of ORDEN_DIAS) {
    const r = h.get(DIAS[letra]!);
    if (!r) continue;
    const clave = `${hhmm(r[0])}–${hhmm(r[1])}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), letra]);
  }
  const nombre = (ds: string[]) => (ds.length > 2 ? `${ds[0]}-${ds[ds.length - 1]}` : ds.join(","));
  return [...grupos].map(([rango, ds]) => `${nombre(ds)} ${rango}`).join(" · ");
}

/** AAAA-MM-DD en hora local. */
export function fechaLocal(f: Date): string {
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}`;
}

// ------------------------------------------------------------- balance

export interface Sesion {
  inicio: number;
  ultimo: number;
  bloques: number;
  ordenes: number;
  fills: number;
  compras: number;
  ventas: number;
  volumenUsd: number;
  realizadoUsd: number;
  comisionesUsd: number;
  /** PnL neto de la sesión (incluye lo no realizado valorado a mercado). */
  pnlUsd: number;
  posicionFinal: number;
}

export interface DiaJornada {
  fecha: string;
  par: string;
  modo: string;
  sesiones: Record<string, Sesion>;
  cerrada: boolean;
}

export interface Balance {
  fecha: string;
  par: string;
  modo: string;
  sesiones: number;
  horas: number;
  pnlUsd: number;
  pnlPct: number;
  realizadoUsd: number;
  comisionesUsd: number;
  noRealizadoUsd: number;
  fills: number;
  compras: number;
  ventas: number;
  volumenUsd: number;
  ordenes: number;
  posicionFinal: number;
  cierre: "horario" | "apagado" | "manual";
}

/** Capital nominal sobre el que se calcula el % (el equity inicial del trader). */
export const CAPITAL_NOMINAL_USD = 1000;

export function calcularBalance(dia: DiaJornada, cierre: Balance["cierre"]): Balance {
  const s = Object.values(dia.sesiones);
  const suma = (f: (x: Sesion) => number) => s.reduce((a, x) => a + f(x), 0);
  const pnl = suma((x) => x.pnlUsd);
  const realizado = suma((x) => x.realizadoUsd);
  const comisiones = suma((x) => x.comisionesUsd);
  return {
    fecha: dia.fecha,
    par: dia.par,
    modo: dia.modo,
    sesiones: s.length,
    horas: suma((x) => (x.ultimo - x.inicio) / 3_600_000),
    pnlUsd: pnl,
    pnlPct: (pnl / CAPITAL_NOMINAL_USD) * 100,
    realizadoUsd: realizado,
    comisionesUsd: comisiones,
    noRealizadoUsd: pnl - realizado + comisiones,
    fills: suma((x) => x.fills),
    compras: suma((x) => x.compras),
    ventas: suma((x) => x.ventas),
    volumenUsd: suma((x) => x.volumenUsd),
    ordenes: suma((x) => x.ordenes),
    posicionFinal: s.at(-1)?.posicionFinal ?? 0,
    cierre,
  };
}

/**
 * Mensaje del balance del día (HTML de Telegram), pensado para no expertos.
 * `parcial` = la jornada sigue abierta (comando /balance).
 */
export function textoBalance(b: Balance, historico: Balance[], parcial = false): string {
  const [a, m, d] = b.fecha.split("-").map(Number);
  const fecha = new Date(a!, m! - 1, d!);
  const acumulado = historico.reduce((s, x) => s + x.pnlUsd, 0);
  const ganadores = historico.filter((x) => x.pnlUsd > 0.005).length;
  const perdedores = historico.filter((x) => x.pnlUsd < -0.005).length;
  const base = monedaBase(b.par);
  const resultado =
    Math.abs(b.pnlUsd) < 0.005
      ? `⚪ ${negrita("Hoy quedó en tablas: 0,00 USD")}`
      : b.pnlUsd > 0
        ? `🟢 ${negrita(`${parcial ? "Va ganando" : "Hoy ganó"} ${usdPlano(b.pnlUsd)}`)}`
        : `🔴 ${negrita(`${parcial ? "Va perdiendo" : "Hoy perdió"} ${usdPlano(-b.pnlUsd)}`)}`;
  const lineas = [
    negrita(`📊 ${parcial ? "Balance de hoy (en curso)" : "Balance del día"} · ${fechaLarga(fecha)}`),
    LINEA,
    `${resultado}  ${cursiva(`(${pct(b.pnlPct)} sobre ${entero(CAPITAL_NOMINAL_USD)} USD)`)}`,
    "",
    negrita("¿De dónde sale?"),
    `💵 Compras y ventas cerradas: ${usd(b.realizadoUsd)}`,
    `🧾 Comisiones pagadas a Binance: ${usd(-b.comisionesUsd)}`,
    `📦 Monedas aún guardadas (a precio de ahora): ${usd(b.noRealizadoUsd)}`,
    "",
    negrita("¿Cuánto trabajó?"),
    `🛒 ${entero(b.fills)} operaciones · ${entero(b.compras)} compras y ${entero(b.ventas)} ventas`,
    `💱 Movió ${usdPlano(b.volumenUsd)} · envió ${entero(b.ordenes)} órdenes`,
    `⏱ ${num(b.horas, 1)} h trabajando${b.sesiones > 1 ? ` (en ${b.sesiones} tramos)` : ""}`,
    ...(b.par.includes(",") ? [] : [`📦 Al cierre guarda: ${cantidad(b.posicionFinal)} ${esc(base)}`]),
  ];
  if (!parcial) {
    lineas.push(
      LINEA,
      `${semaforo(acumulado)} ${negrita("Acumulado:")} ${negrita(usd(acumulado))} en ${historico.length} día${historico.length === 1 ? "" : "s"}`,
      `🟢 ${ganadores} día(s) ganando · 🔴 ${perdedores} perdiendo`,
    );
  }
  if (b.cierre === "apagado") lineas.push("", cursiva("El PC se apagó antes de la hora de cierre: balance con el último dato guardado."));
  lineas.push("", cursiva(`${base} · ${b.modo}`));
  return lineas.join("\n");
}

// ------------------------------------------------------------- registro

export class RegistroJornada {
  private readonly dirJornadas: string;
  private readonly rutaBalances: string;
  private dia: DiaJornada | null = null;
  private readonly idSesion = String(Date.now());

  constructor(
    private readonly dataDir: string,
    private readonly par: string,
    private readonly modo: string,
    private readonly ahora: () => Date = () => new Date(),
  ) {
    this.dirJornadas = join(dataDir, "jornadas");
    this.rutaBalances = join(dataDir, "balances.jsonl");
  }

  private ruta(fecha: string): string {
    return join(this.dirJornadas, `${fecha}.json`);
  }

  private async leerDia(fecha: string): Promise<DiaJornada | null> {
    try {
      return JSON.parse(await readFile(this.ruta(fecha), "utf8")) as DiaJornada;
    } catch {
      return null;
    }
  }

  private async guardarDia(d: DiaJornada): Promise<void> {
    await mkdir(this.dirJornadas, { recursive: true });
    await writeFile(this.ruta(d.fecha), JSON.stringify(d, null, 1));
  }

  /** Abre (o retoma) la jornada de hoy. */
  async abrir(): Promise<void> {
    const fecha = fechaLocal(this.ahora());
    this.dia = (await this.leerDia(fecha)) ?? { fecha, par: this.par, modo: this.modo, sesiones: {}, cerrada: false };
    this.dia.cerrada = false; // si se vuelve a arrancar el mismo día, se reabre
    const t = this.ahora().getTime();
    this.dia.sesiones[this.idSesion] = {
      inicio: t, ultimo: t, bloques: 0, ordenes: 0, fills: 0, compras: 0, ventas: 0,
      volumenUsd: 0, realizadoUsd: 0, comisionesUsd: 0, pnlUsd: 0, posicionFinal: 0,
    };
    await this.guardarDia(this.dia);
  }

  /** Jornadas de días ANTERIORES que quedaron sin cerrar (PC apagado antes de hora). */
  async pendientesDeCierre(): Promise<DiaJornada[]> {
    const hoy = fechaLocal(this.ahora());
    let archivos: string[] = [];
    try {
      archivos = await readdir(this.dirJornadas);
    } catch {
      return [];
    }
    const pendientes: DiaJornada[] = [];
    for (const a of archivos.filter((x) => /^\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort()) {
      const fecha = a.slice(0, 10);
      if (fecha >= hoy) continue;
      const d = await this.leerDia(fecha);
      if (d && !d.cerrada && Object.keys(d.sesiones).length > 0) pendientes.push(d);
    }
    return pendientes;
  }

  /** Actualiza la sesión con cada bloque (en memoria; se persiste con `guardar`). */
  observar(e: EventoBloque): void {
    const s = this.dia?.sesiones[this.idSesion];
    if (!s) return;
    const t: Totales = e.totales;
    s.ultimo = e.ts;
    s.bloques = t.bloques;
    s.ordenes = t.cotizaciones;
    s.fills = t.fills;
    s.realizadoUsd = t.pnlRealizadoUsd;
    s.comisionesUsd = t.comisionesUsd;
    s.pnlUsd = t.pnlUsd;
    s.posicionFinal = (e.posicion.lado === "corto" ? -1 : 1) * e.posicion.tamano;
    for (const f of e.fills ?? []) {
      if (f.lado === "compra") s.compras++;
      else s.ventas++;
      s.volumenUsd += f.precio * f.tamano;
    }
  }

  async guardar(): Promise<void> {
    if (this.dia) await this.guardarDia(this.dia);
  }

  /** Balance del día en curso (sin cerrarlo). */
  balanceActual(): Balance | null {
    return this.dia ? calcularBalance(this.dia, "manual") : null;
  }

  async historico(n = 1000): Promise<Balance[]> {
    try {
      const lineas = (await readFile(this.rutaBalances, "utf8")).trim().split("\n").filter(Boolean);
      // Si un día se cerró dos veces (se volvió a arrancar tras el cierre), vale el último.
      const porFecha = new Map<string, Balance>();
      for (const l of lineas) {
        const b = JSON.parse(l) as Balance;
        porFecha.set(b.fecha, b);
      }
      return [...porFecha.values()].sort((a, b) => a.fecha.localeCompare(b.fecha)).slice(-n);
    } catch {
      return [];
    }
  }

  /** Cierra un día: añade su balance al histórico y devuelve el texto para Telegram. */
  async cerrar(dia: DiaJornada, cierre: Balance["cierre"]): Promise<string> {
    const b = calcularBalance(dia, cierre);
    const previos = (await this.historico()).filter((x) => x.fecha !== b.fecha);
    await mkdir(this.dataDir, { recursive: true });
    await appendFile(this.rutaBalances, JSON.stringify(b) + "\n");
    dia.cerrada = true;
    await this.guardarDia(dia);
    return textoBalance(b, [...previos, b]);
  }

  async cerrarHoy(cierre: Balance["cierre"]): Promise<string | null> {
    return this.dia ? this.cerrar(this.dia, cierre) : null;
  }
}
