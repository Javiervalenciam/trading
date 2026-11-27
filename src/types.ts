/**
 * Tipos de dominio compartidos por todo el sistema.
 *
 * Filosofía (ver README y article.md):
 *   - El CÓDIGO calcula el estado (determinista).
 *   - JEV interpreta el estado (juicio probabilístico).
 *   - El CÓDIGO aplica la política (umbrales).
 *   - La EJECUCIÓN coloca la orden.
 */

// ----------------------------------------------------------------------------
//  Order book y mercado
// ----------------------------------------------------------------------------

/** Un nivel del libro: precio y tamaño agregado. */
export interface NivelLibro {
  precio: number;
  tamano: number;
}

/** Instantánea cruda del order book en un bloque. */
export interface Libro {
  bloque: number;
  ts: number;
  bids: NivelLibro[];
  asks: NivelLibro[];
}

/** Un trade observado en el feed (para medir el flujo). */
export interface Trade {
  ts: number;
  precio: number;
  tamano: number;
  /** Lado del agresor: 'compra' si el taker compró, 'venta' si vendió. */
  lado: "compra" | "venta";
}

// ----------------------------------------------------------------------------
//  Motor de estado — instantánea densa y numérica (< 400 tokens)
// ----------------------------------------------------------------------------

/**
 * Estado determinista calculado por código en cada bloque.
 * Todos los campos usan SÓLO información estrictamente anterior a la decisión
 * (disciplina de timestamp absoluta). Esto es lo que se envía a Jev.
 */
export interface EstadoMercado {
  bloque: number;
  ts: number;

  // Precios
  mid: number;
  bestBid: number;
  bestAsk: number;
  spreadBps: number;
  microprecio: number;

  // Microestructura
  /** Desequilibrio del libro en [-1, 1]: >0 presión compradora. */
  desequilibrio: number;
  /** Volatilidad realizada (rolling) en bps. */
  volRealizadaBps: number;
  /** Ratio de flujo agresor: volumen comprador / volumen total en [0, 1]. */
  flujoComprador: number;

  // Posición e inventario
  inventario: number;
  /** Inventario normalizado por el máximo, en [-1, 1]. */
  ratioInventario: number;
  drawdown: number;

  // Referencias
  /** Desviación del mid respecto al VWAP reciente, en bps. */
  desviacionVwapBps: number;
}

// ----------------------------------------------------------------------------
//  Interfaz con Jev — tres primitivas (Noul, Choice, Score)
// ----------------------------------------------------------------------------

/** Tipos de pregunta soportados por el modelo System One. */
export type TipoPregunta = "noul" | "choice" | "score";

/** Una pregunta atómica dirigida a Jev. */
export interface Pregunta {
  id: string;
  tipo: TipoPregunta;
  /** Enunciado de la pregunta (compacto y específico). */
  texto: string;
  /** Opciones para 'choice' (hasta 255). */
  opciones?: string[];
  /** Rango [min, max] para 'score'. */
  rango?: [number, number];
}

/** Respuesta de una pregunta 'noul' (valor calibrado en [0, 1]). */
export interface RespuestaNoul {
  id: string;
  tipo: "noul";
  valor: number;
  confianza: number;
}

/** Respuesta de una pregunta 'choice' (opción elegida + distribución). */
export interface RespuestaChoice {
  id: string;
  tipo: "choice";
  eleccion: string;
  probabilidades: Record<string, number>;
  confianza: number;
}

/** Respuesta de una pregunta 'score' (nota sobre el rango definido). */
export interface RespuestaScore {
  id: string;
  tipo: "score";
  valor: number;
  confianza: number;
}

export type Respuesta = RespuestaNoul | RespuestaChoice | RespuestaScore;

/** Resultado completo de una llamada a Jev (batería de juicios). */
export interface ResultadoJev {
  respuestas: Record<string, Respuesta>;
  /** Latencia medida de la llamada, en ms. */
  latenciaMs: number;
  /** Versión del modelo que respondió (para calibración). */
  version: string;
  /** true si la decisión llegó después de la fecha límite del bloque. */
  tardia: boolean;
  /** Origen: 'jev' (API real) o 'mock' (heurística de respaldo). */
  origen: "jev" | "mock";
}

