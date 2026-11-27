/**
 * Registro de operaciones (fills).
 *
 * Cada fill se añade a `data/operaciones.jsonl` (una línea JSON) para poder
 * analizar después la rentabilidad real del bot con datos reales de mercado.
 * También mantiene en memoria las últimas operaciones para `/operaciones`.
 * No guarda ningún secreto: solo precios, tamaños y resultados.
 */

import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { EventoBloque } from "../types.js";

export interface Operacion {
  /** Mercado (p. ej. XRPUSDT). */
  par?: string;
  ts: number;
  bloque: number;
  lado: "compra" | "venta";
  precio: number;
  tamano: number;
  comisionUsd: number;
  /** Posición tras el bloque (con signo: + largo, − corto). */
  posicion: number;
  /** PnL neto acumulado (ya descontadas las comisiones). */
  pnlUsd: number;
}

export class RegistroOperaciones {
  private readonly ruta: string;
  private readonly recientes: Operacion[] = [];
  private listo: Promise<unknown> | null = null;

  constructor(
    private readonly dir: string,
    archivo = "operaciones.jsonl",
  ) {
    this.ruta = join(dir, archivo);
  }

  /** Extrae las operaciones de un evento de bloque y las registra. */
  async registrar(e: EventoBloque): Promise<Operacion[]> {
    const fills = e.fills ?? (e.fill ? [e.fill] : []);
    if (fills.length === 0) return [];
    const signo = e.posicion.lado === "largo" ? 1 : e.posicion.lado === "corto" ? -1 : 0;
    const ops: Operacion[] = fills.map((f) => ({
      ...(e.par ? { par: e.par } : {}),
      ts: e.ts,
      bloque: e.bloque,
      lado: f.lado,
      precio: f.precio,
      tamano: f.tamano,
      comisionUsd: f.comisionUsd ?? 0,
      posicion: signo * e.posicion.tamano,
      pnlUsd: e.totales.pnlUsd,
    }));
    this.recientes.push(...ops);
    if (this.recientes.length > 200) this.recientes.splice(0, this.recientes.length - 200);
    try {
      this.listo ??= mkdir(this.dir, { recursive: true });
      await this.listo;
      await appendFile(this.ruta, ops.map((o) => JSON.stringify(o)).join("\n") + "\n");
    } catch (err) {
      console.error("No se pudo escribir el registro de operaciones:", err);
    }
    return ops;
  }

  ultimas(n = 10): Operacion[] {
    return this.recientes.slice(-n);
  }
}

/** Formatea un número con decimales útiles tanto para BTC como para PEPE. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  const decimales = Math.min(10, Math.max(2, 4 - Math.floor(Math.log10(Math.abs(n)))));
  return n.toFixed(decimales);
}

export function lineaOperacion(o: Operacion): string {
  const hora = new Date(o.ts).toISOString().slice(11, 19);
  return (
    `${hora} ${o.lado === "compra" ? "COMPRA" : "VENTA "} ${fmt(o.tamano)} @ ${fmt(o.precio)} ` +
    `· com ${o.comisionUsd.toFixed(4)} · pos ${fmt(o.posicion)} · PnL ${o.pnlUsd >= 0 ? "+" : ""}${o.pnlUsd.toFixed(2)}`
  );
}
