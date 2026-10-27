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
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "../config/index.js";
import type { Trader } from "../loop/trader.js";

const DIR_WEB = fileURLToPath(new URL("../../web", import.meta.url));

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
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const ruta = url.pathname;

    try {
      if (ruta === "/api/estado") return enviarEstado(res, config, trader);
      if (ruta === "/api/historial") return enviarHistorial(res, url, trader);
      if (ruta === "/api/calibracion") return await enviarCalibracion(res, trader);
      if (ruta === "/api/eventos") return abrirSSE(req, res, trader);
      return await servirEstatico(res, ruta);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Error interno: " + (e as Error).message);
    }
  });

  return {
    escuchar() {
      servidor.listen(config.servidor.puerto, () => {
        console.log(
          `\n  Dashboard:  http://localhost:${config.servidor.puerto}\n` +
            `  Modelo:     ${config.modelo}\n` +
            `  Venue:      ${config.mercado.venue} (${config.mercado.par})\n` +
            `  Dry-run:    ${config.cadena.dryRun ? "sí (fills simulados)" : "no (ÓRDENES REALES)"}\n`,
        );
      });
    },
    cerrar() {
      servidor.close();
    },
  };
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
  const relativo = ruta === "/" ? "index.html" : ruta.replace(/^\//, "");
  // Previene path traversal.
  const destino = normalize(join(DIR_WEB, relativo));
  if (!destino.startsWith(DIR_WEB)) {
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
