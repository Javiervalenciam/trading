/**
 * Comité de IA: varios "analistas" (modelos de lenguaje) revisan el mercado en
 * paralelo cada pocos minutos, cada uno con su especialidad, y un JUEZ
 * DETERMINISTA (código, no otra IA) consolida sus opiniones en una directriz.
 *
 * Por qué así (ver docs/cerebro/MANUAL_TRADER.md):
 *   - Un modelo de lenguaje tarda segundos y tiene límites de peticiones: no
 *     puede decidir cada segundo. El loop determinista sigue operando; el comité
 *     ajusta la PRUDENCIA a escala de minutos.
 *   - La IA SOLO PUEDE REDUCIR RIESGO: operar con menos tamaño o pausar. Nunca
 *     aumentar tamaño, quitar vetos ni operar por su cuenta. El motor de riesgo
 *     sigue teniendo la última palabra.
 *   - Si la IA falla, no responde o se queda sin cuota, la directriz caduca y el
 *     bot vuelve a sus reglas normales (fallo seguro).
 *   - Sus respuestas se validan con un esquema estricto; texto libre solo en la
 *     "razón", recortada y escapada al mostrarla.
 */

import type { TraderLike as Trader } from "../loop/trader.js";
import type { EventoBloque } from "../types.js";
import { ErrorLimiteIA, type ProveedorIA } from "./proveedores.js";

// ---------------------------------------------------------------- tipos

export type Postura = "normal" | "prudente" | "pausar";
export type Sesgo = "alcista" | "bajista" | "neutral";

export interface Opinion {
  analista: string;
  proveedor: string;
  postura: Postura;
  confianza: number;
  sesgo: Sesgo;
  razon: string;
}

export interface Directriz {
  modo: Postura;
  /** Multiplicador del tamaño de las órdenes, SIEMPRE en [0, 1]. */
  multiplicador: number;
  sesgo: Sesgo;
  opiniones: Opinion[];
  ts: number;
}

export interface Analista {
  id: string;
  nombre: string;
  emoji: string;
  foco: string;
}

export const ANALISTAS: readonly Analista[] = [
  {
    id: "tendencia",
    nombre: "Analista de tendencia",
    emoji: "📈",
    foco:
      "Tu especialidad es la DIRECCIÓN del precio. Mira los cambios en 1, 5, 15 y 60 minutos y la desviación respecto al VWAP. " +
      "Un market maker sufre cuando hay una tendencia fuerte: acumula la moneda que cae o se queda sin la que sube.",
  },
  {
    id: "riesgo",
    nombre: "Gestor de riesgo",
    emoji: "🛡️",
    foco:
      "Tu especialidad es el RIESGO. Mira la volatilidad, el spread frente a las comisiones, el inventario acumulado, " +
      "el resultado de la sesión y los vetos de riesgo. Tu trabajo es proteger el capital, no buscar ganancias.",
  },
  {
    id: "flujo",
    nombre: "Analista de flujo de órdenes",
    emoji: "🌊",
    foco:
      "Tu especialidad es el FLUJO: quién agrede (compradores vs vendedores), el desequilibrio del libro y la toxicidad " +
      "(probabilidad de que el que opera contra nosotros esté mejor informado). Flujo tóxico = nos rellenan justo antes de que el precio se mueva en contra.",
  },
  {
    id: "volatilidad",
    nombre: "Analista de volatilidad y régimen",
    emoji: "🌪️",
    foco:
      "Tu especialidad es detectar CAMBIOS DE RÉGIMEN: picos de volatilidad, saltos de precio y spreads que se abren o cierran de golpe. " +
      "Compara la volatilidad con el spread: si la volatilidad por minuto supera con mucho al spread, cada operación es una apuesta, no un cobro de margen.",
  },
  {
    id: "rentabilidad",
    nombre: "Auditor de rentabilidad",
    emoji: "💹",
    foco:
      "Tu especialidad es la RENTABILIDAD NETA. Compara las comisiones pagadas con el resultado de la sesión, el número de operaciones y si el spread " +
      "cubre 2 veces la comisión por lado. Detecta si el bot opera de más (sobreoperar) o si las comisiones se comen toda la ganancia.",
  },
];

