/**
 * Venue "binance-testnet": órdenes REALES en el Spot Testnet de Binance.
 *
 * El Spot Testnet (https://testnet.binance.vision) es un exchange aparte, con
 * saldos ficticios y su propio libro de órdenes. Sirve para validar la
 * EJECUCIÓN de verdad: firma de peticiones, ciclo de vida de las órdenes
 * (colocar, cancelar, fills parciales, rechazos), límites de peticiones y
 * desfase de reloj. NO sirve para medir rentabilidad: su libro no es el
 * mercado real (para eso, usa `binance-paper`).
 *
 * Seguridad:
 *   - El host está FIJO en el código (`testnet.binance.vision`). Una clave de la
 *     red real jamás se envía a ningún sitio: el testnet la rechazaría.
 *   - Las claves van solo en la cabecera `X-MBX-APIKEY`; el secreto no sale del
 *     proceso (solo viaja la firma HMAC-SHA256).
 *   - Órdenes `LIMIT_MAKER` (post-only): nunca cruzan el libro.
 *   - Sin apalancamiento, sin retiradas, sin margen: solo spot.
 *   - 429/418: se respeta `Retry-After` (insistir provoca bloqueo de IP).
 */

import { createHmac } from "node:crypto";
import type { Fill, Libro, Orden, Trade } from "../types.js";
import type { PeticionOrden, Venue } from "./venue.js";
import {
  HOSTS_TESTNET,
  crearFuente,
  normalizarSimbolo,
  type FuenteMercado,
} from "./binanceFuentes.js";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function firmar(consulta: string, secreto: string): string {
  return createHmac("sha256", secreto).update(consulta).digest("hex");
}

/** Error devuelto por Binance: { code, msg }. */
export class ErrorBinance extends Error {
  constructor(
    readonly codigo: number,
    mensaje: string,
    readonly http: number,
  ) {
    super(`Binance ${codigo}: ${mensaje}`);
  }
}

export interface OpcionesBinanceTestnet {
  par: string;
  apiKey: string;
  apiSecret: string;
  /** Solo se usa si la comisión llega en una moneda que no es la base ni la cotizada. */
  comisionBps: number;
  feed?: "auto" | "ws" | "rest";
  fuente?: FuenteMercado;
  fetchImpl?: FetchLike;
  ahora?: () => number;
  recvWindowMs?: number;
  /** Cada cuánto se consultan los fills (ms). */
  intervaloFillsMs?: number;
  /** Cada cuánto se reconcilian las órdenes abiertas con el exchange (ms). */
  intervaloReconciliarMs?: number;
}

interface OrdenViva {
  id: number;
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  rellenado: number;
}

interface Filtros {
  tick: number;
  paso: number;
  cantidadMin: number;
  notionalMin: number;
  base: string;
  cotizada: string;
}

const FORMATO_CLAVE = /^[A-Za-z0-9]{16,128}$/;

function decimalesDe(paso: number): number {
  if (!(paso > 0)) return 8;
  return Math.min(12, Math.max(0, Math.ceil(-Math.log10(paso) - 1e-9)));
}

export class VenueBinanceTestnet implements Venue {
  readonly nombre = "binance-testnet";
  readonly par: string;
  /** "Sin dinero real". (Las órdenes SÍ se envían al testnet.) */
  readonly dryRun = true;
  tamTick = 0.01;

  private readonly simbolo: string;
  private readonly fuente: FuenteMercado;
  private readonly http: FetchLike;
  private readonly ahora: () => number;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly recvWindow: number;
  private readonly intervaloFills: number;
  private readonly intervaloReconciliar: number;
  private readonly comisionBps: number;

  private filtros: Filtros = { tick: 0.01, paso: 0, cantidadMin: 0, notionalMin: 0, base: "", cotizada: "" };
  private offsetReloj = 0;
  private pausadoHasta = 0;
  private bloque = 0;
  private mejorBid = 0;
  private mejorAsk = Infinity;
  private vivas = new Map<number, OrdenViva>();
  private tradesPendientes: Trade[] = [];
  private fillsPendientes: Fill[] = [];
  private ultimoTradeId = 0;
  private ultimaConsultaFills = 0;
  private ultimaReconciliacion = 0;

