/**
 * Notificador de operaciones por Telegram.
 *
 * Envía cada operación ejecutada (fill) del bot, pero AGRUPADAS: un bot de
 * market making puede generar muchas, y un mensaje por fill saturaría el chat
 * (y Telegram limita ~1 mensaje/s por chat). Cada `agruparMs` se manda un solo
 * mensaje con todas las operaciones nuevas.
 *
 * Además:
 *   - Resumen periódico (equity, PnL neto, comisiones, fills...).
 *   - Aviso inmediato si la escalera de respaldo baja a un nivel degradado.
 *
 * Solo envía números y texto fijo: nunca configuración ni secretos.
 */

import type { Trader } from "../loop/trader.js";
import { fmt, lineaOperacion, type Operacion } from "../operaciones/registro.js";
import type { EventoBloque } from "../types.js";

const MAX_LINEAS_POR_MENSAJE = 20;
const NIVELES_DE_AVISO = new Set(["HEURISTICA", "PAUSA", "DETENIDO"]);

export interface OpcionesNotificador {
  enviar: (texto: string) => Promise<void>;
  trader: Trader;
  par: string;
  agruparMs: number;
  /** 0 = sin resúmenes periódicos. */
  resumenMs: number;
  ahora?: () => number;
}

export class NotificadorOperaciones {
  private pendientes: Operacion[] = [];
  private ultimoEnvio: number;
  private ultimoResumen: number;
  private nivelPrevio = "NORMAL";
  private reloj: ReturnType<typeof setInterval> | null = null;
  private readonly inicio: number;
  private readonly ahora: () => number;

  constructor(private readonly o: OpcionesNotificador) {
    this.ahora = o.ahora ?? Date.now;
    this.inicio = this.ultimoEnvio = this.ultimoResumen = this.ahora();
  }

  iniciar(): void {
    this.reloj = setInterval(() => void this.tic(), 5_000);
    this.reloj.unref?.();
  }

  detener(): void {
    if (this.reloj) clearInterval(this.reloj);
  }

  private decisiones = new Map<string, number>();
  private vetos = new Map<string, number>();

  /** Cuenta qué decide el bot en cada bloque (para explicarlo en el resumen). */
  observar(e: EventoBloque): void {
    const a = e.decision.accion;
    this.decisiones.set(a, (this.decisiones.get(a) ?? 0) + 1);
    for (const v of e.vetos) {
      const clave = v.split(":")[0]!.trim(); // "SPREAD ESTRECHO: 0.00 bps < 18" → "SPREAD ESTRECHO"
      this.vetos.set(clave, (this.vetos.get(clave) ?? 0) + 1);
    }
  }

  /** Recibe las operaciones nuevas de un bloque y vigila el nivel de respaldo. */
  encolar(e: EventoBloque, ops: Operacion[]): void {
    this.pendientes.push(...ops);
    if (e.nivelRespaldo !== this.nivelPrevio) {
      if (NIVELES_DE_AVISO.has(e.nivelRespaldo)) {
        const explicacion: Record<string, string> = {
          HEURISTICA: "el modelo falla o tarda: decide con una regla simple de respaldo.",
          PAUSA: "no llegan datos del mercado: deja de operar hasta que vuelvan.",
          DETENIDO: "demasiados fallos seguidos: se ha detenido por seguridad.",
        };
        void this.o.enviar(
          `⚠️ Aviso: el bot pasó a modo ${e.nivelRespaldo} (antes ${this.nivelPrevio}): ` +
            (explicacion[e.nivelRespaldo] ?? ""),
        );
      }
      this.nivelPrevio = e.nivelRespaldo;
    }
  }

  /** Reloj interno: envía lo pendiente y el resumen cuando toca. */
  async tic(): Promise<void> {
    const t = this.ahora();
    if (this.pendientes.length > 0 && t - this.ultimoEnvio >= this.o.agruparMs) {
      await this.enviarOperaciones();
      this.ultimoEnvio = t;
    }
    if (this.o.resumenMs > 0 && t - this.ultimoResumen >= this.o.resumenMs) {
      await this.o.enviar(this.resumen());
      this.ultimoResumen = t;
    }
  }

  private async enviarOperaciones(): Promise<void> {
    const lote = this.pendientes;
    this.pendientes = [];
    const visibles = lote.slice(0, MAX_LINEAS_POR_MENSAJE);
    const resto = lote.length - visibles.length;
    const texto =
      `💱 Operaciones ejecutadas (${lote.length}) · ${this.o.par}\n` +
      visibles.map(lineaOperacion).join("\n") +
      (resto > 0 ? `\n… y ${resto} más (están en data/operaciones.jsonl)` : "");
    await this.o.enviar(texto);
  }

  resumen(): string {
    const r = this.o.trader.resumen;
    const horas = (this.ahora() - this.inicio) / 3_600_000;
    const total = [...this.decisiones.values()].reduce((a, b) => a + b, 0);
    const NOMBRES: Record<string, string> = {
      mantener: "esperar",
      cotizar_compra: "comprar",
      cotizar_venta: "vender",
      cotizar_ambos: "cotizar ambos lados",
      ensanchar: "cotizar con más margen",
      aplanar: "cerrar posición",
    };
    const reparto = [...this.decisiones]
      .sort((a, b) => b[1] - a[1])
      .map(([a, n]) => `${NOMBRES[a] ?? a} ${Math.round((n / Math.max(1, total)) * 100)} %`)
      .join(", ");
    const vetos = [...this.vetos].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const texto =
      `🕐 Resumen · ${this.o.par} · ${r.dryRun ? "DINERO FICTICIO" : "REAL"}\n` +
      `Tiempo: ${horas.toFixed(1)} h · bloques ${r.totales.bloques}\n` +
      `Órdenes: ${r.totales.cotizaciones} · fills: ${r.totales.fills}\n` +
      `PnL neto: ${r.totales.pnlUsd >= 0 ? "+" : ""}${r.totales.pnlUsd.toFixed(2)} USD ` +
      `(${r.totales.pnlPct.toFixed(2)} %)\n` +
      `Comisiones: ${r.totales.comisionesUsd.toFixed(2)} USD\n` +
      `Posición: ${fmt(r.inventario)} · salud ${r.nivelRespaldo ?? "—"}` +
      (total > 0 ? `\n\nQué ha decidido desde el último resumen: ${reparto}.` : "") +
      (vetos.length > 0
        ? `\nLo que más le frenó (vetos de riesgo): ${vetos.map(([v, n]) => `${v.toLowerCase()} (${n})`).join(", ")}.`
        : "");
    this.decisiones.clear();
    this.vetos.clear();
    return texto;
  }
}