/**
 * Modo AHORRO (por defecto): UN solo analista que lo mira todo, con un prompt
 * corto. Una llamada por revisión, ~300 tokens de entrada y ~40 de salida.
 */
export const ANALISTA_UNICO: Analista = {
  id: "unico",
  nombre: "Gestor de riesgo",
  emoji: "🛡️",
  foco: "",
};

/** Cuántos analistas trabajan según los cerebros disponibles (3 como mínimo, 5 como máximo). */
export const analistasPara = (proveedores: number): readonly Analista[] =>
  ANALISTAS.slice(0, Math.min(ANALISTAS.length, Math.max(3, proveedores)));

// ---------------------------------------------------------------- resumen del mercado

const r2 = (x: number, d = 2) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);
const media = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Resumen numérico y compacto del mercado reciente (lo único que ve la IA). */
export function resumirMercado(eventos: EventoBloque[], par: string, comisionBps: number) {
  if (eventos.length === 0) return null;
  const ult = eventos[eventos.length - 1]!;
  const ahora = ult.ts;
  const midHace = (min: number) => {
    const objetivo = ahora - min * 60_000;
    const e = eventos.find((x) => x.ts >= objetivo) ?? eventos[0]!;
    return e.estado.mid;
  };
  const cambio = (min: number) => r2(((ult.estado.mid - midHace(min)) / midHace(min)) * 100, 3);
  const ventana = eventos.filter((e) => e.ts >= ahora - 15 * 60_000);
  const conJuicio = ventana.filter((e) => e.juicios);
  const vetos = new Map<string, number>();
  for (const e of ventana) for (const v of e.vetos) {
    const k = v.split(":")[0]!.trim();
    vetos.set(k, (vetos.get(k) ?? 0) + 1);
  }
  const fills15 = ventana.reduce((s, e) => s + (e.fills?.length ?? (e.fill ? 1 : 0)), 0);
  return {
    par,
    minutos_de_datos: r2((ahora - eventos[0]!.ts) / 60_000, 1),
    precio: ult.estado.mid,
    cambio_pct: { "1m": cambio(1), "5m": cambio(5), "15m": cambio(15), "60m": cambio(60) },
    spread_bps_medio_15m: r2(media(ventana.map((e) => e.estado.spreadBps))),
    comision_bps_por_lado: comisionBps,
    volatilidad_bps_media_15m: r2(media(ventana.map((e) => e.estado.volRealizadaBps))),
    desequilibrio_libro_medio_15m: r2(media(ventana.map((e) => e.estado.desequilibrio))),
    flujo_comprador_medio_15m: r2(media(ventana.map((e) => e.estado.flujoComprador))),
    desviacion_vwap_bps: r2(ult.estado.desviacionVwapBps),
    toxicidad_media_15m: r2(media(conJuicio.map((e) => e.juicios!.toxicidadFlujo))),
    prob_alza_media_15m: r2(media(conJuicio.map((e) => e.juicios!.probAlza))),
    inventario_ratio: r2(ult.estado.ratioInventario),
    drawdown: r2(ult.estado.drawdown, 4),
    pnl_sesion_usd: r2(ult.totales.pnlUsd),
    comisiones_sesion_usd: r2(ult.totales.comisionesUsd),
    operaciones_15m: fills15,
    vetos_15m: Object.fromEntries(vetos),
    salud: ult.nivelRespaldo,
  };
}

// ---------------------------------------------------------------- prompts

