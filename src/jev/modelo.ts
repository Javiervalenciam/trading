/**
 * Interfaz de modelo de decisión + dos implementaciones:
 *   - ClienteJev : llama a la API real de TypeSafe (System One).
 *   - ModeloMock : heurística local (momentum), sin coste ni red.
 *
 * El resto del sistema depende SÓLO de la interfaz `ModeloDecision`, de modo
 * que cambiar entre mock y Jev es una variable de entorno (MODELO=jev|mock).
 */

import type {
  EstadoMercado,
  Pregunta,
  Respuesta,
  ResultadoJev,
} from "../types.js";
import { estadoParaJev, IDS } from "./bateria.js";

/** Contrato común de todo modelo de decisión. */
export interface ModeloDecision {
  readonly nombre: "jev" | "mock";
  /**
   * Evalúa la batería de preguntas sobre un estado.
   * Debe respetar `timeoutMs`: si se excede, marcar `tardia: true`.
   */
  evaluar(
    estado: EstadoMercado,
    preguntas: Pregunta[],
    timeoutMs: number,
  ): Promise<ResultadoJev>;
}

// ----------------------------------------------------------------------------
//  Cliente Jev (API real de TypeSafe) — punto de escalabilidad
// ----------------------------------------------------------------------------

export interface OpcionesClienteJev {
  apiKey: string;
  baseUrl: string;
  endpoint: string;
  modelo: string;
}

/**
 * Cliente HTTP directo contra POST {baseUrl}{endpoint}.
 *
 * Para HFT se usa el endpoint directo (api.typesafe.ai/v1/systemone), no
 * gateways: cada gateway añade un round trip que no se recupera.
 *
 * NOTA DE ESCALABILIDAD: el formato exacto del payload/respuesta puede variar
 * según la versión de la API. El mapeo está aislado en `mapearRespuesta()`
 * para adaptarlo sin tocar el resto del sistema.
 */
export class ClienteJev implements ModeloDecision {
  readonly nombre = "jev" as const;

  constructor(private readonly opciones: OpcionesClienteJev) {
    if (!opciones.apiKey) {
      throw new Error(
        "TYPESAFE_API_KEY vacía: no se puede usar el modelo Jev. " +
          "Rellena la clave en .env o usa MODELO=mock.",
      );
    }
  }

