/**
 * Configuración central del sistema.
 *
 * Toda la parametrización vive aquí y se lee del entorno (`.env`).
 * Este es el punto de escalabilidad: para conectar la API real de Jev o un
 * venue real, sólo hay que rellenar variables de entorno, sin tocar el código.
 */

/** Lee una variable de entorno como string, con valor por defecto. */
function texto(clave: string, def = ""): string {
  const v = process.env[clave];
  return v === undefined || v === "" ? def : v;
}

/** Lee una variable de entorno como número, con valor por defecto. */
function numero(clave: string, def: number): number {
  const v = process.env[clave];
  if (v === undefined || v === "") return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export interface Config {
  modelo: "jev" | "mock";

  jev: {
    apiKey: string;
    baseUrl: string;
    endpoint: string;
    modelo: string;
    timeoutMs: number;
  };

  mercado: {
    venue: string;
    par: string;
    bloqueMs: number;
    horizonteBloques: number;
    /** Comisión maker simulada (bps) en el venue binance-paper. */
    comisionMakerBps: number;
    /** Fuente de datos de Binance: auto (WebSocket si hay), ws o rest. */
    feed: "auto" | "ws" | "rest";
  };

  cadena: {
    rpcUrl: string;
    readRpcUrl: string;
    privateKey: string;
    /** true cuando no hay clave privada: fills simulados. */
    dryRun: boolean;
  };

  estrategia: {
    tamanoOrden: number;
    ticksDentro: number;
    inventarioMax: number;
    asGamma: number;
    asKappa: number;
  };

  riesgo: {
    perdidaDiariaMaxUsd: number;
    drawdownMax: number;
    spreadMinBps: number;
    gasMaxPorBloque: number;
  };

  politica: {
    umbralConfianzaDireccion: number;
    umbralToxicidad: number;
    kellyMax: number;
  };

  servidor: {
    /** Interfaz de escucha. Por defecto solo loopback (el panel no tiene auth). */
    host: string;
    puerto: number;
    dataDir: string;
  };

  seguridad: {
    /** Si este archivo existe, el trader se detiene en el siguiente bloque. */
    archivoKill: string;
  };

  jornada: {
    /** Horario de trabajo en hora local, p. ej. "L-V 08:00-17:00; S 08:00-11:00". Vacío = 24/7. */
    horario: string;
    /** Para pruebas manuales: arrancar aunque se esté fuera de horario. */
    ignorarHorario: boolean;
  };

  /** Comité de IA. Se activa si hay al menos un proveedor configurado. */
  cerebro: {
    geminiApiKey: string;
    geminiModelo: string;
    /** Modelo ligero al que pasar si el principal está saturado. */
    geminiModeloRespaldo: string;
    /**
     * APIs compatibles con OpenAI (OpenRouter, OpenCode Zen, Groq, OpenAI o un
     * servidor local). Hasta cuatro: IA_COMPATIBLE_*, IA_COMPATIBLE2_*, 3 y 4.
     */
    compatibles: { prefijo: string; url: string; apiKey: string; modelo: string }[];
    /** Atajo: OPENROUTER_API_KEY crea un proveedor de OpenRouter con un modelo barato. */
    openrouterApiKey: string;
    openrouterModelo: string;
    intervaloMin: number;
    /** 1 = modo ahorro (una sola consulta corta por revisión). 3-5 = comité completo. */
    analistas: number;
    /** Tope de llamadas a la IA por día (0 = sin tope). */
    maxLlamadasDia: number;
    /** Tope de tokens de respuesta por llamada. */
    maxTokens: number;
    /** Cerebros encendidos al primer arranque: "1", "1,3", "todos", "ninguno". Luego manda /cerebros. */
    activos: string;
  };

  /**
   * Cartera espejo (VENUE=binance-cartera): replica tus saldos reales con dinero
   * FICTICIO y opera cada moneda contra USDT con precios reales de Binance.
   */
  cartera: {
    /** "XRP:2.99,BNB:0.0046,USDT:0.03,..." */
    saldos: string;
    /** Multiplica los saldos (1 = tu cartera tal cual). */
    escala: number;
    /** Monedas con menos valor que esto (USD) no se operan. */
    minUsd: number;
    /** Tamaño objetivo de cada orden en USD (se sube al mínimo de Binance si hace falta). */
    ordenUsd: number;
    /** Saldo FICTICIO mínimo por moneda (y USDT), en USD al precio de arranque. 0 = sin relleno. */
    rellenoUsd: number;
  };

  /** Claves del Spot TESTNET de Binance (dinero ficticio). Nunca claves de la red real. */
  binance: {
    testnetApiKey: string;
    testnetApiSecret: string;
  };

  telegram: {
    token: string;
    /** IDs numéricos de usuario autorizados. Lista vacía ⇒ bot desactivado. */
    chatIds: number[];
    /** Segundos que se agrupan los fills antes de enviarlos en un solo mensaje. */
    agruparSeg: number;
    /** Cada cuántos minutos se envía un resumen (0 = nunca). */
    resumenMin: number;
  };
}

/** Construye la configuración a partir del entorno actual. */
export function cargarConfig(): Config {
  const modelo = texto("MODELO", "mock") === "jev" ? "jev" : "mock";
  const privateKey = texto("PRIVATE_KEY");

  return {
    modelo,
    jev: {
      apiKey: texto("TYPESAFE_API_KEY"),
      baseUrl: texto("JEV_BASE_URL", "https://api.typesafe.ai/v1"),
      endpoint: texto("JEV_ENDPOINT", "/systemone"),
      modelo: texto("JEV_MODELO", "jev-latest"),
      timeoutMs: numero("JEV_TIMEOUT_MS", 250),
    },
    mercado: {
      venue: texto("VENUE", "simulado"),
      par: texto("PAR", "MON-USDC"),
      bloqueMs: numero("BLOQUE_MS", 300),
      horizonteBloques: numero("HORIZONTE_BLOQUES", 100),
      comisionMakerBps: numero("FEE_MAKER_BPS", 10),
      feed: (["ws", "rest"].includes(texto("FEED")) ? texto("FEED") : "auto") as "auto" | "ws" | "rest",
    },
    cadena: {
      rpcUrl: texto("RPC_URL"),
      readRpcUrl: texto("READ_RPC_URL"),
      privateKey,
      dryRun: privateKey === "",
    },
    estrategia: {
      tamanoOrden: numero("TAMANO_ORDEN", 200),
      ticksDentro: numero("TICKS_DENTRO", 1),
      inventarioMax: numero("INVENTARIO_MAX", 1000),
      asGamma: numero("AS_GAMMA", 0.1),
      asKappa: numero("AS_KAPPA", 1.5),
    },
    riesgo: {
      perdidaDiariaMaxUsd: numero("PERDIDA_DIARIA_MAX_USD", 50),
      drawdownMax: numero("DRAWDOWN_MAX", 0.1),
      spreadMinBps: numero("SPREAD_MIN_BPS", 3),
      gasMaxPorBloque: numero("GAS_MAX_POR_BLOQUE", 0.05),
    },
    politica: {
      umbralConfianzaDireccion: numero("UMBRAL_CONFIANZA_DIRECCION", 0.62),
      umbralToxicidad: numero("UMBRAL_TOXICIDAD", 0.7),
      kellyMax: numero("KELLY_MAX", 0.25),
    },
    servidor: {
      host: texto("HOST", "127.0.0.1"),
      puerto: numero("PUERTO", 8787),
      dataDir: texto("DATA_DIR", "./data"),
    },
    seguridad: {
      archivoKill: texto("ARCHIVO_KILL", "./KILL"),
    },
    jornada: {
      horario: texto("HORARIO", "L-V 08:00-17:00; S 08:00-11:00"),
      ignorarHorario: texto("IGNORAR_HORARIO") === "1",
    },
    cerebro: {
      geminiApiKey: texto("GEMINI_API_KEY"),
      geminiModelo: texto("GEMINI_MODELO", "gemini-flash-latest"),
      geminiModeloRespaldo: texto("GEMINI_MODELO_RESPALDO", "gemini-flash-lite-latest"),
      compatibles: ["IA_COMPATIBLE", "IA_COMPATIBLE2", "IA_COMPATIBLE3", "IA_COMPATIBLE4"]
        .map((p) => ({ prefijo: p, url: texto(`${p}_URL`), apiKey: texto(`${p}_KEY`), modelo: texto(`${p}_MODELO`) }))
        .filter((c) => c.url !== ""),
      openrouterApiKey: texto("OPENROUTER_API_KEY"),
      openrouterModelo: texto("OPENROUTER_MODELO", "mistralai/mistral-small-3.2-24b-instruct"),
      intervaloMin: Math.max(5, numero("CEREBRO_INTERVALO_MIN", 30)),
      analistas: Math.min(5, Math.max(1, Math.round(numero("CEREBRO_ANALISTAS", 1)))),
      maxLlamadasDia: Math.max(0, numero("CEREBRO_MAX_LLAMADAS_DIA", 24)),
      maxTokens: Math.min(1500, Math.max(60, numero("CEREBRO_MAX_TOKENS", 120))),
      activos: texto("CEREBROS_ACTIVOS"),
    },
    cartera: {
      saldos: texto("CARTERA"),
      escala: Math.max(0, numero("CARTERA_ESCALA", 1)),
      minUsd: Math.max(0, numero("CARTERA_MIN_USD", 1)),
      ordenUsd: Math.max(1, numero("CARTERA_ORDEN_USD", 11)),
      rellenoUsd: Math.max(0, numero("CARTERA_RELLENO_USD", 0)),
    },
    binance: {
      testnetApiKey: texto("BINANCE_TESTNET_API_KEY"),
      testnetApiSecret: texto("BINANCE_TESTNET_API_SECRET"),
    },
    telegram: {
      token: texto("TELEGRAM_BOT_TOKEN"),
      chatIds: texto("TELEGRAM_CHAT_IDS")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "")
        .map(Number),
      agruparSeg: numero("TELEGRAM_AGRUPAR_S", 30),
      resumenMin: numero("TELEGRAM_RESUMEN_MIN", 60),
    },
  };
}

