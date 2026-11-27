/**
 * Guardias de arranque.
 *
 * Se ejecutan ANTES de crear el modelo, el venue o el servidor. Si alguna falla,
 * el proceso no arranca. Cubren los fallos que en la práctica vacían carteras
 * y cuentas de API:
 *
 *   - Una URL de API manipulada en `.env` que envíe tu clave a otro servidor.
 *   - Pasar a dinero real por accidente (basta con rellenar `PRIVATE_KEY`).
 *   - Una clave de cartera dentro de Google Colab (máquina compartida y efímera).
 *   - Un bot de Telegram sin lista de usuarios autorizados.
 *   - Un panel sin autenticación escuchando en la red.
 */

import type { Config } from "../config/index.js";
import { motivoUrlInvalida } from "../cerebro/proveedores.js";

/** Únicos hosts a los que se permite enviar la clave de la API de Jev. */
export const HOSTS_API_PERMITIDOS: readonly string[] = ["api.typesafe.ai"];

/** Frase exacta que hay que poner en MODO_REAL para operar con dinero real. */
export const FRASE_MODO_REAL = "CONFIRMO_DINERO_REAL";

/** Topes duros para el modo real. Cámbialos en código (revisable), no en `.env`. */
export const LIMITES_MODO_REAL = {
  perdidaDiariaMaxUsd: 200,
  drawdownMax: 0.2,
} as const;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

export interface ResultadoGuardias {
  errores: string[];
  avisos: string[];
}

/** ¿Estamos dentro de Google Colab? */
export function esColab(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.COLAB_RELEASE_TAG !== undefined ||
    env.COLAB_GPU !== undefined ||
    env.COLAB_BACKEND_VERSION !== undefined
  );
}

export function esLoopback(host: string): boolean {
  return LOOPBACK.has(host);
}

function analizarUrl(valor: string): URL | null {
  try {
    return new URL(valor);
  } catch {
    return null;
  }
}