  constructor(o: OpcionesBinanceTestnet) {
    if (!FORMATO_CLAVE.test(o.apiKey) || !FORMATO_CLAVE.test(o.apiSecret)) {
      throw new Error(
        "Faltan o no son válidas BINANCE_TESTNET_API_KEY / BINANCE_TESTNET_API_SECRET " +
          "(se generan en testnet.binance.vision con HMAC-SHA256).",
      );
    }
    if (!(o.comisionBps >= 0 && o.comisionBps <= 100)) throw new Error("FEE_MAKER_BPS fuera de rango (0-100)");
    this.simbolo = normalizarSimbolo(o.par);
    this.par = this.simbolo;
    this.apiKey = o.apiKey;
    this.apiSecret = o.apiSecret;
    this.comisionBps = o.comisionBps;
    this.http = o.fetchImpl ?? ((u, i) => fetch(u, i));
    this.ahora = o.ahora ?? Date.now;
    this.recvWindow = o.recvWindowMs ?? 5_000;
    this.intervaloFills = o.intervaloFillsMs ?? 2_000;
    this.intervaloReconciliar = o.intervaloReconciliarMs ?? 10_000;
    this.fuente = o.fuente ?? crearFuente(this.simbolo, o.feed ?? "auto", HOSTS_TESTNET);
  }

  // ------------------------------------------------------------------ HTTP

  private controlarLimite(r: Response): void {
    if (r.status === 429 || r.status === 418) {
      const seg = Number(r.headers.get("retry-after")) || 60;
      this.pausadoHasta = this.ahora() + seg * 1_000;
      throw new ErrorBinance(r.status, `límite de peticiones; pausa ${seg}s`, r.status);
    }
  }

  private async publico(ruta: string): Promise<any> {
    if (this.ahora() < this.pausadoHasta) throw new Error("Binance testnet en pausa por límite de peticiones");
    const r = await this.http(`${HOSTS_TESTNET.rest}${ruta}`);
    this.controlarLimite(r);
    const cuerpo = (await r.json()) as any;
    if (!r.ok) throw new ErrorBinance(Number(cuerpo?.code ?? r.status), String(cuerpo?.msg ?? "error"), r.status);
    return cuerpo;
  }

