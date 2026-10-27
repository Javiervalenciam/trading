/**
 * Venue simulado — genera un order book sintético con caminata aleatoria.
 *
 * Permite desarrollar y probar TODO el pipeline (estado -> Jev -> política ->
 * riesgo -> ejecución -> dashboard) sin conexión a una cadena real.
 *
 * Modelo de fills en dry-run (como en jev-trader): una orden colocada descansa
 * un bloque; si un "print" sintético cruza su precio, se rellena (simulated).
 */

import type { Fill, Libro, Orden, Trade } from "../types.js";
import type { PeticionOrden, Venue } from "./venue.js";

export interface OpcionesVenueSimulado {
  par: string;
  tamTick: number;
  /** Precio inicial del mid. */
  precioInicial: number;
  /** Volatilidad por bloque (fracción del precio). */
  volatilidad: number;
}

interface OrdenViva {
  id: number;
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  bloquesVivo: number;
}

export class VenueSimulado implements Venue {
  readonly nombre = "simulado";
  readonly par: string;
  readonly tamTick: number;
  readonly dryRun = true;

  private mid: number;
  private readonly vol: number;
  private bloque = 100_000_000;
  private siguienteId = 1;
  private vivas: OrdenViva[] = [];
  private tradesPendientes: Trade[] = [];
  private fillsPendientes: Fill[] = [];

  constructor(opciones: OpcionesVenueSimulado) {
    this.par = opciones.par;
    this.tamTick = opciones.tamTick;
    this.mid = opciones.precioInicial;
    this.vol = opciones.volatilidad;
  }

  async leerLibro(): Promise<Libro> {
    this.bloque++;

    // Caminata aleatoria del mid con reversión suave a la media.
    const choque = (Math.random() - 0.5) * 2 * this.vol * this.mid;
    this.mid = Math.max(this.tamTick * 10, this.mid + choque);

    // Spread de 8-18 ticks: mantiene el spreadBps por encima del suelo típico
    // de riesgo (~3 bps a este nivel de precio) la mayoría de los bloques.
    const spread = this.tamTick * (8 + Math.floor(Math.random() * 11));
    const bestBid = redondearTick(this.mid - spread / 2, this.tamTick);
    const bestAsk = redondearTick(this.mid + spread / 2, this.tamTick);

    const bids = construirLado(bestBid, -this.tamTick, 8);
    const asks = construirLado(bestAsk, this.tamTick, 8);

    // Genera prints sintéticos y comprueba fills de nuestras órdenes vivas.
    this.generarTradesYFills(bestBid, bestAsk);

    return {
      bloque: this.bloque,
      ts: Date.now(),
      bids,
      asks,
    };
  }

  async leerTrades(): Promise<Trade[]> {
    const t = this.tradesPendientes;
    this.tradesPendientes = [];
    return t;
  }

  async colocar(peticion: PeticionOrden): Promise<Orden> {
    // Cancela las órdenes indicadas.
    if (peticion.cancelar.length > 0) {
      this.vivas = this.vivas.filter((o) => !peticion.cancelar.includes(o.id));
    }

    const id = this.siguienteId++;
    this.vivas.push({
      id,
      lado: peticion.lado,
      precio: peticion.precio,
      tamano: peticion.tamano,
      bloquesVivo: 0,
    });

    return {
      lado: peticion.lado,
      precio: peticion.precio,
      tamano: peticion.tamano,
      estado: "simulada",
      txHash: null,
      orderId: id,
      gasEstimado: 0, // sin coste de gas en simulación
      cancela: peticion.cancelar,
      capado: false,
    };
  }

  async leerFills(): Promise<Fill[]> {
    const f = this.fillsPendientes;
    this.fillsPendientes = [];
    return f;
  }

  ordenesVivas(): number[] {
    return this.vivas.map((o) => o.id);
  }

  /** Genera prints y rellena órdenes vivas cuyo precio se cruza. */
  private generarTradesYFills(bestBid: number, bestAsk: number): void {
    const numTrades = Math.floor(Math.random() * 4);
    for (let i = 0; i < numTrades; i++) {
      const lado: "compra" | "venta" = Math.random() > 0.5 ? "compra" : "venta";
      const precio = lado === "compra" ? bestAsk : bestBid;
      const tamano = 50 + Math.floor(Math.random() * 200);
      this.tradesPendientes.push({ ts: Date.now(), precio, tamano, lado });
    }

    // Comprueba fills: una orden viva se rellena si un print la cruza.
    const restantes: OrdenViva[] = [];
    for (const o of this.vivas) {
      o.bloquesVivo++;
      const cruzada =
        (o.lado === "compra" && bestBid <= o.precio && o.bloquesVivo >= 1) ||
        (o.lado === "venta" && bestAsk >= o.precio && o.bloquesVivo >= 1);

      // Probabilidad de fill si está cruzada.
      if (cruzada && Math.random() < 0.4) {
        this.fillsPendientes.push({
          lado: o.lado,
          precio: o.precio,
          tamano: o.tamano,
          txHash: null,
          orderId: o.id,
          simulado: true,
        });
      } else {
        restantes.push(o);
      }
    }
    this.vivas = restantes;
  }
}

function redondearTick(precio: number, tick: number): number {
  return Math.round(precio / tick) * tick;
}

function construirLado(
  mejor: number,
  paso: number,
  niveles: number,
): { precio: number; tamano: number }[] {
  const lado: { precio: number; tamano: number }[] = [];
  for (let i = 0; i < niveles; i++) {
    lado.push({
      precio: redondearTick(mejor + paso * i, Math.abs(paso)),
      tamano: 100 + Math.floor(Math.random() * 400),
    });
  }
  return lado;
}
