/**
 * Venue "binance-paper": precios y trades REALES de Binance, dinero FICTICIO.
 *
 * - Solo lee datos públicos (sin API key, sin cuenta). No puede enviar órdenes
 *   reales: ni siquiera tiene una clave con la que hacerlo.
 * - Simula las órdenes post-only y los fills con un modelo CONSERVADOR:
 *     · Una orden de compra solo se rellena cuando un trade agresor VENDEDOR
 *       ocurre a un precio ESTRICTAMENTE menor que el nuestro (y al revés). Si
 *       el trade es al mismo precio asumimos que había cola por delante.
 *     · Solo cuentan los trades posteriores a la colocación + latencia simulada.
 *     · Se rellena solo cuando el volumen que cruzó nuestro precio alcanza el
 *       tamaño de la orden.
 *     · Se descuenta la comisión maker (por defecto 10 bps = Binance spot VIP 0).
 *     · Una orden que cruzaría el libro se rechaza (post-only).
 * - Aun así es OPTIMISTA en algo: no modela impacto ni selección adversa fina.
 *   Úsalo para comparar y para descartar estrategias, no como promesa de beneficio.
 */

import type { Fill, Libro, Orden, Trade } from "../types.js";
import type { PeticionOrden, Venue } from "./venue.js";
import {
  HOST_REST,
  crearFuente,
  normalizarSimbolo,
  type FuenteMercado,
  type TradeBinance,
} from "./binanceFuentes.js";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface OpcionesBinancePaper {
  par: string;
  /** Comisión maker en puntos básicos (10 = 0,10 %). */
  comisionBps: number;
  feed?: "auto" | "ws" | "rest";
  fuente?: FuenteMercado;
  fetchImpl?: FetchLike;
  ahora?: () => number;
  /** Latencia simulada entre decidir y que la orden esté en el libro. */
  latenciaMs?: number;
  /** Si el libro tiene más edad que esto, el feed se considera caído. */
  maxEdadLibroMs?: number;
}

interface OrdenViva {
  id: number;
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  elegibleDesde: number;
  cruzado: number;
}

interface Filtros {
  tick: number;
  paso: number;
  cantidadMin: number;
  notionalMin: number;
}

export class VenueBinancePaper implements Venue {
  readonly nombre = "binance-paper";
  readonly par: string;
  readonly dryRun = true;
  tamTick = 0.01;

  private readonly simbolo: string;
  private readonly fuente: FuenteMercado;
  private readonly http: FetchLike;
  private readonly ahora: () => number;
  private readonly latenciaMs: number;
  private readonly maxEdad: number;
  private readonly comisionBps: number;

  private filtros: Filtros = { tick: 0.01, paso: 0, cantidadMin: 0, notionalMin: 0 };
  private bloque = 0;
  private siguienteId = 1;
  private vivas: OrdenViva[] = [];
  private tradesPendientes: Trade[] = [];
  private fillsPendientes: Fill[] = [];
  private mejorBid = 0;
  private mejorAsk = Infinity;

  constructor(o: OpcionesBinancePaper) {
    if (!(o.comisionBps >= 0 && o.comisionBps <= 100)) throw new Error("FEE_MAKER_BPS fuera de rango (0-100)");
    this.simbolo = normalizarSimbolo(o.par);
    this.par = this.simbolo;
    this.comisionBps = o.comisionBps;
    this.http = o.fetchImpl ?? ((u, i) => fetch(u, i));
    this.ahora = o.ahora ?? Date.now;
    this.latenciaMs = o.latenciaMs ?? 150;
    this.maxEdad = o.maxEdadLibroMs ?? 5_000;
    this.fuente = o.fuente ?? crearFuente(this.simbolo, o.feed ?? "auto");
  }

  async iniciar(): Promise<void> {
    const r = await this.http(`${HOST_REST}/api/v3/exchangeInfo?symbol=${this.simbolo}`);
    if (!r.ok) throw new Error(`Binance exchangeInfo HTTP ${r.status}: ¿existe el par ${this.simbolo}?`);
    const info = (await r.json()) as { symbols?: any[] };
    const s = info.symbols?.[0];
    if (!s || s.status !== "TRADING") throw new Error(`El par ${this.simbolo} no está en estado TRADING.`);
    const f = (tipo: string) => s.filters?.find((x: any) => x.filterType === tipo) ?? {};
    this.filtros = {
      tick: Number(f("PRICE_FILTER").tickSize) || 0.01,
      paso: Number(f("LOT_SIZE").stepSize) || 0,
      cantidadMin: Number(f("LOT_SIZE").minQty) || 0,
      notionalMin: Number((f("NOTIONAL").minNotional ?? f("MIN_NOTIONAL").minNotional)) || 0,
    };
    this.tamTick = this.filtros.tick;
    await this.fuente.iniciar();
    console.log(
      `Binance paper: ${this.simbolo} · feed ${this.fuente.tipo} · tick ${this.tamTick} · ` +
        `comisión ${this.comisionBps} bps · datos públicos, sin API key, dinero ficticio.`,
    );
  }

