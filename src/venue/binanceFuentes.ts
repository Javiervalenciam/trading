/**
 * Fuentes de datos de mercado de Binance — SOLO datos públicos, sin API key.
 *
 *   FuenteWS    WebSocket público (`data-stream.binance.vision`): el camino más
 *               inmediato y el que menos CPU gasta (empuja datos, no hay polling).
 *   FuenteRest  Consulta periódica a `data-api.binance.vision`: respaldo para
 *               entornos sin `WebSocket` global (Node < 22).
 *
 * Las dos exponen lo mismo: último libro en memoria y la cola de trades. Nunca
 * envían credenciales ni abren sesiones de cuenta. Los hosts están fijos en el
 * código (no salen de `.env`).
 */

import type { NivelLibro } from "../types.js";

export const HOST_REST = "https://data-api.binance.vision";
export const HOST_WS = "wss://data-stream.binance.vision";

export interface HostsBinance {
  rest: string;
  ws: string;
}
/** Datos de mercado reales (públicos). */
export const HOSTS_MAINNET: HostsBinance = { rest: HOST_REST, ws: HOST_WS };
/** Spot Testnet de Binance: dinero ficticio, libro de órdenes propio. */
export const HOSTS_TESTNET: HostsBinance = {
  rest: "https://testnet.binance.vision",
  ws: "wss://stream.testnet.binance.vision",
};

export interface TradeBinance {
  id: number;
  ts: number;
  precio: number;
  tamano: number;
  /** Lado del agresor (taker). */
  lado: "compra" | "venta";
}

export interface SnapshotLibro {
  bids: NivelLibro[];
  asks: NivelLibro[];
  /** Cuándo LLEGÓ el dato (ms locales), para detectar feeds obsoletos. */
  ts: number;
}

export interface FuenteMercado {
  readonly tipo: "ws" | "rest";
  iniciar(): Promise<void>;
  detener(): void;
  libro(): SnapshotLibro | null;
  /** Devuelve y vacía los trades llegados desde la última llamada. */
  drenarTrades(): TradeBinance[];
}

const MAX_TRADES_EN_COLA = 5_000;
const SIMBOLO = /^[A-Z0-9]{5,15}$/;

export function normalizarSimbolo(par: string): string {
  const s = par.replace(/[-_/]/g, "").toUpperCase();
  if (!SIMBOLO.test(s)) throw new Error(`Símbolo de Binance no válido: "${par}"`);
  return s;
}

const num = (x: unknown) => Number(x);
const niveles = (a: unknown): NivelLibro[] =>
  Array.isArray(a) ? a.map((n) => ({ precio: num(n[0]), tamano: num(n[1]) })) : [];

/** Base común: cola acotada de trades. */
abstract class FuenteBase {
  protected ultimoLibro: SnapshotLibro | null = null;
  protected trades: TradeBinance[] = [];

  libro(): SnapshotLibro | null {
    return this.ultimoLibro;
  }

  drenarTrades(): TradeBinance[] {
    const t = this.trades;
    this.trades = [];
    return t;
  }

  protected encolar(t: TradeBinance): void {
    this.trades.push(t);
    if (this.trades.length > MAX_TRADES_EN_COLA) this.trades.shift();
  }
}

// ---------------------------------------------------------------- WebSocket

type WSLike = {
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  close(): void;
};
type WSCtor = new (url: string) => WSLike;