export const REGLAS_COMUNES = [
  "Eres parte del comité de riesgo de un bot de market making spot (compra un poco por debajo y vende un poco por encima del precio, con órdenes solo-maker).",
  "Opera con DINERO FICTICIO en pruebas; actúa como si fuera real.",
  "Tu ÚNICO poder es recomendar prudencia: 'normal' (operar como siempre), 'prudente' (operar con la mitad de tamaño) o 'pausar' (no poner órdenes hasta la próxima revisión). No puedes aumentar el riesgo ni ordenar compras o ventas.",
  "Reglas de experto: el beneficio de un market maker viene de capturar el spread; si el spread no supera ~2 veces la comisión por lado, no hay ventaja. Las tendencias fuertes y el flujo tóxico causan pérdidas por selección adversa. Con mucho inventario acumulado, prima reducirlo. Ante la duda, protege el capital; pero pausar sin motivo también tiene coste (no aprende, no gana).",
  "Basa tu opinión SOLO en los datos que recibes. No inventes noticias ni datos externos. Si hay pocos datos (menos de 5 minutos), responde 'normal' con confianza baja.",
  'Responde SOLO con un objeto JSON: {"postura":"normal|prudente|pausar","confianza":0.0-1.0,"sesgo":"alcista|bajista|neutral","razon":"máximo 200 caracteres, en español sencillo, para alguien que no sabe de trading"}',
].join("\n");

/** Prompt mínimo del modo ahorro (cada token cuenta: se envía en cada revisión). */
export const PROMPT_UNICO = [
  "Gestor de riesgo de un bot de market making spot (dinero ficticio). Solo puedes REDUCIR riesgo:",
  "normal=tamaño habitual, prudente=mitad, pausar=sin órdenes hasta la próxima revisión.",
  "Sin ventaja si spr<2×fee. Tendencia fuerte, vol alta o pérdidas ⇒ prudencia. Pausar sin motivo también cuesta. Usa solo estos datos.",
  'Responde SOLO JSON: {"postura":"normal|prudente|pausar","confianza":0-1,"sesgo":"alcista|bajista|neutral","razon":"≤80 caracteres, español sencillo"}',
].join("\n");

export const promptSistema = (a: Analista) =>
  a.id === ANALISTA_UNICO.id ? PROMPT_UNICO : `${REGLAS_COMUNES}\n\nTU ROL: ${a.nombre}. ${a.foco}`;

/**
 * Resumen MUY compacto de un mercado (claves cortas = menos tokens).
 * p=precio, c5/c60=% de cambio en 5/60 min, vol=volatilidad bps, spr=spread bps,
 * inv=inventario (-1..1), ops=operaciones en 15 min, pnl=resultado USD.
 */
export function resumenCompacto(eventos: EventoBloque[], comisionBps: number) {
  const r = resumirMercado(eventos, "", comisionBps);
  if (!r) return null;
  return {
    p: r.precio,
    c5: r.cambio_pct["5m"],
    c60: r.cambio_pct["60m"],
    vol: r.volatilidad_bps_media_15m,
    spr: r.spread_bps_medio_15m,
    inv: r.inventario_ratio,
    ops: r.operaciones_15m,
    pnl: r.pnl_sesion_usd,
  };
}

export const LEYENDA_COMPACTA =
  "Claves: p=precio c5/c60=% cambio 5/60min vol=volatilidad bps spr=spread bps inv=inventario -1..1 ops=operaciones 15min pnl=USD fee=comisión bps/lado.";

/** Huella gruesa del mercado: si no cambia, no merece la pena volver a preguntar a la IA. */
export function huellaMercado(datos: unknown): string {
  return JSON.stringify(datos, (k, v) => {
    if (typeof v !== "number") return v;
    if (k === "c5" || k === "c60") return Math.round(v / 0.5);
    if (k === "vol" || k === "spr") return Math.round(v / 5);
    if (k === "inv") return Math.round(v * 4);
    if (k === "ops") return v > 0 ? 1 : 0;
    if (k === "pnl") return Math.sign(Math.round(v * 10));
    if (k === "p") return undefined;
    return v;
  });
}

// ---------------------------------------------------------------- validación

const POSTURAS: readonly Postura[] = ["normal", "prudente", "pausar"];
const SESGOS: readonly Sesgo[] = ["alcista", "bajista", "neutral"];