/**
 * Carga mínima de `.env` sin dependencias externas.
 * Node 20+ soporta `--env-file`, pero cargamos aquí para `tsx`/`start`.
 *
 * Las variables que ya existen en el entorno del proceso mandan. Dentro del
 * archivo, si una clave se repite, vale la ÚLTIMA (así se puede añadir un
 * bloque al final del .env para cambiar algo sin editar lo de arriba).
 */
export async function cargarDotEnv(ruta = ".env"): Promise<void> {
  const { readFile } = await import("node:fs/promises");
  const delArchivo = new Set<string>();
  try {
    const contenido = await readFile(ruta, "utf8");
    for (const linea of contenido.split(/\r?\n/)) {
      const l = linea.trim();
      if (!l || l.startsWith("#")) continue;
      const idx = l.indexOf("=");
      if (idx === -1) continue;
      const clave = l.slice(0, idx).trim();
      let valor = l.slice(idx + 1).trim();
      // Quita comillas envolventes si las hay.
      if (
        (valor.startsWith('"') && valor.endsWith('"')) ||
        (valor.startsWith("'") && valor.endsWith("'"))
      ) {
        valor = valor.slice(1, -1);
      }
      if (process.env[clave] === undefined || delArchivo.has(clave)) {
        process.env[clave] = valor;
        delArchivo.add(clave);
      }
    }
  } catch {
    // Sin `.env`: se usan valores por defecto. No es un error.
  }
}
