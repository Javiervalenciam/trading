/**
 * El loop 24/7 — orquestación de todas las capas.
 *
 * Nueve etapas por bloque (article.md, Parte 5):
 *   1. Leer el order book y los trades (feed).
 *   2. Calcular el estado determinista (motor de estado).
 *   3. Enviar la batería de juicios a Jev (con fecha límite del bloque).
 *   4. Interpretar los juicios.
 *   5. Decidir la acción (motor de política + Kelly).
 *   6. Calcular precios (Avellaneda-Stoikov).
 *   7. Aplicar los vetos de riesgo (siempre ganan).
 *   8. Colocar (o simular) la orden.
 *   9. Contabilizar fills, PnL y registrar el triple de calibración.
 *
 * Regla de la fecha límite del bloque: si Jev no ha respondido antes del
 * siguiente bloque, se MANTIENE. Nunca se cotiza sobre estado obsoleto.
 */

import { existsSync } from "node:fs";
import type { Config } from "../config/index.js";
import { RegistroCalibracion } from "../calibracion/registro.js";
import { construirBateria, interpretar } from "../jev/bateria.js";
import { MotorEstado } from "../estado/motorEstado.js";
import { ModeloMock, type ModeloDecision } from "../jev/modelo.js";
import { MotorAvellanedaStoikov } from "../precios/avellanedaStoikov.js";
import { MotorPolitica } from "../politica/motorPolitica.js";
import { MotorRiesgo } from "../riesgo/motorRiesgo.js";
import { EscaleraRespaldo } from "../respaldo/escaleraRespaldo.js";
import type { Venue, PeticionOrden } from "../venue/index.js";
import type { Billetera } from "../cartera/billetera.js";
import type {
  Decision,
  EventoBloque,
  Fill,
  Juicios,
  Orden,
  Posicion,
  PreciosCotizacion,
  ResultadoJev,
  Totales,
} from "../types.js";

/** Callback que recibe cada evento de bloque (para el servidor/SSE). */
export type OyenteBloque = (evento: EventoBloque) => void;

/**
 * Lo que el resto del sistema (Telegram, panel, IA, jornada) necesita de un
 * trader. Lo cumplen el Trader de un solo mercado y la MesaCartera (varios).
 */
export interface TraderLike {
  readonly resumen: Trader["resumen"];
  readonly instantanea: EventoBloque | null;
  readonly directrizIA: { multiplicador: number; pausado: boolean };
  suscribir(oyente: OyenteBloque): () => void;
  historialReciente(n?: number): EventoBloque[];
  calibracion(): ReturnType<Trader["calibracion"]>;
  fijarDirectrizIA(d: { multiplicador: number; pausar: boolean }): void;
  pausar(motivo?: string): Promise<void>;
  reanudar(): void;
  parar(motivo?: string): Promise<void>;
  arrancar(): Promise<void>;
  detener(): void;
}

export interface OpcionesTrader {
  /** Billetera spot compartida (cartera espejo): limita ventas y compras al saldo. */
  billetera?: Billetera;
  /** Capital nominal sobre el que se calcula el % (por defecto 1000 USD). */
  capitalUsd?: number;
}

export class Trader implements TraderLike {
  private readonly motorEstado: MotorEstado;
  private readonly motorAS: MotorAvellanedaStoikov;
  private readonly motorPolitica: MotorPolitica;
  private readonly motorRiesgo: MotorRiesgo;
  private readonly respaldo: EscaleraRespaldo;
  private readonly registro: RegistroCalibracion;
  private readonly heuristica: ModeloMock;
  private readonly bateria = construirBateria(0);

  private inventario = 0;
  private precioEntrada = 0;
  private equityUsd: number; // equity nocional inicial
  private readonly capitalUsd: number;
  private readonly billetera: Billetera | null;
  /** Veto de saldo del último intento de orden (cartera espejo). */
  private vetoSaldo: string | null = null;
  private pnlDiarioUsd = 0;
  private corriendo = false;
  private pausado = false;
  private motivoParada = "";
  /** Directriz del comité de IA: solo puede REDUCIR riesgo. */
  private multiplicadorIA = 1;
  private pausadoPorIA = false;
  private oyentes: Set<OyenteBloque> = new Set();