  detener(): void {
    this.fuente.detener();
  }

  /** Mínimos del exchange para este par (disponibles tras `iniciar`). */
  get minimos(): { notional: number; cantidad: number; paso: number } {
    return { notional: this.filtros.notionalMin, cantidad: this.filtros.cantidadMin, paso: this.filtros.paso };
  }

  /** Último precio medio conocido (0 si aún no hay libro). */
  get ultimoMid(): number {
    const l = this.fuente.libro();
    const b = l?.bids[0]?.precio ?? 0;
    const a = l?.asks[0]?.precio ?? 0;
    return b > 0 && a > 0 ? (a + b) / 2 : 0;
  }

  async cancelarTodo(): Promise<void> {
    this.vivas = [];
  }

  async leerLibro(): Promise<Libro> {
    const l = this.fuente.libro();
    if (!l || this.ahora() - l.ts > this.maxEdad) {
      throw new Error("Feed de Binance obsoleto o sin datos");
    }
    const nuevos = this.fuente.drenarTrades();
    this.procesarTrades(nuevos);
    for (const t of nuevos) {
      this.tradesPendientes.push({ ts: t.ts, precio: t.precio, tamano: t.tamano, lado: t.lado });
    }
    this.mejorBid = l.bids[0]?.precio ?? 0;
    this.mejorAsk = l.asks[0]?.precio ?? Infinity;
    this.bloque++;
    return { bloque: this.bloque, ts: l.ts, bids: l.bids, asks: l.asks };
  }

  async leerTrades(): Promise<Trade[]> {
    const t = this.tradesPendientes;
    this.tradesPendientes = [];
    return t;
  }

  async colocar(p: PeticionOrden): Promise<Orden> {
    if (p.cancelar.length > 0) this.vivas = this.vivas.filter((o) => !p.cancelar.includes(o.id));

    const precio = this.redondear(p.precio, this.filtros.tick);
    const tamano = this.filtros.paso > 0 ? Math.floor(p.tamano / this.filtros.paso + 1e-9) * this.filtros.paso : p.tamano;
    const base = { lado: p.lado, precio, tamano, txHash: null, gasEstimado: 0, cancela: p.cancelar, capado: false };

    const cruzaria = (p.lado === "compra" && precio >= this.mejorAsk) || (p.lado === "venta" && precio <= this.mejorBid);
    const pequena = tamano <= 0 || tamano < this.filtros.cantidadMin || precio * tamano < this.filtros.notionalMin;
    if (cruzaria || pequena) {
      return { ...base, estado: "revertida", orderId: null }; // post-only rechazada / filtro del exchange
    }

    const id = this.siguienteId++;
    this.vivas.push({ id, lado: p.lado, precio, tamano, elegibleDesde: this.ahora() + this.latenciaMs, cruzado: 0 });
    return { ...base, estado: "simulada", orderId: id };
  }

  async leerFills(): Promise<Fill[]> {
    const f = this.fillsPendientes;
    this.fillsPendientes = [];
    return f;
  }

  ordenesVivas(): number[] {
    return this.vivas.map((o) => o.id);
  }

  /** Aplica el modelo conservador de fills. Público para tests. */
  procesarTrades(trades: TradeBinance[]): void {
    if (this.vivas.length === 0) return;
    for (const t of trades) {
      for (const o of this.vivas) {
        if (t.ts < o.elegibleDesde) continue;
        const cruza =
          (o.lado === "compra" && t.lado === "venta" && t.precio < o.precio) ||
          (o.lado === "venta" && t.lado === "compra" && t.precio > o.precio);
        if (cruza) o.cruzado += t.tamano;
      }
    }
    const restantes: OrdenViva[] = [];
    for (const o of this.vivas) {
      if (o.cruzado >= o.tamano) {
        this.fillsPendientes.push({
          lado: o.lado,
          precio: o.precio,
          tamano: o.tamano,
          txHash: null,
          orderId: o.id,
          simulado: true,
          comisionUsd: (o.precio * o.tamano * this.comisionBps) / 10_000,
        });
      } else {
        restantes.push(o);
      }
    }
    this.vivas = restantes;
  }

  private redondear(x: number, paso: number): number {
    if (!(paso > 0)) return x;
    const decimales = Math.min(12, Math.max(0, Math.ceil(-Math.log10(paso) - 1e-9)));
    return Number((Math.round(x / paso) * paso).toFixed(decimales));
  }
}