/** Evalúa todas las guardias sin lanzar. Útil para tests y para `aplicarGuardias`. */
export function evaluarGuardias(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
): ResultadoGuardias {
  const errores: string[] = [];
  const avisos: string[] = [];

  // 1. La clave de Jev solo puede viajar a hosts de la lista blanca, por HTTPS.
  const api = analizarUrl(config.jev.baseUrl);
  if (!api) {
    errores.push(`JEV_BASE_URL no es una URL válida.`);
  } else {
    if (api.protocol !== "https:") {
      errores.push(`JEV_BASE_URL debe usar https (la clave viajaría en claro).`);
    }
    if (!HOSTS_API_PERMITIDOS.includes(api.hostname)) {
      errores.push(
        `JEV_BASE_URL apunta a "${api.hostname}", que no está en la lista blanca ` +
          `(${HOSTS_API_PERMITIDOS.join(", ")}). Podría ser un robo de la clave de API.`,
      );
    }
    if (api.username || api.password) {
      errores.push(`JEV_BASE_URL no debe contener credenciales en la URL.`);
    }
  }

  // 2. RPC: solo https/wss (o http en loopback para un nodo local).
  for (const [nombre, valor] of [
    ["RPC_URL", config.cadena.rpcUrl],
    ["READ_RPC_URL", config.cadena.readRpcUrl],
  ] as const) {
    if (!valor) continue;
    const u = analizarUrl(valor);
    if (!u) {
      errores.push(`${nombre} no es una URL válida.`);
      continue;
    }
    const seguro = u.protocol === "https:" || u.protocol === "wss:";
    const localSinCifrar =
      (u.protocol === "http:" || u.protocol === "ws:") && esLoopback(u.hostname);
    if (!seguro && !localSinCifrar) {
      errores.push(`${nombre} debe usar https/wss (o http solo en localhost).`);
    }
  }

  // 2a. Testnet de Binance: claves obligatorias, y NUNCA claves de la red real.
  if (config.mercado.venue === "binance-testnet") {
    const k = config.binance.testnetApiKey;
    const s = config.binance.testnetApiSecret;
    if (!k || !s) {
      errores.push(
        `VENUE=binance-testnet necesita BINANCE_TESTNET_API_KEY y BINANCE_TESTNET_API_SECRET ` +
          `(se generan en testnet.binance.vision, con HMAC-SHA256).`,
      );
    }
    if (env.BINANCE_API_KEY || env.BINANCE_API_SECRET) {
      errores.push(
        `Hay BINANCE_API_KEY/BINANCE_API_SECRET (¿claves de la red REAL?) en el entorno. ` +
          `Este bot solo usa claves del testnet: bórralas del entorno por si acaso.`,
      );
    }
    if (config.mercado.bloqueMs < 500) {
      avisos.push(`BLOQUE_MS=${config.mercado.bloqueMs} es muy rápido para el testnet (límites de peticiones): usa 1000 o más.`);
    }
  }

  // 2d. Cartera espejo: SIEMPRE dinero ficticio, aunque haya una clave privada.
  if (config.mercado.venue === "binance-cartera") {
    if (!config.cartera.saldos) errores.push(`VENUE=binance-cartera necesita CARTERA (p. ej. CARTERA=XRP:2.99,USDT:10).`);
    if (!config.cadena.dryRun) errores.push(`VENUE=binance-cartera es solo con dinero ficticio: vacía PRIVATE_KEY.`);
  }

  // 2c. Comité de IA: proveedor en lista blanca, cuota razonable.
  const ia = config.cerebro;
  for (const c of ia.compatibles) {
    const nombre = c.prefijo;
    const motivo = motivoUrlInvalida(c.url);
    if (motivo) errores.push(`${nombre}_URL: ${motivo}. La clave de IA podría acabar en un servidor ajeno.`);
    if (!c.modelo) errores.push(`${nombre}_URL está definida pero falta ${nombre}_MODELO.`);
  }
  if ((ia.geminiApiKey || ia.openrouterApiKey || ia.compatibles.length > 0) && !(ia.intervaloMin >= 2 && ia.intervaloMin <= 120)) {
    errores.push(`CEREBRO_INTERVALO_MIN debe estar entre 2 y 120 minutos (cuidar la cuota gratuita).`);
  }

  // 2b. Venues de Binance simulados: la comisión simulada debe ser realista.
  if (["binance-paper", "binance-testnet", "binance-cartera"].includes(config.mercado.venue)) {
    const fee = config.mercado.comisionMakerBps;
    if (!(fee >= 0 && fee <= 100)) {
      errores.push(`FEE_MAKER_BPS debe estar entre 0 y 100.`);
    } else if (fee < 5) {
      avisos.push(
        `FEE_MAKER_BPS=${fee} es más bajo que la comisión real de Binance spot (10 bps en VIP 0, ` +
          `7,5 con BNB). Con una comisión irreal la rentabilidad simulada sale inflada.`,
      );
    }
  }

  // 3. Telegram: nunca un bot abierto. Solo IDs de usuario (positivos).
  const tg = config.telegram;
  if (tg.token) {
    if (tg.chatIds.length === 0) {
      errores.push(
        `TELEGRAM_BOT_TOKEN está definido pero TELEGRAM_CHAT_IDS está vacío: ` +
          `cualquiera que encuentre el bot podría darle órdenes.`,
      );
    }
    if (!/^\d{8,10}:[A-Za-z0-9_-]{30,}$/.test(tg.token)) {
      avisos.push(`TELEGRAM_BOT_TOKEN no tiene el formato esperado; revísalo.`);
    }
  }
  for (const id of tg.chatIds) {
    if (!Number.isSafeInteger(id) || id <= 0) {
      errores.push(
        `TELEGRAM_CHAT_IDS solo admite IDs numéricos de usuario (positivos); ` +
          `los grupos y canales (negativos) no están permitidos.`,
      );
      break;
    }
  }

  // 4. Dashboard: escuchar fuera de localhost sin autenticación es un riesgo.
  if (!esLoopback(config.servidor.host)) {
    avisos.push(
      `El dashboard escucha en ${config.servidor.host} sin autenticación. ` +
        `Usa 127.0.0.1 salvo que haya un proxy con control de acceso delante.`,
    );
  }

  // 5. Modo real: barreras explícitas.
  if (!config.cadena.dryRun) {
    if (env.MODO_REAL !== FRASE_MODO_REAL) {
      errores.push(
        `PRIVATE_KEY está definida (modo REAL) pero MODO_REAL no contiene la ` +
          `frase de confirmación. Si no era intencionado, vacía PRIVATE_KEY.`,
      );
    }
    if (esColab(env)) {
      errores.push(
        `PRIVATE_KEY no se permite en Google Colab: la máquina es compartida, ` +
          `efímera y no controlas el entorno. Usa dry-run en Colab.`,
      );
    }
    if (!esLoopback(config.servidor.host)) {
      errores.push(`En modo real el dashboard debe escuchar solo en 127.0.0.1.`);
    }
    const r = config.riesgo;
    if (!(r.perdidaDiariaMaxUsd > 0 && r.perdidaDiariaMaxUsd <= LIMITES_MODO_REAL.perdidaDiariaMaxUsd)) {
      errores.push(
        `PERDIDA_DIARIA_MAX_USD debe estar entre 0 y ${LIMITES_MODO_REAL.perdidaDiariaMaxUsd} en modo real.`,
      );
    }
    if (!(r.drawdownMax > 0 && r.drawdownMax <= LIMITES_MODO_REAL.drawdownMax)) {
      errores.push(`DRAWDOWN_MAX debe estar entre 0 y ${LIMITES_MODO_REAL.drawdownMax} en modo real.`);
    }
    if (tg.token === "" ) {
      avisos.push(`Modo real sin Telegram: no recibirás alertas ni podrás parar el bot a distancia.`);
    }
  }

  return { errores, avisos };
}

/** Ejecuta las guardias; lanza si hay errores. Imprime los avisos. */
export function aplicarGuardias(config: Config, env: NodeJS.ProcessEnv = process.env): void {
  const { errores, avisos } = evaluarGuardias(config, env);
  for (const a of avisos) console.warn(`[seguridad] AVISO: ${a}`);
  if (errores.length > 0) {
    throw new Error(
      `Arranque bloqueado por seguridad:\n` + errores.map((e) => `  - ${e}`).join("\n"),
    );
  }
}