  async evaluar(
    estado: EstadoMercado,
    preguntas: Pregunta[],
    timeoutMs: number,
  ): Promise<ResultadoJev> {
    const url = this.opciones.baseUrl.replace(/\/$/, "") + this.opciones.endpoint;
    const cuerpo = {
      model: this.opciones.modelo,
      state: estadoParaJev(estado),
      questions: preguntas.map((p) => ({
        id: p.id,
        type: p.tipo,
        prompt: p.texto,
        ...(p.opciones ? { options: p.opciones } : {}),
        ...(p.rango ? { range: p.rango } : {}),
      })),
    };

    const controlador = new AbortController();
    const tempo = setTimeout(() => controlador.abort(), timeoutMs);
    const t0 = performance.now();

    try {
      const respuesta = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.opciones.apiKey}`,
        },
        body: JSON.stringify(cuerpo),
        signal: controlador.signal,
      });

      const latenciaMs = performance.now() - t0;

      if (!respuesta.ok) {
        const texto = await respuesta.text().catch(() => "");
        throw new Error(
          `Jev respondió ${respuesta.status}: ${texto.slice(0, 200)}`,
        );
      }

      const json = (await respuesta.json()) as unknown;
      return mapearRespuesta(json, preguntas, latenciaMs, this.opciones.modelo);
    } finally {
      clearTimeout(tempo);
    }
  }
}

/**
 * Traduce la respuesta cruda de la API al `ResultadoJev` interno.
 *
 * Es tolerante a variaciones de forma: busca el array de respuestas en las
 * claves más probables y normaliza cada entrada según su tipo. Ajusta este
 * mapeo a la forma exacta que devuelva tu versión de la API.
 */
export function mapearRespuesta(
  json: unknown,
  preguntas: Pregunta[],
  latenciaMs: number,
  modeloPorDefecto: string,
): ResultadoJev {
  const obj = (json ?? {}) as Record<string, unknown>;
  const lista =
    (obj["answers"] as unknown[]) ??
    (obj["results"] as unknown[]) ??
    (obj["decisions"] as unknown[]) ??
    [];
  const version =
    (obj["model"] as string) ?? (obj["version"] as string) ?? modeloPorDefecto;

  const porId = new Map<string, Pregunta>();
  for (const p of preguntas) porId.set(p.id, p);

  const respuestas: Record<string, Respuesta> = {};
  for (const cruda of lista as Record<string, unknown>[]) {
    const id = (cruda["id"] as string) ?? "";
    const pregunta = porId.get(id);
    if (!pregunta) continue;
    respuestas[id] = normalizarRespuesta(pregunta, cruda);
  }

  return {
    respuestas,
    latenciaMs,
    version,
    tardia: false,
    origen: "jev",
  };
}

function normalizarRespuesta(
  pregunta: Pregunta,
  cruda: Record<string, unknown>,
): Respuesta {
  const confianza = numero(cruda["confidence"] ?? cruda["confianza"], 0);

  if (pregunta.tipo === "noul") {
    return {
      id: pregunta.id,
      tipo: "noul",
      valor: numero(cruda["value"] ?? cruda["valor"], 0),
      confianza,
    };
  }

  if (pregunta.tipo === "score") {
    return {
      id: pregunta.id,
      tipo: "score",
      valor: numero(cruda["value"] ?? cruda["score"] ?? cruda["valor"], 0),
      confianza,
    };
  }

  // choice
  const probsCrudas = (cruda["probabilities"] ??
    cruda["probabilidades"] ??
    {}) as Record<string, unknown>;
  const probabilidades: Record<string, number> = {};
  for (const opcion of pregunta.opciones ?? []) {
    probabilidades[opcion] = numero(probsCrudas[opcion], 0);
  }
  const eleccion =
    (cruda["choice"] as string) ??
    (cruda["eleccion"] as string) ??
    mayorClave(probabilidades);

  return {
    id: pregunta.id,
    tipo: "choice",
    eleccion,
    probabilidades,
    confianza,
  };
}

// ----------------------------------------------------------------------------
//  Modelo Mock (heurística de momentum) — desarrollo y respaldo
// ----------------------------------------------------------------------------

/**
 * Sustituto local sin coste. Deriva juicios plausibles del propio estado
 * determinista para que el sistema completo funcione en dry-run.
 * NO es un modelo entrenado: sólo permite probar el pipeline y el dashboard.
 */
export class ModeloMock implements ModeloDecision {
  readonly nombre = "mock" as const;

  async evaluar(
    estado: EstadoMercado,
    _preguntas: Pregunta[],
    _timeoutMs: number,
  ): Promise<ResultadoJev> {
    const t0 = performance.now();
    // Latencia simulada como en el repo de referencia (~80 ms).
    await dormir(60 + Math.random() * 40);

    const respuestas: Record<string, Respuesta> = {};

    // Régimen: alta volatilidad => caótico; desequilibrio fuerte => tendencial.
    const absDeseq = Math.abs(estado.desequilibrio);
    let pTend = 0.33;
    let pRev = 0.33;
    let pCaos = 0.34;
    if (estado.volRealizadaBps > 15) {
      pCaos = 0.55;
      pTend = 0.25;
      pRev = 0.2;
    } else if (absDeseq > 0.3) {
      pTend = 0.6;
      pRev = 0.2;
      pCaos = 0.2;
    } else {
      pRev = 0.55;
      pTend = 0.25;
      pCaos = 0.2;
    }
    respuestas[IDS.regimen] = {
      id: IDS.regimen,
      tipo: "choice",
      eleccion: mayorClave({ tendencial: pTend, reversion: pRev, caotico: pCaos }),
      probabilidades: { tendencial: pTend, reversion: pRev, caotico: pCaos },
      confianza: 0.6,
    };

    // Toxicidad: flujo muy sesgado a un lado es más tóxico.
    const toxicidad = clamp(Math.abs(estado.flujoComprador - 0.5) * 1.6, 0, 1);
    respuestas[IDS.toxicidad] = {
      id: IDS.toxicidad,
      tipo: "noul",
      valor: toxicidad,
      confianza: 0.55,
    };

    // Entorno de cotización: mejor con spread amplio y baja volatilidad.
    const entorno = clamp(
      1.2 + (estado.spreadBps / 10) * 1.2 - estado.volRealizadaBps / 15,
      0,
      3,
    );
    respuestas[IDS.entorno] = {
      id: IDS.entorno,
      tipo: "score",
      valor: entorno,
      confianza: 0.6,
    };

    // Selección adversa: sube con toxicidad y volatilidad.
    const selAdversa = clamp(toxicidad * 0.6 + estado.volRealizadaBps / 40, 0, 1);
    respuestas[IDS.seleccionAdversa] = {
      id: IDS.seleccionAdversa,
      tipo: "noul",
      valor: selAdversa,
      confianza: 0.55,
    };

    // Dirección: momentum del desequilibrio + flujo comprador.
    const senal =
      estado.desequilibrio * 0.6 + (estado.flujoComprador - 0.5) * 0.8;
    const pAlza = clamp(0.5 + senal, 0.05, 0.95);
    const pBaja = clamp(1 - pAlza - 0.1, 0.02, 0.9);
    const pNeutral = clamp(1 - pAlza - pBaja, 0, 1);
    respuestas[IDS.direccion] = {
      id: IDS.direccion,
      tipo: "choice",
      eleccion: mayorClave({ alza: pAlza, baja: pBaja, neutral: pNeutral }),
      probabilidades: { alza: pAlza, baja: pBaja, neutral: pNeutral },
      confianza: 0.5 + Math.abs(senal),
    };

    // Calidad de ejecución: peor con alta volatilidad.
    const ejecucion = clamp(3 - estado.volRealizadaBps / 10, 0, 3);
    respuestas[IDS.ejecucion] = {
      id: IDS.ejecucion,
      tipo: "score",
      valor: ejecucion,
      confianza: 0.6,
    };

    return {
      respuestas,
      latenciaMs: performance.now() - t0,
      version: "mock-momentum-1",
      tardia: false,
      origen: "mock",
    };
  }
}

// ----------------------------------------------------------------------------
//  Utilidades
// ----------------------------------------------------------------------------

function numero(v: unknown, def: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function mayorClave(m: Record<string, number>): string {
  let mejor = "";
  let max = -Infinity;
  for (const [k, v] of Object.entries(m)) {
    if (v > max) {
      max = v;
      mejor = k;
    }
  }
  return mejor;
}

function clamp(x: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, x));
}

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
