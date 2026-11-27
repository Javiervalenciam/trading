/**
 * Notificador de operaciones por Telegram.
 *
 * Envía cada operación ejecutada (fill), pero AGRUPADAS: un bot de market
 * making puede generar muchas, y un mensaje por operación saturaría el chat
 * (y Telegram limita ~1 mensaje/s por chat). Cada `agruparMs` se manda un solo
 * mensaje con todas las nuevas.
 *
 * Además:
 *   - Resumen periódico: resultado, qué estuvo haciendo y qué le frenó.
 *   - Aviso inmediato si la salud del sistema se degrada, y otro al recuperarse.
 *
 * Solo envía números y textos fijos (escapados): nunca configuración ni secretos.
 */

import type { TraderLike as Trader } from "../loop/trader.js";
import type { Operacion } from "../operaciones/registro.js";
import type { EventoBloque } from "../types.js";
import { mensajeAvisoSalud, mensajeOperaciones, mensajeRecuperado, mensajeResumen } from "./mensajes.js";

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
  private avisoActivo = false;
  private reloj: ReturnType<typeof setInterval> | null = null;
  private readonly inicio: number;
  private readonly ahora: () => number;
  private decisiones = new Map<string, number>();
  private vetos = new Map<string, number>();

  constructor(private readonly o: OpcionesNotificador) {
    this.ahora = o.ahora ?? Date.now;
    this.inicio = this.ultimoEnvio = this.ultimoResumen = this.ahora();
  }

  private get ctx() {
    return { par: this.o.par, ficticio: this.o.trader.resumen.dryRun };
  }

  iniciar(): void {
    this.reloj = setInterval(() => void this.tic(), 5_000);
    this.reloj.unref?.();
  }

  detener(): void {
    if (this.reloj) clearInterval(this.reloj);
  }

  /** Cuenta qué decide el bot en cada bloque (para explicarlo en el resumen). */
  observar(e: EventoBloque): void {
    const a = e.decision.accion;
    this.decisiones.set(a, (this.decisiones.get(a) ?? 0) + 1);
    for (const v of e.vetos) {
      const clave = v.split(":")[0]!.trim(); // "SPREAD ESTRECHO: 0.00 bps < 18" → "SPREAD ESTRECHO"
      this.vetos.set(clave, (this.vetos.get(clave) ?? 0) + 1);
    }
  }

  /** Recibe las operaciones nuevas de un bloque y vigila la salud del sistema. */
  encolar(e: EventoBloque, ops: Operacion[]): void {
    this.pendientes.push(...ops);
    if (e.nivelRespaldo !== this.nivelPrevio) {
      if (NIVELES_DE_AVISO.has(e.nivelRespaldo)) {
        this.avisoActivo = true;
        void this.o.enviar(mensajeAvisoSalud(e.nivelRespaldo, this.nivelPrevio));
      } else if (e.nivelRespaldo === "NORMAL" && this.avisoActivo) {
        this.avisoActivo = false;
        void this.o.enviar(mensajeRecuperado());
      }
      this.nivelPrevio = e.nivelRespaldo;
    }
  }

  /** Reloj interno: envía lo pendiente y el resumen cuando toca. */
  async tic(forzar = false): Promise<void> {
    const t = this.ahora();
    if (this.pendientes.length > 0 && (forzar || t - this.ultimoEnvio >= this.o.agruparMs)) {
      const lote = this.pendientes;
      this.pendientes = [];
      await this.o.enviar(mensajeOperaciones(lote, this.ctx, this.o.trader.resumen.totales.pnlUsd));
      this.ultimoEnvio = t;
    }
    if (!forzar && this.o.resumenMs > 0 && t - this.ultimoResumen >= this.o.resumenMs) {
      await this.o.enviar(this.resumen());
      this.ultimoResumen = t;
    }
  }

  resumen(): string {
    const texto = mensajeResumen(
      this.o.trader,
      this.ctx,
      this.decisiones,
      this.vetos,
      (this.ahora() - this.inicio) / 3_600_000,
    );
    this.decisiones = new Map();
    this.vetos = new Map();
    return texto;
  }
}