// ----------------------------------------------------------------------------
//  Batería de juicios — lectura semántica del ResultadoJev
// ----------------------------------------------------------------------------

export type Regimen = "tendencial" | "reversion" | "caotico";
export type Sesgo = "alza" | "baja" | "neutral";

/** Interpretación tipada de las 6 preguntas de la batería. */
export interface Juicios {
  regimen: Regimen;
  regimenProb: number;
  toxicidadFlujo: number;
  entornoCotizacion: number; // score 0-3
  riesgoSeleccionAdversa: number;
  sesgoDireccional: Sesgo;
  probAlza: number;
  calidadEjecucion: number; // score 0-3
}

// ----------------------------------------------------------------------------
//  Política y ejecución
// ----------------------------------------------------------------------------

export type Accion =
  | "cotizar_ambos" // market making normal, ambos lados
  | "cotizar_compra" // sólo lado comprador
  | "cotizar_venta" // sólo lado vendedor
  | "ensanchar" // cotizar con spread ampliado
  | "mantener" // no colocar orden este bloque
  | "aplanar"; // cerrar inventario

/** Decisión de política: qué hacer y con qué tamaño/precio. */
export interface Decision {
  accion: Accion;
  /** Tamaño sugerido tras el sizing de Kelly. */
  tamano: number;
  /** Motivo legible (para dashboard y auditoría). */
  motivo: string;
  /** Fracción de Kelly aplicada (si procede). */
  kelly: number;
}

/** Precios de cotización derivados por el motor Avellaneda-Stoikov. */
export interface PreciosCotizacion {
  precioReserva: number;
  spreadOptimo: number;
  precioCompra: number;
  precioVenta: number;
}

/** Orden colocada (o simulada) en un bloque. */
export interface Orden {
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  estado: "enviada" | "colocada" | "revertida" | "simulada" | "perdida";
  txHash: string | null;
  orderId: number | null;
  gasEstimado: number;
  /** Órdenes anteriores canceladas en este batch. */
  cancela: number[];
  /** true si el cap de inventario forzó el lado. */
  capado: boolean;
}

/** Un fill (ejecución) detectado. */
export interface Fill {
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  txHash: string | null;
  orderId: number | null;
  simulado: boolean;
  /** Comisión del exchange en USD (modo paper la simula). */
  comisionUsd?: number;
}

/** Estado de la posición y PnL. */
export interface Posicion {
  lado: "largo" | "corto" | "plano";
  tamano: number;
  precioEntrada: number;
  pnlNoRealizadoUsd: number;
}

/** Acumulados de la sesión. */
export interface Totales {
  bloques: number;
  decisiones: number;
  cotizaciones: number;
  fills: number;
  revertidas: number;
  bloquesTardios: number;
  costeJevUsd: number;
  gasUsd: number;
  /** Comisiones de exchange acumuladas (ya restadas del PnL). */
  comisionesUsd: number;
  pnlRealizadoUsd: number;
  pnlUsd: number;
  pnlPct: number;
}

/** Evento completo que se emite por bloque (al dashboard vía SSE). */
export interface EventoBloque {
  /** Mercado del evento (p. ej. XRPUSDT). */
  par?: string;
  bloque: number;
  ts: number;
  estado: EstadoMercado;
  juicios: Juicios | null;
  jev: Pick<ResultadoJev, "latenciaMs" | "version" | "tardia" | "origen"> | null;
  decision: Decision;
  precios: PreciosCotizacion | null;
  orden: Orden | null;
  fill: Fill | null;
  /** TODOS los fills del bloque (`fill` es solo el último). */
  fills?: Fill[];
  posicion: Posicion;
  totales: Totales;
  /** Vetos de riesgo disparados este bloque, si los hay. */
  vetos: string[];
  /** Nivel activo de la escalera de respaldo. */
  nivelRespaldo: string;
}
