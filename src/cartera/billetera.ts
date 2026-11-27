/**
 * Billetera FICTICIA que replica tu cartera real de Binance.
 *
 * Reglas de spot, como en la realidad:
 *   - No se puede vender más de lo que tienes de una moneda.
 *   - Solo se compra con USDT disponible (compartido entre todas las monedas).
 *   - El USDT comprometido en una orden de compra viva queda reservado.
 *   - La comisión se cobra en USDT en cada operación.
 *
 * Nunca toca tu cuenta real: no tiene claves ni hace peticiones. Su estado se
 * guarda en data/cartera.json para que la cartera evolucione día a día.
 */

import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Fill } from "../types.js";

export const QUOTE = "USDT";

/** Monedas que no se operan (fiat o la propia moneda de cotización). */
const NO_OPERABLES = new Set(["USD", "EUR", "COP", QUOTE]);

/** "XRP:2.99, BNB:0.0046" → { XRP: 2.99, BNB: 0.0046 } (ignora entradas inválidas). */
export function parsearSaldos(texto: string): Record<string, number> {
  const r: Record<string, number> = {};
  for (const parte of texto.split(/[,;\n]/)) {
    const m = /^\s*([A-Za-z0-9]{1,15})\s*[:=]\s*([0-9]*\.?[0-9]+(?:e-?\d+)?)\s*$/i.exec(parte);
    if (!m) continue;
    const n = Number(m[2]);
    if (Number.isFinite(n) && n >= 0) r[m[1]!.toUpperCase()] = (r[m[1]!.toUpperCase()] ?? 0) + n;
  }
  return r;
}

export const esOperable = (moneda: string) => !NO_OPERABLES.has(moneda);
export const parDe = (moneda: string) => `${moneda}${QUOTE}`;
export const monedaDe = (par: string) => (par.endsWith(QUOTE) ? par.slice(0, -QUOTE.length) : par);

interface EstadoGuardado {
  firma?: string;
  inicial: Record<string, number>;
  saldos: Record<string, number>;
  comisionesUsd: number;
}

export class Billetera {
  private saldos: Record<string, number>;
  private readonly reservas = new Map<string, number>();
  comisionesUsd = 0;
  /** Órdenes que la billetera tuvo que recortar o rechazar por falta de saldo. */
  sinSaldo = 0;

  readonly inicial: Record<string, number>;
  /** Huella de la configuración (CARTERA, escala, relleno) con la que se creó. */
  private readonly firma: string;

  constructor(
    inicial: Record<string, number>,
    private readonly comisionBps: number,
    private readonly ruta: string | null = null,
    firma?: string,
  ) {
    this.firma = firma ?? JSON.stringify(inicial);
    this.inicial = { ...inicial };
    this.saldos = { ...inicial };
    const g = ruta ? this.leer(ruta) : null;
    // Solo se retoma lo guardado si la configuración es la misma (si cambias CARTERA, empieza de cero).
    // Se compara la firma y no las cantidades: el relleno en USD depende del precio del día.
    const firmaGuardada = g?.firma ?? JSON.stringify(g?.inicial);
    if (g && firmaGuardada === this.firma) {
      this.inicial = { ...g.inicial };
      this.saldos = { ...g.saldos };
      this.comisionesUsd = g.comisionesUsd ?? 0;
    }
  }

  /** ¿Se retomó una cartera guardada (en vez de empezar de cero)? */
  get retomada(): boolean {
    return JSON.stringify(this.saldos) !== JSON.stringify(this.inicial) || this.comisionesUsd > 0;
  }

  static enDirectorio(inicial: Record<string, number>, comisionBps: number, dataDir: string, firma?: string): Billetera {
    return new Billetera(inicial, comisionBps, join(dataDir, "cartera.json"), firma);
  }

  private leer(ruta: string): EstadoGuardado | null {
    try {
      return JSON.parse(readFileSync(ruta, "utf8")) as EstadoGuardado;
    } catch {
      return null;
    }
  }

  async guardar(): Promise<void> {
    if (!this.ruta) return;
    await mkdir(join(this.ruta, ".."), { recursive: true });
    const e: EstadoGuardado = { firma: this.firma, inicial: this.inicial, saldos: this.saldos, comisionesUsd: this.comisionesUsd };
    await writeFile(this.ruta, JSON.stringify(e, null, 1));
  }

  saldo(moneda: string): number {
    return this.saldos[moneda] ?? 0;
  }

  /** USDT libre: saldo menos lo reservado por órdenes de compra vivas de OTROS mercados. */
  usdtLibre(excepto?: string): number {
    let reservado = 0;
    for (const [par, v] of this.reservas) if (par !== excepto) reservado += v;
    return Math.max(0, this.saldo(QUOTE) - reservado);
  }

  /**
   * Ajusta una orden a lo que la billetera permite y reserva el USDT si es compra.
   * Devuelve el tamaño permitido (0 = no se puede). Cada mercado tiene como mucho
   * UNA orden viva (el trader cancela la anterior), así que la reserva se reemplaza.
   */
  ajustar(par: string, lado: "compra" | "venta", precio: number, tamano: number): number {
    this.reservas.delete(par);
    if (!(precio > 0) || !(tamano > 0)) return 0;
    let permitido: number;
    if (lado === "venta") {
      permitido = Math.min(tamano, this.saldo(monedaDe(par)));
    } else {
      const coste = precio * (1 + this.comisionBps / 10_000);
      permitido = Math.min(tamano, this.usdtLibre(par) / coste);
      if (permitido > 0) this.reservas.set(par, permitido * coste);
    }
    if (permitido < tamano) this.sinSaldo++;
    return Math.max(0, permitido);
  }

  /** La orden viva de ese mercado ya no existe (cancelada o rellenada). */
  liberar(par: string): void {
    this.reservas.delete(par);
  }

  aplicarFill(par: string, f: Fill): void {
    const moneda = monedaDe(par);
    const valor = f.precio * f.tamano;
    const comision = f.comisionUsd ?? (valor * this.comisionBps) / 10_000;
    this.comisionesUsd += comision;
    if (f.lado === "compra") {
      this.saldos[QUOTE] = this.saldo(QUOTE) - valor - comision;
      this.saldos[moneda] = this.saldo(moneda) + f.tamano;
    } else {
      this.saldos[moneda] = Math.max(0, this.saldo(moneda) - f.tamano);
      this.saldos[QUOTE] = this.saldo(QUOTE) + valor - comision;
    }
    this.reservas.delete(par);
  }

  /** Valor en USD con los precios dados (USDT y USD valen 1; sin precio = 0). */
  valorUsd(precios: Record<string, number>, saldos = this.saldos): number {
    let total = 0;
    for (const [m, q] of Object.entries(saldos)) {
      const p = m === QUOTE || m === "USD" ? 1 : (precios[m] ?? 0);
      total += q * p;
    }
    return total;
  }

  get actuales(): Record<string, number> {
    return { ...this.saldos };
  }
}
