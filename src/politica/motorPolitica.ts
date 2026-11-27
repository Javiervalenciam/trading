/**
 * Motor de política — CÓDIGO DETERMINISTA.
 *
 * Convierte los juicios de Jev en una acción concreta. Los umbrales viven
 * AQUÍ, en código, no en el modelo (docs de confianza de TypeSafe).
 *
 * Tres puntos a interiorizar (article.md, Parte 4):
 *   1. Los umbrales viven en tu código, uno por acción, escalado a lo que
 *      cuesta equivocarse en esa acción concreta.
 *   2. Un umbral por acción, no uno para todo el sistema.
 *   3. Kelly fraccionario, (2p - 1) tope en un cuarto, sólo es defendible
 *      porque RLCD hace que p signifique algo. Con logprobs de un LLM es ficción.
 */

import type { Decision, Juicios } from "../types.js";

export interface OpcionesPolitica {
  /** Confianza mínima para actuar sobre la señal direccional. */
  umbralConfianzaDireccion: number;
  /** Toxicidad por encima de la cual se ensancha o se abstiene. */
  umbralToxicidad: number;
  /** Fracción de Kelly máxima (cuarto de Kelly recomendado). */
  kellyMax: number;
  /** Tamaño base de la orden. */
  tamanoOrden: number;
}

export class MotorPolitica {
  constructor(private readonly opciones: OpcionesPolitica) {}

  /**
   * Decide la acción a partir de los juicios de la batería.
   * Composición en código: cada factor se evalúa por separado y se combina.
   */
  decidir(juicios: Juicios): Decision {
    const {
      umbralConfianzaDireccion,
      umbralToxicidad,
      kellyMax,
      tamanoOrden,
    } = this.opciones;

    // 1) Entorno no apto para cotizar: entorno bajo o régimen caótico.
    if (juicios.entornoCotizacion < 1 || juicios.regimen === "caotico") {
      return {
        accion: "mantener",
        tamano: 0,
        motivo: `Entorno pobre (score ${juicios.entornoCotizacion.toFixed(
          2,
        )}) o régimen ${juicios.regimen}: no se cotiza.`,
        kelly: 0,
      };
    }

    // 2) Flujo tóxico o alta selección adversa: ensanchar spread (defensivo).
    if (
      juicios.toxicidadFlujo > umbralToxicidad ||
      juicios.riesgoSeleccionAdversa > umbralToxicidad
    ) {
      return {
        accion: "ensanchar",
        tamano: tamanoOrden,
        motivo: `Flujo tóxico (${juicios.toxicidadFlujo.toFixed(
          2,
        )}) / selección adversa (${juicios.riesgoSeleccionAdversa.toFixed(
          2,
        )}): se ensancha el spread.`,
        kelly: 0,
      };
    }

    // 3) Señal direccional con confianza suficiente: sesgar el lado.
    const probDir =
      juicios.sesgoDireccional === "alza"
        ? juicios.probAlza
        : juicios.sesgoDireccional === "baja"
          ? 1 - juicios.probAlza
          : 0.5;

    if (
      juicios.sesgoDireccional !== "neutral" &&
      probDir >= umbralConfianzaDireccion
    ) {
      // Kelly fraccionario: f = (2p - 1), topado a kellyMax.
      const kelly = Math.min(Math.max(2 * probDir - 1, 0), kellyMax);
      // Redondeo a 6 decimales (no a enteros): con monedas caras (BNB, BTC) el tamaño es < 1.
      const tamano = Math.round(tamanoOrden * (1 + kelly) * 1e6) / 1e6;
      return {
        accion:
          juicios.sesgoDireccional === "alza" ? "cotizar_compra" : "cotizar_venta",
        tamano,
        motivo: `Sesgo ${juicios.sesgoDireccional} p=${probDir.toFixed(
          2,
        )} ≥ ${umbralConfianzaDireccion}: Kelly=${kelly.toFixed(2)}.`,
        kelly,
      };
    }

    // 4) Caso base: market making simétrico en ambos lados.
    return {
      accion: "cotizar_ambos",
      tamano: tamanoOrden,
      motivo: `Entorno estable (régimen ${juicios.regimen}): market making en ambos lados.`,
      kelly: 0,
    };
  }
}
