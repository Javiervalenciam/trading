/**
 * Selector de cerebros: qué proveedores de IA están ENCENDIDOS.
 *
 * El usuario los enciende o apaga desde Telegram (/cerebros). La elección se
 * guarda en data/cerebros.json (solo nombres, nunca claves) y se respeta al
 * reiniciar. Un cerebro apagado no recibe ninguna llamada: cero tokens.
 *
 * Por defecto solo se enciende el PRIMERO configurado, para gastar lo mínimo;
 * con `CEREBROS_ACTIVOS` en el .env se puede elegir otro arranque.
 */

import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProveedorIA } from "./proveedores.js";

export interface EstadoCerebro {
  n: number;
  nombre: string;
  encendido: boolean;
  llamadas: number;
  tokens: number;
}

export class SelectorCerebros {
  private readonly apagados = new Set<string>();
  private readonly ruta: string;

  constructor(
    readonly proveedores: readonly ProveedorIA[],
    dataDir: string,
    /** Texto de CEREBROS_ACTIVOS: "todos", "ninguno", o números/nombres separados por comas. */
    inicial = "",
  ) {
    this.ruta = join(dataDir, "cerebros.json");
    const guardado = this.leer();
    if (guardado) {
      for (const n of guardado) if (proveedores.some((p) => p.nombre === n)) this.apagados.add(n);
    } else {
      this.aplicarInicial(inicial);
    }
  }

  private aplicarInicial(inicial: string): void {
    const t = inicial.trim().toLowerCase();
    if (t === "todos") return;
    const elegidos = new Set<number>();
    if (t && t !== "ninguno") {
      for (const parte of t.split(",").map((x) => x.trim()).filter(Boolean)) {
        const i = Number(parte);
        if (Number.isInteger(i) && i >= 1 && i <= this.proveedores.length) elegidos.add(i - 1);
        else this.proveedores.forEach((p, j) => p.nombre.toLowerCase().includes(parte) && elegidos.add(j));
      }
    } else if (t !== "ninguno" && this.proveedores.length > 0) {
      elegidos.add(0); // por defecto, solo el primero
    }
    this.proveedores.forEach((p, j) => !elegidos.has(j) && this.apagados.add(p.nombre));
  }

  private leer(): string[] | null {
    try {
      const d = JSON.parse(readFileSync(this.ruta, "utf8")) as { apagados?: unknown };
      return Array.isArray(d.apagados) ? d.apagados.map(String) : null;
    } catch {
      return null;
    }
  }

  private async guardar(): Promise<void> {
    try {
      await mkdir(join(this.ruta, ".."), { recursive: true });
      await writeFile(this.ruta, JSON.stringify({ apagados: [...this.apagados] }, null, 1));
    } catch (e) {
      console.error("No se pudo guardar la selección de cerebros:", e);
    }
  }

  activos(): ProveedorIA[] {
    return this.proveedores.filter((p) => !this.apagados.has(p.nombre));
  }

  lista(): EstadoCerebro[] {
    return this.proveedores.map((p, i) => ({
      n: i + 1,
      nombre: p.nombre,
      encendido: !this.apagados.has(p.nombre),
      llamadas: p.consumo?.llamadas ?? 0,
      tokens: (p.consumo?.tokensEntrada ?? 0) + (p.consumo?.tokensSalida ?? 0),
    }));
  }

  /** Enciende/apaga el cerebro número `n` (1..N). Devuelve su nombre o null si no existe. */
  async fijar(n: number, encendido: boolean): Promise<string | null> {
    const p = this.proveedores[n - 1];
    if (!p) return null;
    if (encendido) this.apagados.delete(p.nombre);
    else this.apagados.add(p.nombre);
    await this.guardar();
    return p.nombre;
  }

  async todos(encendido: boolean): Promise<void> {
    for (const p of this.proveedores) {
      if (encendido) this.apagados.delete(p.nombre);
      else this.apagados.add(p.nombre);
    }
    await this.guardar();
  }
}
