/**
 * Escalera de respaldo (fallback ladder).
 *
 * "Es la razón por la que la mayoría de bots '24/7' son en realidad bots
 *  24/7-hasta-las-2AM." (article.md, Parte 5)
 *
 * Con esta escalera el sistema es autónomo. Sin ella, es autónomo hasta la
 * primera partición de red.
 *
 * Niveles (de mejor a peor):
 *   NORMAL       -> Jev responde a tiempo. Se usa su decisión.
 *   TARDIO       -> Jev llegó tarde a este bloque. Se MANTIENE (nunca cotizar
 *                   sobre estado obsoleto: regla de la fecha límite del bloque).
 *   HEURISTICA   -> Jev falla (error/timeout repetido). Se usa el modelo mock
 *                   determinista como respaldo temporal.
 *   PAUSA        -> El feed de datos falla. Se aplana y se pausa.
 *   DETENIDO     -> Errores persistentes. Halt total, requiere intervención.
 */

export type NivelRespaldo =
  | "NORMAL"
  | "TARDIO"
  | "HEURISTICA"
  | "PAUSA"
  | "DETENIDO";

export interface OpcionesRespaldo {
  /** Fallos de modelo consecutivos antes de pasar a heurística. */
  fallosParaHeuristica: number;
  /** Fallos de modelo consecutivos antes de detener. */
  fallosParaDetener: number;
  /** Fallos de feed consecutivos antes de pausar. */
  fallosFeedParaPausa: number;
}

export class EscaleraRespaldo {
  private nivel: NivelRespaldo = "NORMAL";
  private fallosModelo = 0;
  private fallosFeed = 0;

  constructor(private readonly opciones: OpcionesRespaldo) {}

  get actual(): NivelRespaldo {
    return this.nivel;
  }

  /** Marca que Jev respondió correctamente y a tiempo. */
  exitoModelo(): void {
    this.fallosModelo = 0;
    // Recupera desde HEURISTICA a NORMAL cuando el modelo vuelve.
    if (this.nivel === "HEURISTICA" || this.nivel === "TARDIO") {
      this.nivel = "NORMAL";
    }
  }

  /** Marca que Jev llegó tarde a este bloque (no se cotiza este bloque). */
  modeloTardio(): void {
    if (this.nivel === "NORMAL") this.nivel = "TARDIO";
  }

  /** Marca un fallo del modelo (error o timeout duro). */
  falloModelo(): void {
    this.fallosModelo++;
    if (this.fallosModelo >= this.opciones.fallosParaDetener) {
      this.nivel = "DETENIDO";
    } else if (this.fallosModelo >= this.opciones.fallosParaHeuristica) {
      this.nivel = "HEURISTICA";
    }
  }

  /** Marca que el feed de datos respondió. */
  exitoFeed(): void {
    this.fallosFeed = 0;
    if (this.nivel === "PAUSA") this.nivel = "NORMAL";
  }

  /** Marca un fallo del feed de datos. */
  falloFeed(): void {
    this.fallosFeed++;
    if (this.fallosFeed >= this.opciones.fallosFeedParaPausa) {
      this.nivel = "PAUSA";
    }
  }

  /** true si en el nivel actual se permite colocar órdenes. */
  puedeCotizar(): boolean {
    return this.nivel === "NORMAL" || this.nivel === "HEURISTICA";
  }

  /** true si se debe usar el respaldo heurístico en lugar de Jev. */
  usarHeuristica(): boolean {
    return this.nivel === "HEURISTICA";
  }

  /** true si el sistema debe aplanar la posición (pausa/detenido). */
  debeAplanar(): boolean {
    return this.nivel === "PAUSA" || this.nivel === "DETENIDO";
  }

  /** Reinicio manual tras intervención (sale de DETENIDO). */
  reiniciar(): void {
    this.nivel = "NORMAL";
    this.fallosModelo = 0;
    this.fallosFeed = 0;
  }
}
