/**
 * Mesa de la cartera espejo: un trader por cada moneda de tu cartera, todos
 * con DINERO FICTICIO y precios reales de Binance, compartiendo una billetera.
 *
 * Para el resto del sistema (Telegram, jornada, IA, panel) se comporta como un
 * único trader (`TraderLike`): suma resultados, reparte pausas y directrices.
 */

import type { Config } from "../config/index.js";
import type { ModeloDecision } from "../jev/modelo.js";
import { Trader, type OyenteBloque, type TraderLike } from "../loop/trader.js";
import { VenueBinancePaper } from "../venue/binancePaper.js";
import { HOST_REST } from "../venue/binanceFuentes.js";
import { resumenCompacto } from "../cerebro/comite.js";
import type { EventoBloque, Totales } from "../types.js";
import { Billetera, QUOTE, esOperable, parDe, parsearSaldos } from "./billetera.js";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface Mercado {
  moneda: string;
  par: string;
  trader: Trader;
  venue: VenueBinancePaper;
  tamanoOrden: number;
}

export interface MonedaOmitida {
  moneda: string;
  motivo: string;
}

const NIVELES = ["NORMAL", "TARDIO", "HEURISTICA", "PAUSA", "DETENIDO"];

export class MesaCartera implements TraderLike {
  private ultimo: EventoBloque | null = null;
  private pausadoMesa = false;
  private motivo = "";

  constructor(
    readonly mercados: readonly Mercado[],
    readonly billetera: Billetera,
    readonly omitidas: readonly MonedaOmitida[],
    private readonly comisionBps: number,
    /** Precios de arranque, para valorar monedas sin trader (polvo). */
    readonly preciosArranque: Record<string, number>,
  ) {
    if (mercados.length === 0) throw new Error("La cartera no tiene ninguna moneda operable.");
  }

  get pares(): string[] {
    return this.mercados.map((m) => m.par);
  }

  // ----------------------------------------------------------- agregados

  get resumen() {
    const rs = this.mercados.map((m) => m.trader.resumen);
    const t = sumarTotales(rs.map((r) => r.totales));
    const capital = this.billetera.valorUsd(this.preciosArranque, this.billetera.inicial) || 1;
    t.pnlPct = Math.round((t.pnlUsd / capital) * 100 * 10_000) / 10_000;
    const peor = rs.reduce((a, r) => (NIVELES.indexOf(r.nivelRespaldo ?? "NORMAL") > NIVELES.indexOf(a) ? (r.nivelRespaldo ?? a) : a), "NORMAL");
    return {
      corriendo: rs.some((r) => r.corriendo),
      pausado: this.pausadoMesa || rs.every((r) => r.pausado),
      motivoParada: this.motivo || rs.find((r) => r.motivoParada)?.motivoParada || "",
      dryRun: true,
      inventario: 0,
      equityUsd: rs.reduce((s, r) => s + r.equityUsd, 0),
      pnlDiarioUsd: rs.reduce((s, r) => s + r.pnlDiarioUsd, 0),
      nivelRespaldo: this.ultimo ? peor : null,
      totales: t,
    };
  }

  get instantanea(): EventoBloque | null {
    return this.ultimo;
  }

  get directrizIA() {
    return this.mercados[0]!.trader.directrizIA;
  }

  historialReciente(n = 1000): EventoBloque[] {
    return this.mercados
      .flatMap((m) => m.trader.historialReciente(n))
      .sort((a, b) => a.ts - b.ts)
      .slice(-n);
  }

  calibracion() {
    return this.mercados[0]!.trader.calibracion();
  }

  /** Precio actual de cada moneda (último conocido o el de arranque). */
  precios(): Record<string, number> {
    const p: Record<string, number> = { ...this.preciosArranque };
    for (const m of this.mercados) {
      const mid = m.trader.instantanea?.estado.mid ?? m.venue.ultimoMid;
      if (mid > 0) p[m.moneda] = mid;
    }
    return p;
  }

  /** Datos compactos para la IA: una entrada corta por moneda (pocos tokens). */
  resumenIA(): unknown {
    const m: Record<string, unknown> = {};
    for (const x of this.mercados) {
      const r = resumenCompacto(x.trader.historialReciente(4000), this.comisionBps);
      if (r) m[x.moneda] = r;
    }
    if (Object.keys(m).length === 0) return null;
    return { fee: this.comisionBps, usdt: Math.round(this.billetera.saldo(QUOTE) * 100) / 100, m };
  }

  // ----------------------------------------------------------- control

  suscribir(oyente: OyenteBloque): () => void {
    const bajas = this.mercados.map((m) =>
      m.trader.suscribir((e) => {
        // Totales de TODA la cartera: la jornada y el registro llevan la cuenta global.
        const agregado: EventoBloque = { ...e, totales: this.resumen.totales };
        this.ultimo = agregado;
        oyente(agregado);
      }),
    );
    return () => bajas.forEach((b) => b());
  }

  fijarDirectrizIA(d: { multiplicador: number; pausar: boolean }): void {
    for (const m of this.mercados) m.trader.fijarDirectrizIA(d);
  }

  async pausar(motivo = "manual"): Promise<void> {
    this.pausadoMesa = true;
    this.motivo = motivo;
    await Promise.all(this.mercados.map((m) => m.trader.pausar(motivo)));
  }

  reanudar(): void {
    this.pausadoMesa = false;
    this.motivo = "";
    for (const m of this.mercados) m.trader.reanudar();
  }

  async parar(motivo = "manual"): Promise<void> {
    await Promise.all(this.mercados.map((m) => m.trader.parar(motivo)));
    void this.billetera.guardar().catch(() => {});
  }

  async arrancar(): Promise<void> {
    await Promise.all(this.mercados.map((m) => m.trader.arrancar()));
  }

