/**
 * Abstracción de venue (exchange / order book on-chain).
 *
 * PUNTO DE ESCALABILIDAD: para conectar un venue real (Kuru en Monad,
 * un DEX de Solana, Hyperliquid...) basta con implementar esta interfaz y
 * seleccionarla en la fábrica (`crearVenue`). El resto del sistema no cambia.
 *
 * El loop hace exactamente dos round trips RPC en el camino crítico:
 *   1. leerLibro()  -> un eth_call para el order book.
 *   2. colocar()    -> un eth_sendRawTransaction (batch cancel + post-only).
 */

import type { Fill, Libro, Orden, Trade } from "../types.js";

/** Petición de colocación de una orden post-only. */
export interface PeticionOrden {
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  /** IDs de órdenes a cancelar en el mismo batch. */
  cancelar: number[];
}

export interface Venue {
  readonly nombre: string;
  readonly par: string;
  readonly tamTick: number;
  readonly dryRun: boolean;

  /** Lee el order book del bloque actual (camino crítico: 1 RPC). */
  leerLibro(): Promise<Libro>;

  /** Devuelve los trades observados desde la última llamada. */
  leerTrades(): Promise<Trade[]>;

  /** Coloca (o simula) una orden post-only. Fire-and-forget en real. */
  colocar(peticion: PeticionOrden): Promise<Orden>;

  /** Recoge fills detectados desde la última llamada. */
  leerFills(): Promise<Fill[]>;

  /** IDs de las órdenes vivas conocidas en el libro. */
  ordenesVivas(): number[];

  /** Prepara el venue (conexiones, metadatos). Se llama una vez antes del loop. */
  iniciar?(): Promise<void>;

  /** Libera conexiones al cerrar el proceso. */
  detener?(): void;

  /**
   * Cancela TODAS las órdenes vivas. Obligatorio para un venue real: lo usan la
   * pausa, el interruptor KILL y el comando /parar de Telegram.
   */
  cancelarTodo?(): Promise<void>;
}