export class FuenteWS extends FuenteBase implements FuenteMercado {
  readonly tipo = "ws" as const;
  private ws: WSLike | null = null;
  private activo = false;
  private espera = 1_000;
  private reintento: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly simbolo: string,
    private readonly ctor: WSCtor = (globalThis as { WebSocket?: WSCtor }).WebSocket as WSCtor,
    private readonly ahora: () => number = Date.now,
    private readonly hosts: HostsBinance = HOSTS_MAINNET,
  ) {
    super();
    if (!ctor) throw new Error("Este Node no tiene WebSocket global (hace falta Node 22+).");
  }

  async iniciar(): Promise<void> {
    this.activo = true;
    const primerLibro = new Promise<void>((resolver, rechazar) => {
      const limite = setTimeout(() => rechazar(new Error("Binance WS: sin datos en 15 s")), 15_000);
      const hasta = setInterval(() => {
        if (this.ultimoLibro) {
          clearTimeout(limite);
          clearInterval(hasta);
          resolver();
        }
      }, 50);
      limite.unref?.();
      hasta.unref?.();
    });
    this.conectar();
    await primerLibro;
  }

  detener(): void {
    this.activo = false;
    if (this.reintento) clearTimeout(this.reintento);
    this.ws?.close();
  }

  private conectar(): void {
    const s = this.simbolo.toLowerCase();
    const url = `${this.hosts.ws}/stream?streams=${s}@depth10@100ms/${s}@aggTrade`;
    const ws = new this.ctor(url);
    this.ws = ws;
    ws.onopen = () => {
      this.espera = 1_000;
    };
    ws.onmessage = (ev) => this.alMensaje(ev.data);
    ws.onerror = () => {
      /* el cierre dispara la reconexión */
    };
    ws.onclose = () => {
      if (!this.activo) return;
      this.reintento = setTimeout(() => this.conectar(), this.espera);
      this.espera = Math.min(this.espera * 2, 30_000);
    };
  }

  /** Público para tests. */
  alMensaje(crudo: unknown): void {
    let d: any;
    try {
      const m = JSON.parse(String(crudo));
      d = m.data ?? m;
    } catch {
      return;
    }
    if (d?.e === "aggTrade") {
      this.encolar({
        id: Number(d.a),
        ts: Number(d.T),
        precio: num(d.p),
        tamano: num(d.q),
        lado: d.m ? "venta" : "compra", // m = el comprador es el maker ⇒ agresor vendedor
      });
    } else if (Array.isArray(d?.bids) && Array.isArray(d?.asks)) {
      this.ultimoLibro = { bids: niveles(d.bids), asks: niveles(d.asks), ts: this.ahora() };
    }
  }
}

// --------------------------------------------------------------------- REST

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class FuenteRest extends FuenteBase implements FuenteMercado {
  readonly tipo = "rest" as const;
  private activo = false;
  private lastId = 0;
  private pausadoHasta = 0;
  private temporizador: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly simbolo: string,
    private readonly intervaloMs = 1_000,
    private readonly http: FetchLike = (u, i) => fetch(u, i),
    private readonly ahora: () => number = Date.now,
    private readonly hosts: HostsBinance = HOSTS_MAINNET,
  ) {
    super();
  }

  async iniciar(): Promise<void> {
    this.activo = true;
    await this.ciclo(); // falla pronto si no hay datos
    this.programar();
  }

  detener(): void {
    this.activo = false;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (!this.activo) return;
    this.temporizador = setTimeout(async () => {
      try {
        await this.ciclo();
      } catch (e) {
        console.error("Binance REST:", (e as Error).message);
      }
      this.programar();
    }, this.intervaloMs);
  }

  private async get(ruta: string): Promise<unknown> {
    const r = await this.http(`${this.hosts.rest}${ruta}`, { headers: { "user-agent": "jev-trader-paper/1.0" } });
    if (r.status === 429 || r.status === 418) {
      // Respeta el límite de Binance: si insistes, te banean la IP.
      const seg = Number(r.headers.get("retry-after")) || 60;
      this.pausadoHasta = this.ahora() + seg * 1_000;
      throw new Error(`Binance limita las peticiones (${r.status}); pausa ${seg}s`);
    }
    if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
    return r.json();
  }

  /** Público para tests. */
  async ciclo(): Promise<void> {
    if (this.ahora() < this.pausadoHasta) return;
    const [libro, trades] = await Promise.all([
      this.get(`/api/v3/depth?symbol=${this.simbolo}&limit=10`) as Promise<any>,
      this.lastId === 0
        ? (this.get(`/api/v3/aggTrades?symbol=${this.simbolo}&limit=1`) as Promise<any[]>)
        : (this.get(`/api/v3/aggTrades?symbol=${this.simbolo}&fromId=${this.lastId + 1}&limit=1000`) as Promise<any[]>),
    ]);
    this.ultimoLibro = { bids: niveles(libro.bids), asks: niveles(libro.asks), ts: this.ahora() };
    const primera = this.lastId === 0;
    for (const t of trades) {
      this.lastId = Math.max(this.lastId, Number(t.a));
      if (primera) continue; // el primer ciclo solo fija el punto de partida
      this.encolar({ id: Number(t.a), ts: Number(t.T), precio: num(t.p), tamano: num(t.q), lado: t.m ? "venta" : "compra" });
    }
  }
}

/** Elige WebSocket si existe; si no, REST. */
export function crearFuente(
  simbolo: string,
  preferida: "auto" | "ws" | "rest" = "auto",
  hosts: HostsBinance = HOSTS_MAINNET,
): FuenteMercado {
  const hayWS = typeof (globalThis as { WebSocket?: unknown }).WebSocket === "function";
  if (preferida === "rest" || (preferida === "auto" && !hayWS)) {
    return new FuenteRest(simbolo, 1_000, undefined, undefined, hosts);
  }
  return new FuenteWS(simbolo, undefined, undefined, hosts);
}