  private totales: Totales = {
    bloques: 0,
    decisiones: 0,
    cotizaciones: 0,
    fills: 0,
    revertidas: 0,
    bloquesTardios: 0,
    costeJevUsd: 0,
    gasUsd: 0,
    comisionesUsd: 0,
    pnlRealizadoUsd: 0,
    pnlUsd: 0,
    pnlPct: 0,
  };

  private fillsBloque: Fill[] = [];
  private ultimoEvento: EventoBloque | null = null;
  private historial: EventoBloque[] = [];

  constructor(
    private readonly config: Config,
    private readonly venue: Venue,
    private readonly modelo: ModeloDecision,
    opciones: OpcionesTrader = {},
  ) {
    this.capitalUsd = opciones.capitalUsd && opciones.capitalUsd > 0 ? opciones.capitalUsd : 1000;
    this.equityUsd = this.capitalUsd;
    this.billetera = opciones.billetera ?? null;
    this.motorEstado = new MotorEstado({
      ventana: 50,
      inventarioMax: config.estrategia.inventarioMax,
    });
    this.motorAS = new MotorAvellanedaStoikov({
      gamma: config.estrategia.asGamma,
      kappa: config.estrategia.asKappa,
      inventarioMax: config.estrategia.inventarioMax,
      ticksDentro: config.estrategia.ticksDentro,
    });
    this.motorPolitica = new MotorPolitica({
      umbralConfianzaDireccion: config.politica.umbralConfianzaDireccion,
      umbralToxicidad: config.politica.umbralToxicidad,
      kellyMax: config.politica.kellyMax,
      tamanoOrden: config.estrategia.tamanoOrden,
    });
    this.motorRiesgo = new MotorRiesgo({
      perdidaDiariaMaxUsd: config.riesgo.perdidaDiariaMaxUsd,
      drawdownMax: config.riesgo.drawdownMax,
      spreadMinBps: config.riesgo.spreadMinBps,
      gasMaxPorBloque: config.riesgo.gasMaxPorBloque,
      inventarioMax: config.estrategia.inventarioMax,
    });
    this.respaldo = new EscaleraRespaldo({
      fallosParaHeuristica: 2,
      fallosParaDetener: 8,
      fallosFeedParaPausa: 3,
    });
    this.registro = new RegistroCalibracion(
      config.servidor.dataDir,
      config.mercado.horizonteBloques,
    );
    this.heuristica = new ModeloMock();
    // Reconstruye la batería con el horizonte real configurado.
    this.bateria = construirBateria(config.mercado.horizonteBloques);
  }

  /** Suscribe un oyente a los eventos de bloque. Devuelve el des-suscriptor. */
  suscribir(oyente: OyenteBloque): () => void {
    this.oyentes.add(oyente);
    return () => this.oyentes.delete(oyente);
  }

  get instantanea(): EventoBloque | null {
    return this.ultimoEvento;
  }

  historialReciente(n = 1000): EventoBloque[] {
    return this.historial.slice(-n);
  }

  /** Métricas de calibración (Brier, log loss, ECE, fiabilidad) del JSONL. */
  async calibracion() {
    const analisis = await this.registro.analizar();
    return {
      ...analisis,
      pendientes: this.registro.pendiente,
      resueltosSesion: this.registro.tamano,
    };
  }

  /** Estado resumido y de solo lectura (para Telegram y el panel). */
  get resumen() {
    return {
      corriendo: this.corriendo,
      pausado: this.pausado,
      motivoParada: this.motivoParada,
      dryRun: this.config.cadena.dryRun,
      inventario: this.inventario,
      equityUsd: this.equityUsd,
      pnlDiarioUsd: this.pnlDiarioUsd,
      nivelRespaldo: this.ultimoEvento?.nivelRespaldo ?? null,
      totales: { ...this.totales },
    };
  }

  /**
   * Aplica la directriz del comité de IA. Acotada por diseño: el multiplicador
   * se recorta a [0, 1] (nunca más tamaño) y la IA solo puede pausar/reanudar
   * SU propia pausa, nunca levantar una pausa manual.
   */
  fijarDirectrizIA(d: { multiplicador: number; pausar: boolean }): void {
    const m = Number(d.multiplicador);
    this.multiplicadorIA = Number.isFinite(m) ? Math.min(1, Math.max(0, m)) : 1;
    if (d.pausar && !this.pausadoPorIA) void this.venue.cancelarTodo?.();
    this.pausadoPorIA = d.pausar === true;
  }

