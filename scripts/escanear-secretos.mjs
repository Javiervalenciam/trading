#!/usr/bin/env node
/**
 * Escáner de secretos — sin dependencias.
 *
 *   node scripts/escanear-secretos.mjs --staged   lo que se va a commitear (hook)
 *   node scripts/escanear-secretos.mjs --todo     todos los archivos versionados
 *
 * Sale con código 1 si encuentra algo. Nunca imprime el secreto completo, solo
 * el archivo, la línea y un fragmento enmascarado.
 *
 * Para permitir una línea falsa a propósito (p. ej. un token de ejemplo en un
 * test), añade el comentario `escaner:permitir` en esa misma línea.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const MODO = process.argv.includes("--staged") ? "staged" : "todo";

/** Archivos que nunca deben estar en git, sea cual sea su contenido. */
const NOMBRES_PROHIBIDOS = [
  /^\.env$/,
  /^\.env\.(?!example$).+/,
  /\.pem$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /^id_(rsa|ed25519|ecdsa)$/,
  /^credentials\.json$/i,
  /^service-account.*\.json$/i,
  /\.keystore$/i,
];

const PATRONES = [
  ["Token de bot de Telegram", /\b\d{8,10}:[A-Za-z0-9_-]{30,}/],
  ["Clave privada EVM (0x + 64 hex)", /\b0x[a-fA-F0-9]{64}\b/],
  ["Clave privada Solana (base58, 87-88)", /\b[1-9A-HJ-NP-Za-km-z]{87,88}\b/],
  ["Bloque de clave privada PEM", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["Clave de API de Google", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Clave tipo sk-", /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["Token de GitHub", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["Clave de acceso de AWS", /\bAKIA[0-9A-Z]{16}\b/],
  ["Frase semilla (12/24 palabras tras 'mnemonic' o 'seed')", /(?:mnemonic|seed[ _-]?phrase)\s*[:=]\s*["']?(?:[a-z]{3,8}\s+){11,}/i],
  [
    "Asignación de secreto con valor largo",
    /(?:api[_-]?key|secret|token|private[_-]?key|passw(?:or)?d)["']?\s*[:=]\s*["']?(?!\s*$)[A-Za-z0-9_\-/+=.]{24,}/i,
  ],
];

/** Valores que son claramente marcadores de posición. */
const PLACEHOLDER = /(?:ejemplo|example|placeholder|tu[_-]?clave|your[_-]?key|xxxx|\*{4,}|<[^>]+>|process\.env|os\.environ|getenv|\b(?:config|this|opciones|opts?|options|env|o)\.[A-Za-z_])/i;

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function listarArchivos() {
  const salida =
    MODO === "staged"
      ? git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
      : git(["ls-files", "-z"]);
  return salida.split("\0").filter(Boolean);
}

function leer(ruta) {
  if (MODO === "staged") {
    // Lo que se va a commitear, no lo que hay en el disco.
    try {
      return execFileSync("git", ["show", `:${ruta}`], { maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return null;
    }
  }
  try {
    return readFileSync(ruta);
  } catch {
    return null;
  }
}

const esBinario = (buf) => buf.subarray(0, 8000).includes(0);
const enmascarar = (s) => (s.length <= 8 ? "****" : `${s.slice(0, 4)}…${s.slice(-2)} (${s.length} car.)`);

const hallazgos = [];

for (const ruta of listarArchivos()) {
  const nombre = basename(ruta);

  if (NOMBRES_PROHIBIDOS.some((re) => re.test(nombre))) {
    hallazgos.push({ ruta, linea: 0, tipo: "Archivo que nunca debe versionarse", muestra: nombre });
    continue;
  }
  if (/(^|\/)(package-lock\.json|vendor\/|node_modules\/)/.test(ruta)) continue;

  const buf = leer(ruta);
  if (!buf || esBinario(buf)) continue;

  const lineas = buf.toString("utf8").split(/\r?\n/);
  lineas.forEach((texto, i) => {
    if (texto.includes("escaner:permitir")) return;
    for (const [tipo, patron] of PATRONES) {
      const m = patron.exec(texto);
      if (!m) continue;
      if (PLACEHOLDER.test(texto)) continue;
      hallazgos.push({ ruta, linea: i + 1, tipo, muestra: enmascarar(m[0]) });
      break;
    }
  });
}

if (hallazgos.length === 0) {
  console.log(`[escáner] OK (${MODO}): sin secretos.`);
  process.exit(0);
}

console.error(`\n[escáner] ¡${hallazgos.length} posible(s) secreto(s) en modo ${MODO}!\n`);
for (const h of hallazgos) {
  console.error(`  ${h.ruta}${h.linea ? `:${h.linea}` : ""}  ${h.tipo}  →  ${h.muestra}`);
}
console.error(
  "\nNo se hace el commit. Quita el secreto del archivo (usa variables de entorno).\n" +
    "Si ya se subió alguna vez, trátalo como filtrado: REVÓCALO y crea uno nuevo.\n" +
    "Si es un falso positivo deliberado, añade `escaner:permitir` en esa línea.\n",
);
process.exit(1);
