/**
 * Registro de calibración — el "triple" decisión / probabilidad / resultado.
 *
 * "Registra cada instantánea con su decisión, ese triple es tu dato de
 *  calibración." (article.md, Parte 4 y 6)
 *
 * Sin este registro no puedes verificar la calibración del modelo:
 *   Si Jev dice P(alza) = 0.80, ¿ocurre el 80% de las veces en tu venue?
 *
 * El triple NO está completo hasta que se conoce el resultado. Por eso cada
 * decisión se guarda PENDIENTE y se resuelve `horizonteBloques` más tarde,
 * comparando el mid de entonces con el mid del momento de la decisión. Sólo
 * entonces se escribe la línea completa en el JSONL.
 *
 * Formato JSONL (una línea por decisión resuelta) para análisis posterior
 * (Brier score, log loss, Expected Calibration Error, curva de fiabilidad).
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EstadoMercado, Juicios } from "../types.js";

export interface ResultadoTriple {
  /** Mid observado tras el horizonte, para verificar la dirección. */
  midFuturo: number;
  /** true si el mid subió respecto al de la decisión. */
  subio: boolean;
  /** Retorno del mid sobre el horizonte, en bps. */
  retornoBps: number;
  /** Bloque en el que se resolvió el resultado. */
  bloqueResolucion: number;
}

export interface Triple {
  ts: number;
  bloque: number;
  version: string;
  origen: "jev" | "mock";
  estado: EstadoMercado;
  juicios: Juicios;
  /** Se rellena cuando se conoce el resultado (horizonte cumplido). */
  resultado?: ResultadoTriple;
}

interface Pendiente {
  triple: Triple;
  /** Bloque a partir del cual el resultado puede resolverse. */
  bloqueObjetivo: number;
  /** Mid en el momento de la decisión. */
  midDecision: number;
}

/** Métricas de calibración sobre la pregunta direccional (P(alza) vs. subió). */
export interface AnalisisCalibracion {
  muestras: number;
  /** Brier score: media de (p - resultado)^2. Menor es mejor. */
  brier: number;
  /** Log loss (entropía cruzada) sobre el evento "subió". */
  logLoss: number;
  /** Expected Calibration Error a partir de los bins de fiabilidad. */
  ece: number;
  /** Acierto direccional: fracción de veces que el sesgo predicho ocurrió. */
  aciertoDireccional: number;
  /** Curva de fiabilidad: probabilidad media prevista vs. frecuencia real. */
  bins: Array<{
    desde: number;
    hasta: number;
    n: number;
    probMedia: number;
    frecReal: number;
  }>;
}

export class RegistroCalibracion {
  private readonly ruta: string;
  private readonly dataDir: string;
  private readonly horizonteBloques: number;
  private pendientes: Pendiente[] = [];
  private resueltos = 0;
  private iniciado = false;

  constructor(
    dataDir: string,
    horizonteBloques: number,
    nombre = "calibracion.jsonl",
  ) {
    this.dataDir = dataDir;
    this.ruta = join(dataDir, nombre);
    this.horizonteBloques = Math.max(1, horizonteBloques);
  }

  private async asegurarDir(): Promise<void> {
    if (this.iniciado) return;
    await mkdir(this.dataDir, { recursive: true }).catch(() => {});
    this.iniciado = true;
  }

  /**
   * Encola una decisión como triple PENDIENTE de resultado. Se escribirá al
   * JSONL cuando se resuelva su horizonte (ver `resolver`).
   */
  encolar(triple: Triple): void {
    this.pendientes.push({
      triple,
      bloqueObjetivo: triple.bloque + this.horizonteBloques,
      midDecision: triple.estado.mid,
    });
  }

