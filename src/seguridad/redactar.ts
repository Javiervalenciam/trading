/**
 * Redacción de secretos.
 *
 * Ningún valor secreto debe llegar a la consola, a un log, a un mensaje de
 * Telegram ni a un cuaderno de Colab. Este módulo hace dos cosas:
 *
 *   1. Sustituye por `[REDACTADO]` los VALORES de las variables secretas que
 *      están cargadas en el proceso (aunque no tengan un formato reconocible).
 *   2. Sustituye por `[REDACTADO]` los formatos conocidos de secretos (token de
 *      bot de Telegram, clave privada EVM/Solana, Bearer, claves de Google...).
 *
 * Es una red de seguridad, no una excusa para loguear secretos: el código no
 * debe imprimirlos nunca. Los patrones pueden redactar de más (por ejemplo un
 * hash de transacción de 64 hex); es preferible a filtrar una clave privada.
 */

import { inspect } from "node:util";

/** Variables de entorno cuyo VALOR se trata siempre como secreto. */
export const VARIABLES_SECRETAS = [
  "TYPESAFE_API_KEY",
  "PRIVATE_KEY",
  "TELEGRAM_BOT_TOKEN",
  // Las URL de RPC suelen llevar la clave del proveedor en la ruta.
  "RPC_URL",
  "READ_RPC_URL",
  "GITHUB_TOKEN",
  "GEMINI_API_KEY",
  "ALPACA_KEY",
  "ALPACA_SECRET",
  "IA_COMPATIBLE_KEY",
  "IA_COMPATIBLE2_KEY",
  "IA_COMPATIBLE3_KEY",
  "IA_COMPATIBLE4_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "BINANCE_TESTNET_API_KEY",
  "BINANCE_TESTNET_API_SECRET",
  // Por si alguien pone por error claves de la red real: que tampoco se impriman.
  "BINANCE_API_KEY",
  "BINANCE_API_SECRET",
] as const;

const MARCA = "[REDACTADO]";

const PATRONES: RegExp[] = [
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}/g, // token de bot de Telegram (tolerante a cambios de longitud)
  /\b0x[a-fA-F0-9]{64}\b/g, // clave privada EVM (o hash de 32 bytes)
  /\b[1-9A-HJ-NP-Za-km-z]{87,88}\b/g, // clave privada Solana (base58)
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, // cabecera Authorization
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // clave de API de Google
  /\bsk-[A-Za-z0-9_-]{20,}\b/g, // claves tipo sk-...
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, // tokens de GitHub
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, // tokens finos de GitHub
];

/** Valores secretos presentes ahora mismo en el entorno (≥ 8 caracteres). */
function valoresSecretos(env: NodeJS.ProcessEnv): string[] {
  const valores: string[] = [];
  for (const nombre of VARIABLES_SECRETAS) {
    const v = env[nombre];
    if (v && v.length >= 8) valores.push(v);
  }
  // Más largos primero: evita redactar solo un prefijo de un secreto mayor.
  return valores.sort((a, b) => b.length - a.length);
}

/** Redacta secretos de un texto. */
export function redactar(texto: string, env: NodeJS.ProcessEnv = process.env): string {
  let salida = texto;
  for (const valor of valoresSecretos(env)) {
    salida = salida.split(valor).join(MARCA);
  }
  for (const patron of PATRONES) {
    salida = salida.replace(patron, MARCA);
  }
  return salida;
}

function aTexto(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  return inspect(arg, { depth: 4, breakLength: 120 });
}

/**
 * Envuelve `console.*` para que todo lo que se imprima pase por `redactar`.
 * Idempotente: llamarla dos veces no envuelve dos veces.
 */
export function instalarRedaccionConsola(): void {
  const marcado = console as unknown as { __redaccion?: boolean };
  if (marcado.__redaccion) return;
  marcado.__redaccion = true;

  for (const nivel of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[nivel].bind(console);
    console[nivel] = (...args: unknown[]) => {
      original(...args.map((a) => redactar(aTexto(a))));
    };
  }
}
