/**
 * Servidor HTTP + SSE.
 *
 * Sirve el dashboard estático (web/) y transmite cada bloque en tiempo real.
 *
 * Endpoints:
 *   GET /api/estado      -> instantánea: modelo, venue, dry-run, último bloque.
 *   GET /api/historial   -> últimos N eventos de bloque.
 *   GET /api/calibracion -> métricas de calibración (Brier, log loss, ECE...).
 *   GET /api/eventos     -> SSE: `snapshot` al conectar, luego un `bloque` por bloque.
 *   GET /*               -> archivos estáticos del dashboard.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../config/index.js";
import type { TraderLike as Trader } from "../loop/trader.js";

const DIR_WEB = resolve(fileURLToPath(new URL("../../web", import.meta.url)));

/**
 * ¿La cabecera Host es la esperada? Bloquea ataques de DNS rebinding, con los
 * que una web maliciosa abierta en tu navegador podría leer el panel local.
 */
export function hostPermitido(cabecera: string | undefined, puerto: number): boolean {
  if (!cabecera) return false;
  const permitidos = new Set([
    `localhost:${puerto}`,
    `127.0.0.1:${puerto}`,
    `[::1]:${puerto}`,
  ]);
  return permitidos.has(cabecera.toLowerCase());
}

/** ¿`destino` está dentro de `base`? (con separador: "web2" no cuenta como "web"). */
export function dentroDe(base: string, destino: string): boolean {
  return destino === base || destino.startsWith(base + sep);
}

const TIPOS_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export function crearServidor(config: Config, trader: Trader) {
  const servidor = createServer(async (req, res) => {
    // Solo lectura: el panel nunca acepta nada que no sea GET.
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET" });
      res.end();
      return;
    }
    // Anti DNS-rebinding. Solo se exige cuando escuchamos en loopback.
    if (esLoopbackHost(config.servidor.host) && !hostPermitido(req.headers.host, config.servidor.puerto)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Host no permitido");
      return;
    }

    const url = new URL(req.url ?? "/", `http://localhost:${config.servidor.puerto}`);
    const ruta = url.pathname;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-frame-options", "DENY");

    try {
      if (ruta === "/api/estado") return enviarEstado(res, config, trader);
      if (ruta === "/api/historial") return enviarHistorial(res, url, trader);
      if (ruta === "/api/calibracion") return await enviarCalibracion(res, trader);
      if (ruta === "/api/eventos") return abrirSSE(req, res, trader);
      return await servirEstatico(res, ruta);
    } catch (e) {
      // El detalle va al log (redactado); al cliente solo un mensaje genérico.
      console.error("Error en el servidor:", e);
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Error interno");
    }
  });

  return {
    escuchar() {
      servidor.listen(config.servidor.puerto, config.servidor.host, () => {
        console.log(
          `\n  Dashboard:  http://${config.servidor.host}:${config.servidor.puerto}\n` +
            `  Modelo:     ${config.modelo}\n` +
            `  Venue:      ${config.mercado.venue} (${config.mercado.par})\n` +
            `  Dry-run:    ${
              !config.cadena.dryRun
                ? "no (ÓRDENES REALES)"
                : config.mercado.venue === "binance-testnet"
                  ? "TESTNET de Binance (órdenes de prueba, dinero ficticio)"
                  : "sí (fills simulados)"
            }\n`,
        );
      });
    },
    cerrar() {
      servidor.close();
    },
  };
}

function esLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function enviarEstado(res: ServerResponse, config: Config, trader: Trader): void {
  json(res, 200, {
    modelo: config.modelo,
    venue: config.mercado.venue,
    par: config.mercado.par,
    dryRun: config.cadena.dryRun,
    bloqueMs: config.mercado.bloqueMs,
    ultimo: trader.instantanea,
  });
}

function enviarHistorial(res: ServerResponse, url: URL, trader: Trader): void {
  const n = Number(url.searchParams.get("n") ?? "500");
  json(res, 200, trader.historialReciente(Number.isFinite(n) ? n : 500));
}

async function enviarCalibracion(res: ServerResponse, trader: Trader): Promise<void> {
  json(res, 200, await trader.calibracion());
}

function abrirSSE(
  _req: IncomingMessage,
  res: ServerResponse,
  trader: Trader,
): void {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });

  // Snapshot inicial.
  if (trader.instantanea) {
    escribirEvento(res, "snapshot", trader.instantanea);
  }

  const desuscribir = trader.suscribir((evento) => {
    escribirEvento(res, "bloque", evento);
    if (evento.fill) escribirEvento(res, "fill", evento);
  });

  // Ping keep-alive.
  const ping = setInterval(() => res.write(": ping\n\n"), 15_000);

  res.on("close", () => {
    clearInterval(ping);
    desuscribir();
  });
}

function escribirEvento(res: ServerResponse, tipo: string, datos: unknown): void {
  res.write(`event: ${tipo}\n`);
  res.write(`data: ${JSON.stringify(datos)}\n\n`);
}

async function servirEstatico(res: ServerResponse, ruta: string): Promise<void> {
  let relativo = ruta === "/" ? "index.html" : ruta.replace(/^\//, "");
  try {
    relativo = decodeURIComponent(relativo);
  } catch {
    res.writeHead(400);
    res.end("Petición inválida");
    return;
  }
  // Previene path traversal (con separador, y rechaza bytes nulos).
  const destino = normalize(join(DIR_WEB, relativo));
  if (relativo.includes("\0") || !dentroDe(DIR_WEB, destino)) {
    res.writeHead(403);
    res.end("Prohibido");
    return;
  }
  try {
    const contenido = await readFile(destino);
    const tipo = TIPOS_MIME[extname(destino)] ?? "application/octet-stream";
    res.writeHead(200, { "content-type": tipo });
    res.end(contenido);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("No encontrado");
  }
}

function json(res: ServerResponse, codigo: number, datos: unknown): void {
  res.writeHead(codigo, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(datos));
}