  detener(): void {
    for (const m of this.mercados) {
      m.trader.detener();
      m.venue.detener();
    }
  }
}

function sumarTotales(ts: Totales[]): Totales {
  const r: Totales = {
    bloques: 0, decisiones: 0, cotizaciones: 0, fills: 0, revertidas: 0, bloquesTardios: 0,
    costeJevUsd: 0, gasUsd: 0, comisionesUsd: 0, pnlRealizadoUsd: 0, pnlUsd: 0, pnlPct: 0,
  };
  for (const t of ts) for (const k of Object.keys(r) as (keyof Totales)[]) r[k] += t[k] ?? 0;
  for (const k of ["comisionesUsd", "pnlRealizadoUsd", "pnlUsd", "costeJevUsd", "gasUsd"] as const) {
    r[k] = Math.round(r[k] * 10_000) / 10_000;
  }
  return r;
}

/** Precios actuales de todas las monedas contra USDT (datos públicos, sin clave). */
export async function preciosBinance(monedas: string[], http: FetchLike = fetch): Promise<Record<string, number>> {
  const r = await http(`${HOST_REST}/api/v3/ticker/price`);
  if (!r.ok) throw new Error(`Binance ticker/price HTTP ${r.status}`);
  const lista = (await r.json()) as { symbol: string; price: string }[];
  const porPar = new Map(lista.map((x) => [x.symbol, Number(x.price)]));
  const p: Record<string, number> = {};
  for (const m of monedas) {
    const v = porPar.get(parDe(m));
    if (v && v > 0) p[m] = v;
  }
  return p;
}

/**
 * Construye la mesa a partir de CARTERA: una moneda = un mercado contra USDT.
 * Se omiten las monedas sin par en Binance y las que valen menos de CARTERA_MIN_USD.
 */
export async function crearMesaCartera(config: Config, modelo: ModeloDecision): Promise<MesaCartera> {
  const base = parsearSaldos(config.cartera.saldos);
  if (Object.keys(base).length === 0) {
    throw new Error('CARTERA vacía. Ejemplo en el .env: CARTERA=XRP:2.99,BNB:0.0046,USDT:0.03');
  }
  const escala = config.cartera.escala;
  const inicial: Record<string, number> = {};
  for (const [m, q] of Object.entries(base)) inicial[m] = q * escala;

  const comision = config.mercado.comisionMakerBps;
  const monedas = Object.keys(inicial).filter(esOperable);
  const precios = await preciosBinance(monedas);

  // Relleno ficticio: cada moneda (y el USDT) arranca con al menos CARTERA_RELLENO_USD,
  // para que llegue al mínimo de Binance por orden (1-5 USD) y pueda operar.
  const relleno = config.cartera.rellenoUsd;
  if (relleno > 0) {
    for (const m of [...monedas, QUOTE]) {
      const p = m === QUOTE ? 1 : precios[m];
      if (!p) continue;
      const minimo = relleno / p;
      if ((inicial[m] ?? 0) < minimo) inicial[m] = minimo;
    }
  }
  const firma = JSON.stringify({ base, escala, relleno });
  const billetera = Billetera.enDirectorio(inicial, comision, config.servidor.dataDir, firma);
  const omitidas: MonedaOmitida[] = [];
  const mercados: Mercado[] = [];
  const perdidaPorMercado = config.riesgo.perdidaDiariaMaxUsd / Math.max(1, monedas.length);

  for (const moneda of monedas) {
    const precio = precios[moneda];
    if (!precio) {
      omitidas.push({ moneda, motivo: `Binance no tiene el par ${parDe(moneda)}` });
      continue;
    }
    const valor = billetera.saldo(moneda) * precio;
    if (valor < config.cartera.minUsd) {
      omitidas.push({ moneda, motivo: `vale ${valor.toFixed(2)} USD (< ${config.cartera.minUsd} USD mínimo para operar)` });
      continue;
    }
    const venue = new VenueBinancePaper({ par: parDe(moneda), comisionBps: comision, feed: config.mercado.feed });
    try {
      await venue.iniciar();
    } catch (e) {
      omitidas.push({ moneda, motivo: (e as Error).message.slice(0, 120) });
      venue.detener();
      continue;
    }
    // Cada orden: el tamaño objetivo, subido al mínimo de Binance (+10 %) si no llega.
    const usd = Math.max(config.cartera.ordenUsd, venue.minimos.notional * 1.1);
    const tamanoOrden = Math.max(usd / precio, venue.minimos.cantidad);
    const cfg: Config = {
      ...config,
      mercado: { ...config.mercado, par: parDe(moneda) },
      estrategia: {
        ...config.estrategia,
        tamanoOrden,
        // Se puede vender todo lo que tienes y recomprar hasta 3 órdenes de más.
        inventarioMax: Math.max(billetera.saldo(moneda), tamanoOrden * 3),
      },
      riesgo: { ...config.riesgo, perdidaDiariaMaxUsd: perdidaPorMercado },
    };
    const trader = new Trader(cfg, venue, modelo, { billetera, capitalUsd: Math.max(valor, usd) });
    mercados.push({ moneda, par: parDe(moneda), trader, venue, tamanoOrden });
    if (valor < venue.minimos.notional) {
      console.warn(
        `Cartera: ${moneda} vale ${valor.toFixed(2)} USD, menos que el mínimo de Binance (${venue.minimos.notional} USD): ` +
          `no podrá vender hasta tener más (solo comprar si hay USDT).`,
      );
    }
  }
  for (const o of omitidas) console.warn(`Cartera: ${o.moneda} no se opera: ${o.motivo}.`);
  return new MesaCartera(mercados, billetera, omitidas, comision, precios);
}