  get directrizIA() {
    return { multiplicador: this.multiplicadorIA, pausado: this.pausadoPorIA };
  }

  /** Deja de cotizar (y cancela órdenes vivas si el venue lo soporta). */
  async pausar(motivo = "manual"): Promise<void> {
    this.pausado = true;
    this.motivoParada = motivo;
    await this.venue.cancelarTodo?.();
    this.billetera?.liberar(this.venue.par);
  }

  reanudar(): void {
    this.pausado = false;
    this.motivoParada = "";
  }

  /** Parada de emergencia: cancela órdenes y termina el loop. */
  async parar(motivo = "manual"): Promise<void> {
    await this.pausar(motivo);
    this.detener();
  }

  /** Arranca el loop. Se ejecuta hasta llamar a `detener()`. */
  async arrancar(): Promise<void> {
    this.corriendo = true;
    while (this.corriendo) {
      const t0 = Date.now();
      // Interruptor de emergencia por archivo: `echo > KILL` desde cualquier sitio.
      if (existsSync(this.config.seguridad.archivoKill)) {
        console.error(`[seguridad] Archivo ${this.config.seguridad.archivoKill} detectado: parando.`);
        await this.parar("archivo KILL");
        break;
      }
      try {
        await this.procesarBloque();
      } catch (e) {
        console.error("Error en el bloque:", e);
      }
      // Espera hasta el siguiente bloque respetando la cadencia.
      const transcurrido = Date.now() - t0;
      const espera = Math.max(0, this.config.mercado.bloqueMs - transcurrido);
      await dormir(espera);
    }
  }

  detener(): void {
    this.corriendo = false;
  }