/** Valida la respuesta (no confiable) de un modelo. Devuelve null si no cumple el esquema. */
export function validarOpinion(crudo: unknown, analista: string, proveedor: string): Opinion | null {
  if (!crudo || typeof crudo !== "object") return null;
  const o = crudo as Record<string, unknown>;
  const postura = String(o.postura ?? "").toLowerCase() as Postura;
  if (!POSTURAS.includes(postura)) return null;
  const confianza = Number(o.confianza);
  if (!Number.isFinite(confianza)) return null;
  const sesgoCrudo = String(o.sesgo ?? "neutral").toLowerCase() as Sesgo;
  const razon = String(o.razon ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return {
    analista,
    proveedor,
    postura,
    confianza: Math.min(1, Math.max(0, confianza)),
    sesgo: SESGOS.includes(sesgoCrudo) ? sesgoCrudo : "neutral",
    razon: razon || "(sin explicación)",
  };
}

export const MULTIPLICADOR: Record<Postura, number> = { normal: 1, prudente: 0.5, pausar: 0 };

/**
 * Juez determinista. Reglas (conservadoras):
 *  - Pausa si algún analista pide pausar con confianza ≥ 0,7, o si la mitad o más lo piden.
 *  - Prudente si el peso (por confianza) de "prudente" + "pausar" es ≥ 50 %.
 *  - Normal en otro caso.
 */
export function consolidar(opiniones: Opinion[], ts = Date.now()): Directriz | null {
  if (opiniones.length === 0) return null;
  const peso = (p: Postura) => opiniones.filter((o) => o.postura === p).reduce((s, o) => s + o.confianza, 0);
  const total = opiniones.reduce((s, o) => s + o.confianza, 0) || 1;
  const pausas = opiniones.filter((o) => o.postura === "pausar");
  let modo: Postura = "normal";
  if (pausas.some((o) => o.confianza >= 0.7) || pausas.length * 2 >= opiniones.length) modo = "pausar";
  else if ((peso("prudente") + peso("pausar")) / total >= 0.5) modo = "prudente";
  const votoSesgo = (s: Sesgo) => opiniones.filter((o) => o.sesgo === s).reduce((a, o) => a + o.confianza, 0);
  const sesgo = SESGOS.reduce((mejor, s) => (votoSesgo(s) > votoSesgo(mejor) ? s : mejor), "neutral" as Sesgo);
  return { modo, multiplicador: MULTIPLICADOR[modo], sesgo, opiniones, ts };
}

// ---------------------------------------------------------------- comité

export interface OpcionesComite {
  proveedores: ProveedorIA[];
  trader: Pick<Trader, "historialReciente" | "fijarDirectrizIA">;
  par: string;
  comisionBps: number;
  intervaloMs: number;
  /** Aviso a Telegram cuando cambia el modo o la IA deja de responder. */
  avisar: (directriz: Directriz | null, anterior: Postura, motivo: "cambio" | "caducada") => void;
  analistas?: readonly Analista[];
  ahora?: () => number;
  /** Datos que ve la IA. Por defecto, el resumen del historial del trader. */
  datos?: () => unknown;
  /** Proveedores que el usuario tiene ENCENDIDOS (menú /cerebros). Por defecto, todos. */
  activos?: () => ProveedorIA[];
  /** Tope de llamadas a la IA por día (0 = sin tope). Al llegar, el bot sigue con sus reglas. */
  maxLlamadasDia?: number;
  /** Si el mercado no cambió desde la última consulta, no pregunta y mantiene la directriz. */
  saltarSinCambios?: boolean;
}

export class ComiteIA {
  private reloj: ReturnType<typeof setInterval> | null = null;
  private ultima: Directriz | null = null;
  private modoAplicado: Postura = "normal";
  private esperaHasta = 0;
  private enCurso = false;
  private fallos = 0;
  /** Gira la asignación cerebro↔analista en cada ronda (reparte cuota y opiniones). */
  private ronda = 0;
  /** Salud por cerebro: tras FALLOS_PARA_DESCANSO fallos seguidos, descansa DESCANSO_MS. */
  private salud = new Map<string, { seguidos: number; hasta: number }>();
  private readonly ahora: () => number;
  private ultimaHuella = "";
  private dia = "";
  /** Llamadas hechas hoy y revisiones ahorradas (mercado sin cambios). */
  llamadasHoy = 0;
  ahorradasHoy = 0;

  static readonly FALLOS_PARA_DESCANSO = 3;
  static readonly DESCANSO_MS = 60 * 60_000;

  constructor(private readonly o: OpcionesComite) {
    if (o.proveedores.length === 0) throw new Error("El comité de IA necesita al menos un proveedor");
    this.ahora = o.ahora ?? Date.now;
  }

  get directriz(): Directriz | null {
    return this.ultima;
  }

  /** Nombres de los cerebros, marcando los que están descansando por fallos. */
  get proveedores(): string[] {
    const t = this.ahora();
    return this.encendidos().map((p) => ((this.salud.get(p.nombre)?.hasta ?? 0) > t ? `${p.nombre} (descansando)` : p.nombre));
  }

  private encendidos(): ProveedorIA[] {
    return this.o.activos ? this.o.activos() : this.o.proveedores;
  }

  private sanos(t: number): ProveedorIA[] {
    const on = this.encendidos();
    const s = on.filter((p) => (this.salud.get(p.nombre)?.hasta ?? 0) <= t);
    return s.length > 0 ? s : on; // si todos descansan, se prueba con todos
  }

  private datos(): unknown {
    if (this.o.datos) return this.o.datos();
    return resumirMercado(this.o.trader.historialReciente(4000), this.o.par, this.o.comisionBps);
  }

  /** Una sola llamada, con un reintento en OTRO cerebro si el primero falla. */
  private async preguntarUnico(a: Analista, sanos: ProveedorIA[], usuario: string, t: number) {
    const inicio = this.ronda++ % sanos.length;
    const intentos = Math.min(2, sanos.length);
    let todosSinCuota = true;
    for (let i = 0; i < intentos; i++) {
      const p = sanos[(inicio + i) % sanos.length]!;
      this.llamadasHoy++;
      try {
        const op = validarOpinion(await p.pedirJSON(promptSistema(a), usuario), a.id, p.nombre);
        this.anotar(p, op !== null, t, false);
        todosSinCuota = false;
        if (op) return { opiniones: [op], todosSinCuota };
      } catch (e) {
        const limite = e instanceof ErrorLimiteIA;
        if (!limite) todosSinCuota = false;
        this.anotar(p, false, t, limite);
        console.error(`Cerebro IA (${p.nombre}): ${String((e as Error)?.message ?? e).slice(0, 160)}`);
      }
    }
    return { opiniones: [] as Opinion[], todosSinCuota };
  }

  private anotar(p: ProveedorIA, ok: boolean, t: number, limite: boolean): void {
    const e = this.salud.get(p.nombre) ?? { seguidos: 0, hasta: 0 };
    if (ok) {
      this.salud.set(p.nombre, { seguidos: 0, hasta: 0 });
      return;
    }
    e.seguidos++;
    // Sin cuota (429): descansa ya. Otros fallos: a la tercera seguida.
    if (limite || e.seguidos >= ComiteIA.FALLOS_PARA_DESCANSO) {
      e.hasta = t + ComiteIA.DESCANSO_MS;
      e.seguidos = 0;
      console.warn(`Comité IA: ${p.nombre} descansa 1 h (${limite ? "sin cuota" : "falla seguido"}).`);
    }
    this.salud.set(p.nombre, e);
  }

  iniciar(): void {
    // Primera revisión a los 3 minutos (para tener algo de historial), luego cada intervalo.
    const primera = setTimeout(() => void this.revisar(), 3 * 60_000);
    primera.unref?.();
    this.reloj = setInterval(() => void this.revisar(), this.o.intervaloMs);
    this.reloj.unref?.();
  }

  detener(): void {
    if (this.reloj) clearInterval(this.reloj);
  }

  /** Una ronda del comité. Público para tests y para forzar una revisión. */
  async revisar(): Promise<Directriz | null> {
    const t = this.ahora();
    this.caducarSiToca(t);
    if (this.enCurso || t < this.esperaHasta) return null;
    const hoy = new Date(t).toDateString();
    if (hoy !== this.dia) {
      this.dia = hoy;
      this.llamadasHoy = 0;
      this.ahorradasHoy = 0;
    }
    if (this.encendidos().length === 0) return null; // IA apagada desde el menú
    const max = this.o.maxLlamadasDia ?? 0;
    if (max > 0 && this.llamadasHoy >= max) return null; // presupuesto del día agotado
    const resumen = this.datos();
    if (!resumen) return null;

    const huella = huellaMercado(resumen);
    if (this.o.saltarSinCambios && this.ultima && huella === this.ultimaHuella && t - this.ultima.ts < this.o.intervaloMs * 4) {
      // Mercado igual que en la última consulta: se mantiene la directriz sin gastar tokens.
      this.ahorradasHoy++;
      this.ultima = { ...this.ultima, ts: t };
      return this.ultima;
    }

    this.enCurso = true;
    try {
      const sanos = this.sanos(t);
      const analistas = this.o.analistas ?? analistasPara(sanos.length);
      if (analistas.length === 1 && analistas[0]!.id === ANALISTA_UNICO.id) {
        const usuario = `${LEYENDA_COMPACTA}\n${JSON.stringify(resumen)}`;
        const { opiniones, todosSinCuota } = await this.preguntarUnico(analistas[0]!, sanos, usuario, t);
        if (opiniones.length === 0 && todosSinCuota) {
          this.fallos++;
          this.esperaHasta = t + Math.min(60 * 60_000, this.o.intervaloMs * 2 ** this.fallos);
        } else if (opiniones.length > 0) {
          this.fallos = 0;
          this.ultimaHuella = huella;
        }
        const d = consolidar(opiniones, t);
        if (!d) return null;
        this.ultima = d;
        this.aplicar(d);
        return d;
      }

      const usuario = `Datos del mercado (JSON):
${JSON.stringify(resumen)}

Da tu opinión.`;
      this.llamadasHoy += analistas.length;
      const desfase = this.ronda++ % sanos.length;
      const asignados = analistas.map((a, i) => ({ a, p: sanos[(i + desfase) % sanos.length]! }));
      const resultados = await Promise.allSettled(
        asignados.map(async ({ a, p }) => validarOpinion(await p.pedirJSON(promptSistema(a), usuario), a.id, p.nombre)),
      );
      resultados.forEach((r, i) => {
        const ok = r.status === "fulfilled" && r.value !== null;
        this.anotar(asignados[i]!.p, ok, t, r.status === "rejected" && r.reason instanceof ErrorLimiteIA);
        if (r.status === "rejected") {
          console.error(`Comité IA (${asignados[i]!.p.nombre}): ${String((r.reason as Error)?.message ?? r.reason).slice(0, 160)}`);
        }
      });
      const opiniones = resultados.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
      if (opiniones.length === 0 && resultados.every((r) => r.status === "rejected" && r.reason instanceof ErrorLimiteIA)) {
        // Todos sin cuota: espera el doble (hasta 1 h) antes de volver a preguntar.
        this.fallos++;
        this.esperaHasta = t + Math.min(60 * 60_000, this.o.intervaloMs * 2 ** this.fallos);
      } else if (opiniones.length > 0) {
        this.fallos = 0;
        this.ultimaHuella = huella;
      }

      const d = consolidar(opiniones, t);
      if (!d) return null;
      this.ultima = d;
      this.aplicar(d);
      return d;
    } finally {
      this.enCurso = false;
    }
  }

  private aplicar(d: Directriz): void {
    const anterior = this.modoAplicado;
    this.o.trader.fijarDirectrizIA({ multiplicador: d.multiplicador, pausar: d.modo === "pausar" });
    this.modoAplicado = d.modo;
    if (d.modo !== anterior) this.o.avisar(d, anterior, "cambio");
  }

  /** Si la última directriz es demasiado vieja, se descarta y el bot vuelve a lo normal. */
  private caducarSiToca(t: number): void {
    if (!this.ultima || this.modoAplicado === "normal") return;
    if (t - this.ultima.ts <= this.o.intervaloMs * 2.5) return;
    const anterior = this.modoAplicado;
    this.o.trader.fijarDirectrizIA({ multiplicador: 1, pausar: false });
    this.modoAplicado = "normal";
    this.o.avisar(null, anterior, "caducada");
  }
}