  /** Petición firmada (HMAC-SHA256 del query string, con el reloj del servidor). */
  private async firmado(
    metodo: "GET" | "POST" | "DELETE",
    ruta: string,
    params: Record<string, string | number> = {},
  ): Promise<any> {
    if (this.ahora() < this.pausadoHasta) throw new Error("Binance testnet en pausa por límite de peticiones");
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) q.set(k, String(v));
    q.set("recvWindow", String(this.recvWindow));
    q.set("timestamp", String(this.ahora() + this.offsetReloj));
    const consulta = q.toString();
    const firma = firmar(consulta, this.apiSecret);
    const r = await this.http(`${HOSTS_TESTNET.rest}${ruta}?${consulta}&signature=${firma}`, {
      method: metodo,
      headers: { "X-MBX-APIKEY": this.apiKey },
    });
    this.controlarLimite(r);
    const cuerpo = (await r.json()) as any;
    if (!r.ok) throw new ErrorBinance(Number(cuerpo?.code ?? r.status), String(cuerpo?.msg ?? "error"), r.status);
    return cuerpo;
  }

  // ------------------------------------------------------------ ciclo de vida

  async iniciar(): Promise<void> {
    // 1) Reloj: las peticiones firmadas caducan si el desfase supera recvWindow.
    const t0 = this.ahora();
    const hora = await this.publico("/api/v3/time");
    this.offsetReloj = Number(hora.serverTime) - Math.round((t0 + this.ahora()) / 2);

    // 2) Metadatos del par.
    const info = await this.publico(`/api/v3/exchangeInfo?symbol=${this.simbolo}`);
    const s = info.symbols?.[0];
    if (!s || s.status !== "TRADING") throw new Error(`El par ${this.simbolo} no está disponible en el testnet.`);
    const f = (tipo: string) => s.filters?.find((x: any) => x.filterType === tipo) ?? {};
    this.filtros = {
      tick: Number(f("PRICE_FILTER").tickSize) || 0.01,
      paso: Number(f("LOT_SIZE").stepSize) || 0,
      cantidadMin: Number(f("LOT_SIZE").minQty) || 0,
      notionalMin: Number(f("NOTIONAL").minNotional ?? f("MIN_NOTIONAL").minNotional) || 0,
      base: String(s.baseAsset),
      cotizada: String(s.quoteAsset),
    };
    this.tamTick = this.filtros.tick;

    // 3) Cuenta: comprueba que las claves valen y que se puede operar.
    const cuenta = await this.firmado("GET", "/api/v3/account");
    if (cuenta.canTrade === false) throw new Error("La cuenta del testnet no puede operar (canTrade=false).");
    const saldo = (a: string) => Number(cuenta.balances?.find((b: any) => b.asset === a)?.free ?? 0);

    // 4) Limpia órdenes que hubieran quedado de una ejecución anterior.
    await this.cancelarTodo();

    // 5) Punto de partida de los fills: ignora el histórico.
    const previos = await this.firmado("GET", "/api/v3/myTrades", { symbol: this.simbolo, limit: 1 });
    this.ultimoTradeId = Number(previos[0]?.id ?? 0);

    await this.fuente.iniciar();
    console.log(
      `Binance TESTNET: ${this.simbolo} · feed ${this.fuente.tipo} · tick ${this.tamTick} · ` +
        `saldo ficticio ${saldo(this.filtros.base)} ${this.filtros.base} / ${saldo(this.filtros.cotizada)} ${this.filtros.cotizada} · ` +
        `reloj ${this.offsetReloj >= 0 ? "+" : ""}${this.offsetReloj} ms`,
    );
  }

  detener(): void {
    this.fuente.detener();
  }

  async cancelarTodo(): Promise<void> {
    try {
      await this.firmado("DELETE", "/api/v3/openOrders", { symbol: this.simbolo });
    } catch (e) {
      // -2011: no había órdenes abiertas. Cualquier otro error se muestra.
      if (!(e instanceof ErrorBinance && e.codigo === -2011)) console.error("cancelarTodo (testnet):", e);
    }
    this.vivas.clear();
  }

  // ---------------------------------------------------------------- mercado

  async leerLibro(): Promise<Libro> {
    const l = this.fuente.libro();
    if (!l || this.ahora() - l.ts > 5_000) throw new Error("Feed del testnet obsoleto o sin datos");
    for (const t of this.fuente.drenarTrades()) {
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

  // ----------------------------------------------------------------- órdenes

  private formatear(x: number, paso: number): string {
    return x.toFixed(decimalesDe(paso));
  }

  async colocar(p: PeticionOrden): Promise<Orden> {
    // Cancela primero las órdenes pedidas (si ya no existen, no pasa nada).
    await Promise.all(
      p.cancelar.map(async (id) => {
        try {
          await this.firmado("DELETE", "/api/v3/order", { symbol: this.simbolo, orderId: id });
        } catch (e) {
          if (!(e instanceof ErrorBinance && e.codigo === -2011)) console.error("cancelar orden (testnet):", e);
        }
        this.vivas.delete(id);
      }),
    );

    const f = this.filtros;
    const precio = Number((Math.round(p.precio / f.tick) * f.tick).toFixed(decimalesDe(f.tick)));
    const tamano = f.paso > 0 ? Math.floor(p.tamano / f.paso + 1e-9) * f.paso : p.tamano;
    const base = { lado: p.lado, precio, tamano, txHash: null, gasEstimado: 0, cancela: p.cancelar, capado: false };

    const cruzaria = (p.lado === "compra" && precio >= this.mejorAsk) || (p.lado === "venta" && precio <= this.mejorBid);
    const pequena = tamano <= 0 || tamano < f.cantidadMin || precio * tamano < f.notionalMin;
    if (cruzaria || pequena) return { ...base, estado: "revertida", orderId: null };

    try {
      const r = await this.firmado("POST", "/api/v3/order", {
        symbol: this.simbolo,
        side: p.lado === "compra" ? "BUY" : "SELL",
        type: "LIMIT_MAKER", // post-only: el exchange rechaza lo que cruzaría
        quantity: this.formatear(tamano, f.paso),
        price: this.formatear(precio, f.tick),
        newOrderRespType: "ACK",
      });
      const id = Number(r.orderId);
      this.vivas.set(id, { id, lado: p.lado, precio, tamano, rellenado: 0 });
      return { ...base, estado: "colocada", orderId: id };
    } catch (e) {
      if (e instanceof ErrorBinance) {
        // Rechazo del exchange (cruzaría, saldo insuficiente, filtro...): no es un fallo del sistema.
        console.warn(`Orden rechazada por el testnet: ${e.message}`);
        return { ...base, estado: "revertida", orderId: null };
      }
      console.error("Fallo de red al colocar orden (testnet):", e);
      return { ...base, estado: "perdida", orderId: null };
    }
  }

  async leerFills(): Promise<Fill[]> {
    const t = this.ahora();
    if (t - this.ultimaConsultaFills >= this.intervaloFills) {
      this.ultimaConsultaFills = t;
      try {
        await this.consultarFills();
        if (t - this.ultimaReconciliacion >= this.intervaloReconciliar) {
          this.ultimaReconciliacion = t;
          await this.reconciliar();
        }
      } catch (e) {
        console.error("Consulta de fills (testnet):", e);
      }
    }
    const f = this.fillsPendientes;
    this.fillsPendientes = [];
    return f;
  }

  ordenesVivas(): number[] {
    return [...this.vivas.keys()];
  }

  /** Convierte los trades de la cuenta en fills (con comisión en USD). Público para tests. */
  async consultarFills(): Promise<void> {
    const trades = (await this.firmado("GET", "/api/v3/myTrades", {
      symbol: this.simbolo,
      fromId: this.ultimoTradeId + 1,
      limit: 100,
    })) as any[];
    for (const tr of trades) {
      this.ultimoTradeId = Math.max(this.ultimoTradeId, Number(tr.id));
      const precio = Number(tr.price);
      const tamano = Number(tr.qty);
      const comision = Number(tr.commission);
      let comisionUsd: number;
      if (tr.commissionAsset === this.filtros.cotizada) comisionUsd = comision; // se cobra en USDT
      else if (tr.commissionAsset === this.filtros.base) comisionUsd = comision * precio; // en la moneda base
      else comisionUsd = (precio * tamano * this.comisionBps) / 10_000; // p. ej. BNB: se estima
      this.fillsPendientes.push({
        lado: tr.isBuyer ? "compra" : "venta",
        precio,
        tamano,
        txHash: null,
        orderId: Number(tr.orderId),
        simulado: false,
        comisionUsd,
      });
      const viva = this.vivas.get(Number(tr.orderId));
      if (viva) {
        viva.rellenado += tamano;
        if (viva.rellenado >= viva.tamano * (1 - 1e-9)) this.vivas.delete(viva.id);
      }
    }
  }

  /** Sincroniza las órdenes vivas con las abiertas del exchange (por si caducan o se cancelan fuera). */
  private async reconciliar(): Promise<void> {
    const abiertas = (await this.firmado("GET", "/api/v3/openOrders", { symbol: this.simbolo })) as any[];
    const ids = new Set(abiertas.map((o) => Number(o.orderId)));
    for (const id of [...this.vivas.keys()]) if (!ids.has(id)) this.vivas.delete(id);
  }
}