  /** Procesa un bloque completo (las nueve etapas). */
  private async procesarBloque(): Promise<void> {
    if (this.pausado) return; // pausa manual: no se lee, no se cotiza.
    if (this.pausadoPorIA) return; // el comité de IA pidió pausar hasta su próxima revisión.

    // Etapa 1: feed.
    let libro;
    try {
      libro = await this.venue.leerLibro();
      const trades = await this.venue.leerTrades();
      this.motorEstado.registrarTrades(trades);
      this.respaldo.exitoFeed();
    } catch {
      this.respaldo.falloFeed();
      return; // sin datos, no se procesa el bloque
    }

    // Etapa 9 (parcial, primero): fills del bloque anterior y PnL.
    const fill = await this.contabilizarFills();

    // Etapa 2: estado determinista.
    const estado = this.motorEstado.calcular(
      libro,
      this.inventario,
      this.equityUsd,
    );

    // Etapa 3: batería de juicios a Jev (con fecha límite del bloque).
    const usarHeuristica = this.respaldo.usarHeuristica();
    const modeloActivo = usarHeuristica ? this.heuristica : this.modelo;
    let resultado: ResultadoJev | null = null;
    let juicios: Juicios | null = null;

    try {
      resultado = await modeloActivo.evaluar(
        estado,
        this.bateria,
        this.config.jev.timeoutMs,
      );
      // Regla de la fecha límite: ¿llegó a tiempo dentro del bloque?
      if (resultado.latenciaMs > this.config.mercado.bloqueMs) {
        resultado.tardia = true;
      }
      if (resultado.tardia) {
        this.respaldo.modeloTardio();
        this.totales.bloquesTardios++;
      } else {
        this.respaldo.exitoModelo();
        // Etapa 4: interpretar.
        juicios = interpretar(resultado);
        this.totales.decisiones++;
        // Coste estimado de Jev (input tokens): ~$0.042 / M tokens.
        this.totales.costeJevUsd += 400 * 0.042e-6;
      }
    } catch {
      this.respaldo.falloModelo();
    }

    // Etapa 5: decisión de política.
    let decision: Decision;
    if (juicios && !resultado?.tardia && this.respaldo.puedeCotizar()) {
      decision = this.motorPolitica.decidir(juicios);
    } else if (this.respaldo.debeAplanar()) {
      decision = {
        accion: "aplanar",
        tamano: Math.abs(this.inventario),
        motivo: `Respaldo ${this.respaldo.actual}: aplanando posición.`,
        kelly: 0,
      };
    } else {
      decision = {
        accion: "mantener",
        tamano: 0,
        motivo:
          resultado?.tardia === true
            ? "Jev tardío: se mantiene (regla de fecha límite del bloque)."
            : `Respaldo ${this.respaldo.actual}: sin decisión.`,
        kelly: 0,
      };
    }

    // Etapa 5b: prudencia pedida por el comité de IA (solo reduce el tamaño).
    if (this.multiplicadorIA < 1 && decision.accion !== "mantener" && decision.accion !== "aplanar") {
      decision = {
        ...decision,
        tamano: decision.tamano * this.multiplicadorIA,
        motivo: `${decision.motivo} (IA: prudencia, tamaño ×${this.multiplicadorIA})`,
      };
    }

    // Etapa 6: precios Avellaneda-Stoikov.
    const precios: PreciosCotizacion = this.motorAS.calcular(
      estado,
      this.venue.tamTick,
    );

    // Etapa 7: vetos de riesgo (siempre ganan).
    const gasEstimado = this.venue.dryRun ? 0 : 0.036;
    const { decision: decisionFinal, vetos } = this.motorRiesgo.aplicar(
      decision,
      {
        estado,
        posicion: this.posicionActual(estado.mid),
        pnlDiarioUsd: this.pnlDiarioUsd,
        gasEstimado,
      },
    );

    // Etapa 8: colocar (o simular) la orden.
    this.vetoSaldo = null;
    const orden = await this.ejecutar(decisionFinal, precios);
    if (this.vetoSaldo) vetos.push(this.vetoSaldo);

    // Etapa 9: encolar el triple de calibración (pendiente de resultado) y
    // resolver los triples cuyo horizonte ya se cumplió con el mid actual.
    if (juicios && resultado) {
      this.registro.encolar({
        ts: estado.ts,
        bloque: estado.bloque,
        version: resultado.version,
        origen: resultado.origen,
        estado,
        juicios,
      });
    }
    await this.registro.resolver(estado.bloque, estado.mid);

    // Acumulados y emisión del evento.
    this.totales.bloques++;
    if (orden) {
      this.totales.cotizaciones++;
      // Contabiliza el gas de la orden colocada (0 en dry-run/simulado).
      this.totales.gasUsd += redondear(orden.gasEstimado, 6);
    }
    this.actualizarPnl(estado.mid);

    const evento: EventoBloque = {
      par: this.venue.par,
      bloque: estado.bloque,
      ts: estado.ts,
      estado,
      juicios,
      jev: resultado
        ? {
            latenciaMs: resultado.latenciaMs,
            version: resultado.version,
            tardia: resultado.tardia,
            origen: resultado.origen,
          }
        : null,
      decision: decisionFinal,
      precios,
      orden,
      fill,
      fills: this.fillsBloque,
      posicion: this.posicionActual(estado.mid),
      totales: { ...this.totales },
      vetos,
      nivelRespaldo: this.respaldo.actual,
    };

    this.ultimoEvento = evento;
    this.historial.push(evento);
    if (this.historial.length > 5000) this.historial.shift();
    for (const oyente of this.oyentes) oyente(evento);
  }

  /** Coloca la orden según la acción decidida. */
  private async ejecutar(
    decision: Decision,
    precios: PreciosCotizacion,
  ): Promise<Orden | null> {
    if (decision.accion === "mantener") return null;

    const vivas = this.venue.ordenesVivas();

    if (decision.accion === "aplanar") {
      if (this.inventario === 0) return null;
      const lado = this.inventario > 0 ? "venta" : "compra";
      return this.colocar({
        lado,
        precio: lado === "venta" ? precios.precioVenta : precios.precioCompra,
        tamano: Math.abs(this.inventario),
        cancelar: vivas,
      });
    }

    // Determina lado(s) según la acción.
    if (decision.accion === "cotizar_compra") {
      return this.colocar({
        lado: "compra",
        precio: precios.precioCompra,
        tamano: decision.tamano,
        cancelar: vivas,
      });
    }
    if (decision.accion === "cotizar_venta") {
      return this.colocar({
        lado: "venta",
        precio: precios.precioVenta,
        tamano: decision.tamano,
        cancelar: vivas,
      });
    }

    // cotizar_ambos / ensanchar: colocamos el lado que reduce inventario
    // como orden principal (el simulador maneja una orden por batch).
    const lado: "compra" | "venta" = this.inventario > 0 ? "venta" : "compra";
    const precio = lado === "venta" ? precios.precioVenta : precios.precioCompra;
    return this.colocar({
      lado,
      precio,
      tamano: decision.tamano,
      cancelar: vivas,
    });
  }

