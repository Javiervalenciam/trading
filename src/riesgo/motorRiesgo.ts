/**
 * Motor de riesgo — VETOS DUROS, NO NEGOCIABLES.
 *
 * "El motor de riesgo nunca delega en Jev. Vetos deterministas hardcodeados,
 *  comprobados antes de cada orden, cero negociación." (article.md, Parte 5)
 *
 * "Cada límite debe ser comprobable por algo distinto de la propia afirmación
 *  del modelo. Nunca te fíes de 'el sistema dice que se ejecutó'."
 *
 * La capa de riesgo dura SIEMPRE gana sobre la política.
 */

import type { Decision, EstadoMercado, Posicion } from "../types.js";

export interface OpcionesRiesgo {
  perdidaDiariaMaxUsd: number;
  drawdownMax: number;
  spreadMinBps: number;
  gasMaxPorBloque: number;
  inventarioMax: number;
}

export interface ContextoRiesgo {
  estado: EstadoMercado;
  posicion: Posicion;
  /** PnL realizado del día, en USD (negativo = pérdida). */
  pnlDiarioUsd: number;
  /** Coste de gas estimado para la orden de este bloque. */
  gasEstimado: number;
}

export interface ResultadoRiesgo {
  /** Decisión final tras aplicar los vetos (puede degradarse a mantener/aplanar). */
  decision: Decision;
  /** Lista de vetos disparados (vacía si todo pasa). */
  vetos: string[];
}

export class MotorRiesgo {
  constructor(private readonly opciones: OpcionesRiesgo) {}

  /**
   * Aplica todos los vetos duros a una decisión de política.
   * Si algún veto crítico salta, la decisión se degrada a `mantener` o `aplanar`.
   */
  aplicar(decision: Decision, ctx: ContextoRiesgo): ResultadoRiesgo {
    const vetos: string[] = [];
    const { opciones } = this;

    // Veto 1: pérdida diaria máxima superada => parar por completo.
    if (ctx.pnlDiarioUsd <= -Math.abs(opciones.perdidaDiariaMaxUsd)) {
      vetos.push(
        `PÉRDIDA DIARIA: ${ctx.pnlDiarioUsd.toFixed(2)} USD ≤ -${opciones.perdidaDiariaMaxUsd}`,
      );
      return { decision: this.detener(decision, "Pérdida diaria máxima"), vetos };
    }

    // Veto 2: drawdown máximo desde el pico de equity.
    if (ctx.estado.drawdown >= opciones.drawdownMax) {
      vetos.push(
        `DRAWDOWN: ${(ctx.estado.drawdown * 100).toFixed(1)}% ≥ ${(opciones.drawdownMax * 100).toFixed(0)}%`,
      );
      return { decision: this.detener(decision, "Drawdown máximo"), vetos };
    }

    // Veto 3: spread por debajo del mínimo => no cotizar (gas > edge).
    if (ctx.estado.spreadBps < opciones.spreadMinBps) {
      vetos.push(
        `SPREAD ESTRECHO: ${ctx.estado.spreadBps.toFixed(2)} bps < ${opciones.spreadMinBps} bps`,
      );
      return { decision: this.detener(decision, "Spread insuficiente"), vetos };
    }

    // Veto 4: gas por bloque por encima del máximo aceptable.
    if (ctx.gasEstimado > opciones.gasMaxPorBloque) {
      vetos.push(
        `GAS ALTO: ${ctx.gasEstimado.toFixed(4)} > ${opciones.gasMaxPorBloque}`,
      );
      return { decision: this.detener(decision, "Gas por bloque excesivo"), vetos };
    }

    // Veto 5: inventario en el límite => forzar reducción del lado.
    const inv = ctx.estado.inventario;
    if (Math.abs(inv) >= opciones.inventarioMax) {
      vetos.push(
        `INVENTARIO EN LÍMITE: ${inv} (máx ${opciones.inventarioMax})`,
      );
      // Sólo se permite el lado que reduce el inventario.
      const accionReductora = inv > 0 ? "cotizar_venta" : "cotizar_compra";
      return {
        decision: {
          ...decision,
          accion: accionReductora,
          motivo: `Cap de inventario: forzado a ${accionReductora} para reducir.`,
        },
        vetos,
      };
    }

    // Todo pasa: la decisión de política sigue en pie.
    return { decision, vetos };
  }

  /** Degrada la decisión a "mantener" con motivo del veto. */
  private detener(decision: Decision, motivo: string): Decision {
    return {
      ...decision,
      accion: "mantener",
      tamano: 0,
      kelly: 0,
      motivo: `VETO DE RIESGO — ${motivo}. No se coloca orden.`,
    };
  }
}