  /**
   * Resuelve los triples cuyo horizonte ya se cumplió, usando el mid actual,
   * y escribe cada línea completa en el JSONL. Se llama una vez por bloque.
   */
  async resolver(bloqueActual: number, midActual: number): Promise<void> {
    if (this.pendientes.length === 0 || midActual <= 0) return;

    const listos = this.pendientes.filter(
      (p) => bloqueActual >= p.bloqueObjetivo,
    );
    if (listos.length === 0) return;
    this.pendientes = this.pendientes.filter(
      (p) => bloqueActual < p.bloqueObjetivo,
    );

    await this.asegurarDir();
    for (const p of listos) {
      const retornoBps =
        p.midDecision > 0
          ? ((midActual - p.midDecision) / p.midDecision) * 10_000
          : 0;
      p.triple.resultado = {
        midFuturo: redondear(midActual, 8),
        subio: midActual > p.midDecision,
        retornoBps: redondear(retornoBps, 2),
        bloqueResolucion: bloqueActual,
      };
      await appendFile(
        this.ruta,
        JSON.stringify(p.triple) + "\n",
        "utf8",
      ).catch((e) => {
        console.error("No se pudo escribir el registro de calibración:", e);
      });
      this.resueltos++;
    }
  }

  /** Triples resueltos y escritos en esta sesión. */
  get tamano(): number {
    return this.resueltos;
  }

  /** Triples aún sin resultado (a la espera de cumplir su horizonte). */
  get pendiente(): number {
    return this.pendientes.length;
  }

  /**
   * Lee el JSONL y calcula las métricas de calibración de la pregunta
   * direccional: ¿coincide P(alza) del modelo con la frecuencia real de subida?
   * (article.md, Parte 6). Sólo cuenta triples ya resueltos.
   */
  async analizar(nBins = 10): Promise<AnalisisCalibracion> {
    const vacio: AnalisisCalibracion = {
      muestras: 0,
      brier: 0,
      logLoss: 0,
      ece: 0,
      aciertoDireccional: 0,
      bins: [],
    };

    let contenido: string;
    try {
      contenido = await readFile(this.ruta, "utf8");
    } catch {
      return vacio;
    }

    const pares: Array<{ p: number; y: number; sesgo: string }> = [];
    for (const linea of contenido.split(/\r?\n/)) {
      const l = linea.trim();
      if (!l) continue;
      let t: Triple;
      try {
        t = JSON.parse(l) as Triple;
      } catch {
        continue;
      }
      if (!t.resultado || typeof t.juicios?.probAlza !== "number") continue;
      pares.push({
        p: clamp(t.juicios.probAlza, 0, 1),
        y: t.resultado.subio ? 1 : 0,
        sesgo: t.juicios.sesgoDireccional,
      });
    }

    if (pares.length === 0) return vacio;

    let brier = 0;
    let logLoss = 0;
    let aciertos = 0;
    let conSesgo = 0;
    const bins = Array.from({ length: nBins }, (_, i) => ({
      desde: i / nBins,
      hasta: (i + 1) / nBins,
      n: 0,
      sumaP: 0,
      sumaY: 0,
    }));

    const eps = 1e-9;
    for (const { p, y, sesgo } of pares) {
      brier += (p - y) ** 2;
      logLoss += -(y * Math.log(p + eps) + (1 - y) * Math.log(1 - p + eps));

      if (sesgo === "alza" || sesgo === "baja") {
        conSesgo++;
        const acerto = (sesgo === "alza" && y === 1) || (sesgo === "baja" && y === 0);
        if (acerto) aciertos++;
      }

      const idx = Math.min(nBins - 1, Math.floor(p * nBins));
      bins[idx]!.n++;
      bins[idx]!.sumaP += p;
      bins[idx]!.sumaY += y;
    }

    const n = pares.length;
    let ece = 0;
    const binsOut = bins
      .filter((b) => b.n > 0)
      .map((b) => {
        const probMedia = b.sumaP / b.n;
        const frecReal = b.sumaY / b.n;
        ece += (b.n / n) * Math.abs(probMedia - frecReal);
        return {
          desde: b.desde,
          hasta: b.hasta,
          n: b.n,
          probMedia: redondear(probMedia, 4),
          frecReal: redondear(frecReal, 4),
        };
      });

    return {
      muestras: n,
      brier: redondear(brier / n, 6),
      logLoss: redondear(logLoss / n, 6),
      ece: redondear(ece, 6),
      aciertoDireccional: conSesgo > 0 ? redondear(aciertos / conSesgo, 4) : 0,
      bins: binsOut,
    };
  }
}

function redondear(x: number, decimales: number): number {
  const f = 10 ** decimales;
  return Math.round(x * f) / f;
}

function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}