  /**
   * Coloca una orden pasando antes por la billetera (si la hay): no se vende
   * más de lo que se tiene ni se compra sin USDT, como en spot real.
   */
  private async colocar(p: PeticionOrden): Promise<Orden | null> {
    if (!this.billetera) return this.venue.colocar(p);
    const permitido = this.billetera.ajustar(this.venue.par, p.lado, p.precio, p.tamano);
    if (permitido < p.tamano) {
      this.vetoSaldo =
        p.lado === "venta"
          ? `SALDO INSUFICIENTE: no hay suficientes monedas para vender`
          : `SALDO INSUFICIENTE: no hay USDT suficiente para comprar`;
    }
    if (!(permitido > 0)) {
      if (p.cancelar.length > 0) await this.venue.cancelarTodo?.();
      return null;
    }
    const orden = await this.venue.colocar({ ...p, tamano: permitido });
    if (orden.estado === "revertida") this.billetera.liberar(this.venue.par);
    return orden;
  }

  /** Contabiliza fills detectados: actualiza inventario, entrada y PnL. */
  private async contabilizarFills(): Promise<Fill | null> {
    const fills = await this.venue.leerFills();
    let ultimo: Fill | null = null;
    this.fillsBloque = fills;
    for (const f of fills) {
      ultimo = f;
      this.totales.fills++;
      this.billetera?.aplicarFill(this.venue.par, f);

      // Comisión del exchange: resta del PnL, de la equity y del PnL diario.
      const comision = f.comisionUsd ?? 0;
      this.totales.comisionesUsd += comision;
      this.pnlDiarioUsd -= comision;
      this.equityUsd -= comision;
      const signo = f.lado === "compra" ? 1 : -1;
      const nuevoInv = this.inventario + signo * f.tamano;

      // PnL realizado si el fill reduce/invierte la posición.
      if (this.inventario !== 0 && Math.sign(nuevoInv) !== Math.sign(this.inventario)) {
        const cerrado = Math.min(Math.abs(this.inventario), f.tamano);
        const pnl =
          (f.precio - this.precioEntrada) *
          cerrado *
          (this.inventario > 0 ? 1 : -1);
        this.totales.pnlRealizadoUsd += pnl;
        this.pnlDiarioUsd += pnl;
        this.equityUsd += pnl;
      }

      // Actualiza precio de entrada medio si aumenta la posición.
      if (Math.sign(nuevoInv) === Math.sign(this.inventario) && this.inventario !== 0) {
        const totalPrev = Math.abs(this.inventario);
        this.precioEntrada =
          (this.precioEntrada * totalPrev + f.precio * f.tamano) /
          (totalPrev + f.tamano);
      } else if (this.inventario === 0 || Math.sign(nuevoInv) !== Math.sign(this.inventario)) {
        this.precioEntrada = f.precio;
      }

      this.inventario = nuevoInv;
    }
    return ultimo;
  }

  private posicionActual(mid: number): Posicion {
    const lado =
      this.inventario > 0 ? "largo" : this.inventario < 0 ? "corto" : "plano";
    const pnlNoRealizado =
      this.inventario !== 0
        ? (mid - this.precioEntrada) * this.inventario
        : 0;
    return {
      lado,
      tamano: Math.abs(this.inventario),
      precioEntrada: this.precioEntrada,
      pnlNoRealizadoUsd: redondear(pnlNoRealizado, 4),
    };
  }

  private actualizarPnl(mid: number): void {
    const noRealizado =
      this.inventario !== 0 ? (mid - this.precioEntrada) * this.inventario : 0;
    this.totales.pnlUsd = redondear(
      this.totales.pnlRealizadoUsd +
        noRealizado -
        this.totales.gasUsd -
        this.totales.comisionesUsd,
      4,
    );
    this.totales.pnlPct = redondear((this.totales.pnlUsd / this.capitalUsd) * 100, 4);
  }
}

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function redondear(x: number, d: number): number {
  const f = 10 ** d;
  return Math.round(x * f) / f;
}
