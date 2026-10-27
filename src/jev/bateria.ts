/**
 * Batería de juicios — las preguntas atómicas que se envían a Jev.
 *
 * "Una pregunta es una demo. La batería completa en una sola llamada es el
 *  patrón profesional." (article.md, Parte 4)
 *
 * Regla de diseño oficial: preguntas ATÓMICAS, compuestas en código.
 * Si una pregunta necesita razonar o pesar varios factores, se descompone.
 * Cada factor se pregunta por separado y se combina con nuestros pesos.
 * Cuando cambian las prioridades, editas un coeficiente, no un prompt.
 *
 * Las 6 preguntas se evalúan EN PARALELO y de forma AISLADA en una sola
 * llamada, al coste de latencia de una sola pregunta.
 */

import type {
  EstadoMercado,
  Juicios,
  Pregunta,
  ResultadoJev,
  Regimen,
  Sesgo,
} from "../types.js";

/** Identificadores estables de cada pregunta (usados en logs y calibración). */
export const IDS = {
  regimen: "regimen",
  toxicidad: "toxicidad_flujo",
  entorno: "entorno_cotizacion",
  seleccionAdversa: "riesgo_seleccion_adversa",
  direccion: "sesgo_direccional",
  ejecucion: "calidad_ejecucion",
} as const;

/**
 * Define la batería de preguntas para un estado de mercado dado.
 * El estado se pasa aparte al cliente; aquí sólo van los enunciados tipados.
 */
export function construirBateria(horizonteBloques: number): Pregunta[] {
  return [
    {
      id: IDS.regimen,
      tipo: "choice",
      texto:
        "Dado el estado del order book, ¿en qué régimen está el mercado ahora mismo?",
      opciones: ["tendencial", "reversion", "caotico"],
    },
    {
      id: IDS.toxicidad,
      tipo: "noul",
      texto:
        "¿Qué probabilidad hay de que el flujo entrante sea informado/tóxico (adverso para quien provee liquidez)?",
    },
    {
      id: IDS.entorno,
      tipo: "score",
      texto:
        "Puntúa lo atractivo que es este entorno para colocar cotizaciones de market making.",
      rango: [0, 3],
    },
    {
      id: IDS.seleccionAdversa,
      tipo: "noul",
      texto:
        "¿Qué probabilidad hay de sufrir selección adversa si cotizamos ambos lados en el próximo bloque?",
    },
    {
      id: IDS.direccion,
      tipo: "choice",
      texto: `¿Hacia dónde se moverá el mid en los próximos ${horizonteBloques} bloques?`,
      opciones: ["alza", "baja", "neutral"],
    },
    {
      id: IDS.ejecucion,
      tipo: "score",
      texto:
        "Puntúa la calidad de ejecución reciente (0 = degradada, 3 = excelente).",
      rango: [0, 3],
    },
  ];
}

/**
 * Serializa el estado a un objeto compacto y numérico para Jev.
 * Se mantiene por debajo de ~400 tokens: sólo cifras, sin prosa.
 */
export function estadoParaJev(estado: EstadoMercado): Record<string, number> {
  return {
    mid: estado.mid,
    spread_bps: estado.spreadBps,
    microprecio: estado.microprecio,
    desequilibrio: estado.desequilibrio,
    vol_bps: estado.volRealizadaBps,
    flujo_comprador: estado.flujoComprador,
    inventario: estado.inventario,
    ratio_inventario: estado.ratioInventario,
    drawdown: estado.drawdown,
    desviacion_vwap_bps: estado.desviacionVwapBps,
  };
}

/**
 * Interpreta el ResultadoJev crudo como juicios tipados y legibles.
 * Aísla al resto del sistema del formato de la respuesta del modelo.
 */
export function interpretar(resultado: ResultadoJev): Juicios {
  const r = resultado.respuestas;

  const regimenResp = r[IDS.regimen];
  const regimen: Regimen =
    regimenResp?.tipo === "choice"
      ? (regimenResp.eleccion as Regimen)
      : "caotico";
  const regimenProb =
    regimenResp?.tipo === "choice"
      ? (regimenResp.probabilidades[regimen] ?? 0)
      : 0;

  const direccionResp = r[IDS.direccion];
  const sesgo: Sesgo =
    direccionResp?.tipo === "choice"
      ? (direccionResp.eleccion as Sesgo)
      : "neutral";
  const probAlza =
    direccionResp?.tipo === "choice"
      ? (direccionResp.probabilidades["alza"] ?? 0)
      : 0;

  return {
    regimen,
    regimenProb,
    toxicidadFlujo: valorNoul(r[IDS.toxicidad]),
    entornoCotizacion: valorScore(r[IDS.entorno]),
    riesgoSeleccionAdversa: valorNoul(r[IDS.seleccionAdversa]),
    sesgoDireccional: sesgo,
    probAlza,
    calidadEjecucion: valorScore(r[IDS.ejecucion]),
  };
}

function valorNoul(resp: ResultadoJev["respuestas"][string] | undefined): number {
  return resp?.tipo === "noul" ? resp.valor : 0;
}

function valorScore(
  resp: ResultadoJev["respuestas"][string] | undefined,
): number {
  return resp?.tipo === "score" ? resp.valor : 0;
}
