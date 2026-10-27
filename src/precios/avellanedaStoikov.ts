/**
 * Motor de precios Avellaneda-Stoikov — CÓDIGO DETERMINISTA.
 *
 * "La mitad determinista del market making son matemáticas de hace 50 años y
 *  se queda en código." (article.md, Parte 5)
 *
 * Calcula el precio de reserva y el spread óptimo cada bloque. Jev NO fija
 * precios: sólo responde si el entorno merece que coticemos (eso lo decide
 * el motor de política a partir de la batería de juicios).
 *
 * Modelo (Avellaneda & Stoikov, 2008):
 *   precio_reserva = s - q * gamma * sigma^2 * (T - t)
 *   spread_optimo  = gamma * sigma^2 * (T - t) + (2/gamma) * ln(1 + gamma/kappa)
 *
 * Aquí trabajamos por bloque con un horizonte normalizado (T - t) = 1, lo que
 * es habitual en market making continuo intradía.
 */

import type { EstadoMercado, PreciosCotizacion } from "../types.js";

export interface OpcionesAS {
  /** Aversión al riesgo del inventario (gamma > 0). */
  gamma: number;
  /** Intensidad de llegada de órdenes (kappa > 0). */
  kappa: number;
  /** Inventario máximo, para normalizar q. */
  inventarioMax: number;
  /** Ticks dentro del touch donde colocar la orden post-only. */
  ticksDentro: number;
}

export class MotorAvellanedaStoikov {
  constructor(private readonly opciones: OpcionesAS) {}

  /**
   * Calcula precios de cotización.
   *
   * @param estado    Estado de mercado del bloque.
   * @param tamTick   Tamaño de tick del par (para colocar dentro del touch).
   * @param horizonte Factor (T - t) normalizado en [0, 1]. Por defecto 1.
   */
  calcular(
    estado: EstadoMercado,
    tamTick: number,
    horizonte = 1,
  ): PreciosCotizacion {
    const { gamma, kappa, inventarioMax } = this.opciones;

    // sigma: volatilidad como fracción (bps -> fracción).
    const sigma = estado.volRealizadaBps / 10_000;
    const sigma2 = sigma * sigma;

    // Inventario normalizado q en [-1, 1].
    const q =
      inventarioMax > 0
        ? Math.max(-1, Math.min(1, estado.inventario / inventarioMax))
        : 0;

    // Precio de reserva: se desplaza en contra del inventario para reducirlo.
    const ajusteInventario = q * gamma * sigma2 * horizonte;
    const precioReserva = estado.microprecio * (1 - ajusteInventario);

    // Spread óptimo (en fracción del precio).
    const spreadFrac =
      gamma * sigma2 * horizonte +
      (2 / gamma) * Math.log(1 + gamma / kappa);

    // Semi-spread teórico (informativo), acotado para no dispararse cuando
    // gamma es pequeña (el término base de AS crece con 1/gamma).
    const semiSpreadFrac = Math.min(spreadFrac / 2, 0.05);

    // Sesgo de inventario: desplaza el centro de cotización respecto al
    // microprecio para empujar el inventario de vuelta a cero (reserva AS).
    const sesgo = precioReserva - estado.microprecio;

    // Post-only "un tick dentro del touch": las órdenes descansan PEGADAS al
    // touch (como en jev-trader), no lejos, para ganar el spread. El sesgo de
    // inventario las inclina, y siempre se mantienen dentro de la banda.
    const dentro = this.opciones.ticksDentro * tamTick;

    let precioCompra = estado.bestBid + dentro + sesgo;
    let precioVenta = estado.bestAsk - dentro + sesgo;

    // Nunca cruzar el libro y mantener compra < venta.
    precioCompra = clamp(
      precioCompra,
      estado.bestBid - dentro,
      estado.bestAsk - tamTick,
    );
    precioVenta = clamp(
      precioVenta,
      estado.bestBid + tamTick,
      estado.bestAsk + dentro,
    );

    return {
      precioReserva: redondear(precioReserva, 8),
      spreadOptimo: redondear(semiSpreadFrac * 2 * 10_000, 2), // en bps
      precioCompra: redondear(precioCompra, 8),
      precioVenta: redondear(precioVenta, 8),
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
