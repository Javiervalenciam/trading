/**
 * Motor de estado — CÓDIGO DETERMINISTA.
 *
 * "Nunca gastes una llamada a Jev en aritmética." (article.md, Parte 4)
 *
 * En cada bloque calcula una instantánea compacta y numérica del mercado.
 * Todo lo computable (mid, spread, imbalance, volatilidad, VWAP, inventario,
 * drawdown) se resuelve aquí. Jev sólo interpreta este estado.
 *
 * Reglas:
 *   1. Denso y numérico (se paga por token de entrada).
 *   2. Disciplina de timestamp: sólo información estrictamente anterior.
 *   3. Registrar cada instantánea con su decisión (datos de calibración).
 */

import type { EstadoMercado, Libro, Trade } from "../types.js";

export interface OpcionesMotorEstado {
  /** Tamaño de la ventana para volatilidad y flujo (nº de observaciones). */
  ventana: number;
  /** Inventario máximo para normalizar el ratio. */
  inventarioMax: number;
}

export class MotorEstado {
  private readonly ventana: number;
  private readonly inventarioMax: number;

  /** Historial de precios medios para volatilidad realizada. */
  private historialMid: number[] = [];
  /** Historial de trades recientes para el análisis de flujo. */
  private historialTrades: Trade[] = [];
  /** Pico de equity para el cálculo de drawdown. */
  private picoEquity = 0;

  constructor(opciones: OpcionesMotorEstado) {
    this.ventana = opciones.ventana;
    this.inventarioMax = opciones.inventarioMax;
  }

  /** Registra los trades observados desde el último bloque. */
  registrarTrades(trades: Trade[]): void {
    this.historialTrades.push(...trades);
    // Recorta al tamaño de ventana.
    const exceso = this.historialTrades.length - this.ventana;
    if (exceso > 0) this.historialTrades.splice(0, exceso);
  }

  /**
   * Calcula la instantánea de estado para un bloque.
   *
   * @param libro         Order book crudo del bloque.
   * @param inventario    Inventario neto actual (unidades base).
   * @param equityUsd     Equity actual en USD (para drawdown).
   */
  calcular(libro: Libro, inventario: number, equityUsd: number): EstadoMercado {
    const bestBid = libro.bids[0]?.precio ?? 0;
    const bestAsk = libro.asks[0]?.precio ?? 0;
    const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
    const spreadBps = mid > 0 ? ((bestAsk - bestBid) / mid) * 10_000 : 0;

    // Actualiza historial de mid para volatilidad.
    if (mid > 0) {
      this.historialMid.push(mid);
      const exceso = this.historialMid.length - this.ventana;
      if (exceso > 0) this.historialMid.splice(0, exceso);
    }

    const desequilibrio = this.calcularDesequilibrio(libro);
    const microprecio = this.calcularMicroprecio(libro, mid);
    const volRealizadaBps = this.calcularVolatilidadBps();
    const flujoComprador = this.calcularFlujoComprador();
    const desviacionVwapBps = this.calcularDesviacionVwap(mid);

    // Drawdown desde el pico de equity.
    this.picoEquity = Math.max(this.picoEquity, equityUsd);
    const drawdown =
      this.picoEquity > 0 ? (this.picoEquity - equityUsd) / this.picoEquity : 0;

    const ratioInventario =
      this.inventarioMax > 0
        ? Math.max(-1, Math.min(1, inventario / this.inventarioMax))
        : 0;

    return {
      bloque: libro.bloque,
      ts: libro.ts,
      mid: redondear(mid, 8),
      bestBid: redondear(bestBid, 8),
      bestAsk: redondear(bestAsk, 8),
      spreadBps: redondear(spreadBps, 2),
      microprecio: redondear(microprecio, 8),
      desequilibrio: redondear(desequilibrio, 4),
      volRealizadaBps: redondear(volRealizadaBps, 2),
      flujoComprador: redondear(flujoComprador, 4),
      inventario: redondear(inventario, 4),
      ratioInventario: redondear(ratioInventario, 4),
      drawdown: redondear(drawdown, 4),
      desviacionVwapBps: redondear(desviacionVwapBps, 2),
    };
  }

  /**
   * Desequilibrio del libro ponderado por los primeros N niveles.
   * Devuelve un valor en [-1, 1]: positivo => presión compradora.
   */
  private calcularDesequilibrio(libro: Libro, niveles = 5): number {
    const volBids = suma(libro.bids.slice(0, niveles).map((n) => n.tamano));
    const volAsks = suma(libro.asks.slice(0, niveles).map((n) => n.tamano));
    const total = volBids + volAsks;
    return total > 0 ? (volBids - volAsks) / total : 0;
  }

  /**
   * Microprecio: mid ponderado por el desequilibrio del mejor nivel.
   * Mejor estimador del "precio justo" que el mid simple.
   */
  private calcularMicroprecio(libro: Libro, mid: number): number {
    const bid = libro.bids[0];
    const ask = libro.asks[0];
    if (!bid || !ask) return mid;
    const total = bid.tamano + ask.tamano;
    if (total <= 0) return mid;
    // El precio se acerca al lado con menos volumen (que se agotará antes).
    return (bid.precio * ask.tamano + ask.precio * bid.tamano) / total;
  }

  /** Volatilidad realizada como desviación estándar de retornos, en bps. */
  private calcularVolatilidadBps(): number {
    if (this.historialMid.length < 3) return 0;
    const retornos: number[] = [];
    for (let i = 1; i < this.historialMid.length; i++) {
      const prev = this.historialMid[i - 1]!;
      const cur = this.historialMid[i]!;
      if (prev > 0) retornos.push((cur - prev) / prev);
    }
    if (retornos.length === 0) return 0;
    const media = suma(retornos) / retornos.length;
    const varianza =
      suma(retornos.map((r) => (r - media) ** 2)) / retornos.length;
    return Math.sqrt(varianza) * 10_000;
  }

  /** Ratio de volumen agresor comprador sobre el total, en [0, 1]. */
  private calcularFlujoComprador(): number {
    if (this.historialTrades.length === 0) return 0.5;
    let comprador = 0;
    let total = 0;
    for (const t of this.historialTrades) {
      total += t.tamano;
      if (t.lado === "compra") comprador += t.tamano;
    }
    return total > 0 ? comprador / total : 0.5;
  }

  /** Desviación del mid respecto al VWAP de los trades recientes, en bps. */
  private calcularDesviacionVwap(mid: number): number {
    if (this.historialTrades.length === 0 || mid <= 0) return 0;
    let pv = 0;
    let v = 0;
    for (const t of this.historialTrades) {
      pv += t.precio * t.tamano;
      v += t.tamano;
    }
    if (v <= 0) return 0;
    const vwap = pv / v;
    return ((mid - vwap) / mid) * 10_000;
  }
}

// ----------------------------------------------------------------------------
//  Utilidades numéricas
// ----------------------------------------------------------------------------

function suma(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function redondear(x: number, decimales: number): number {
  const f = 10 ** decimales;
  return Math.round(x * f) / f;
}
