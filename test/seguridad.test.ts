import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { cargarConfig, type Config } from "../src/config/index.js";
import { redactar } from "../src/seguridad/redactar.js";
import {
  evaluarGuardias,
  esColab,
  FRASE_MODO_REAL,
} from "../src/seguridad/guardias.js";
import { dentroDe, hostPermitido } from "../src/servidor/servidor.js";
import {
  BotTelegram,
  ejecutarComando,
  mensajeAutorizado,
} from "../src/telegram/bot.js";
import type { Trader } from "../src/loop/trader.js";

const TOKEN = "123456789:AAH_abcdefghijklmnopqrstuvwxyz012345"; // escaner:permitir (falso, de prueba)
const CLAVE_EVM = "0x" + "ab".repeat(32);

/** Config por defecto (dry-run, mock) con modificaciones puntuales. */
function config(cambios: (c: Config) => void = () => {}): Config {
  const c = structuredClone(cargarConfig());
  cambios(c);
  return c;
}
const modoReal = (c: Config) => {
  c.cadena.privateKey = CLAVE_EVM;
  c.cadena.dryRun = false;
};

// ---------------------------------------------------------------- redactar

test("redactar: oculta el valor de las variables secretas del entorno", () => {
  const env = { TYPESAFE_API_KEY: "clave-super-secreta-123" };
  const out = redactar("fallo con clave-super-secreta-123 en la cabecera", env);
  assert.ok(!out.includes("clave-super-secreta-123"));
  assert.ok(out.includes("[REDACTADO]"));
});

test("redactar: oculta tokens de Telegram, claves EVM y Bearer sin necesitar el entorno", () => {
  const out = redactar(`tok=${TOKEN} pk=${CLAVE_EVM} h: Bearer abcdefghijklmnop1234567890`, {});
  assert.ok(!out.includes(TOKEN));
  assert.ok(!out.includes(CLAVE_EVM));
  assert.ok(!out.includes("abcdefghijklmnop1234567890"));
});

test("redactar: no toca texto normal", () => {
  assert.equal(redactar("PnL +1.23 USD, 42 bloques", {}), "PnL +1.23 USD, 42 bloques");
});

// ---------------------------------------------------------------- guardias

test("guardias: la configuración por defecto (dry-run) arranca sin errores", () => {
  assert.deepEqual(evaluarGuardias(config(), {}).errores, []);
});

test("guardias: rechaza una JEV_BASE_URL que enviaría la clave a otro host", () => {
  const r = evaluarGuardias(config((c) => (c.jev.baseUrl = "https://api.typesafe.ai.evil.com/v1")), {});
  assert.ok(r.errores.some((e) => e.includes("lista blanca")));
});

test("guardias: rechaza JEV_BASE_URL sin https", () => {
  const r = evaluarGuardias(config((c) => (c.jev.baseUrl = "http://api.typesafe.ai/v1")), {});
  assert.ok(r.errores.some((e) => e.includes("https")));
});

test("guardias: rechaza credenciales embebidas en la URL de la API", () => {
  const r = evaluarGuardias(config((c) => (c.jev.baseUrl = "https://usuario:clave@api.typesafe.ai/v1")), {});
  assert.ok(r.errores.some((e) => e.includes("credenciales")));
});

test("guardias: RPC http solo se admite en localhost", () => {
  assert.ok(evaluarGuardias(config((c) => (c.cadena.rpcUrl = "http://rpc.example.com")), {}).errores.length > 0);
  assert.deepEqual(evaluarGuardias(config((c) => (c.cadena.rpcUrl = "http://127.0.0.1:8545")), {}).errores, []);
});

test("guardias: PRIVATE_KEY sin la frase MODO_REAL bloquea el arranque", () => {
  const r = evaluarGuardias(config(modoReal), {});
  assert.ok(r.errores.some((e) => e.includes("MODO_REAL")));
});

test("guardias: PRIVATE_KEY nunca se permite en Colab, ni con la frase", () => {
  const env = { MODO_REAL: FRASE_MODO_REAL, COLAB_RELEASE_TAG: "release-colab-20260101" };
  assert.ok(esColab(env));
  const r = evaluarGuardias(config(modoReal), env);
  assert.ok(r.errores.some((e) => e.includes("Colab")));
});

test("guardias: modo real con frase y límites razonables en local es válido", () => {
  const r = evaluarGuardias(config(modoReal), { MODO_REAL: FRASE_MODO_REAL });
  assert.deepEqual(r.errores, []);
});

test("guardias: modo real exige límites de pérdida acotados", () => {
  const r = evaluarGuardias(
    config((c) => {
      modoReal(c);
      c.riesgo.perdidaDiariaMaxUsd = 1_000_000;
    }),
    { MODO_REAL: FRASE_MODO_REAL },
  );
  assert.ok(r.errores.some((e) => e.includes("PERDIDA_DIARIA_MAX_USD")));
});

test("guardias: token de Telegram sin lista de usuarios = bot abierto = error", () => {
  const r = evaluarGuardias(config((c) => (c.telegram.token = TOKEN)), {});
  assert.ok(r.errores.some((e) => e.includes("TELEGRAM_CHAT_IDS")));
});

test("guardias: Telegram solo admite IDs de usuario positivos (no grupos)", () => {
  const r = evaluarGuardias(
    config((c) => {
      c.telegram.token = TOKEN;
      c.telegram.chatIds = [-100123456789];
    }),
    {},
  );
  assert.ok(r.errores.some((e) => e.includes("positivos")));
  const nan = evaluarGuardias(
    config((c) => {
      c.telegram.token = TOKEN;
      c.telegram.chatIds = [Number("abc")];
    }),
    {},
  );
  assert.ok(nan.errores.length > 0);
});

test("guardias: panel fuera de localhost avisa (y en modo real bloquea)", () => {
  const aviso = evaluarGuardias(config((c) => (c.servidor.host = "0.0.0.0")), {});
  assert.ok(aviso.avisos.some((a) => a.includes("sin autenticación")));
  const real = evaluarGuardias(
    config((c) => {
      modoReal(c);
      c.servidor.host = "0.0.0.0";
    }),
    { MODO_REAL: FRASE_MODO_REAL },
  );
  assert.ok(real.errores.some((e) => e.includes("127.0.0.1")));
});

// ---------------------------------------------------------------- servidor

test("servidor: hostPermitido bloquea hosts ajenos (DNS rebinding)", () => {
  assert.equal(hostPermitido("localhost:8787", 8787), true);
  assert.equal(hostPermitido("127.0.0.1:8787", 8787), true);
  assert.equal(hostPermitido("evil.com:8787", 8787), false);
  assert.equal(hostPermitido("localhost.evil.com:8787", 8787), false);
  assert.equal(hostPermitido(undefined, 8787), false);
});

test("servidor: dentroDe no se deja engañar por directorios hermanos", () => {
  const web = resolve("/app/web");
  assert.equal(dentroDe(web, resolve("/app/web/index.html")), true);
  assert.equal(dentroDe(web, resolve("/app/web2/secreto.txt")), false);
  assert.equal(dentroDe(web, resolve("/app/.env")), false);
  assert.equal(dentroDe(web, resolve("/app/web/../.env")), false);
});

// ---------------------------------------------------------------- telegram

function trederFalso(dryRun = true) {
  const llamadas: string[] = [];
  const t = {
    resumen: {
      corriendo: true,
      pausado: false,
      motivoParada: "",
      dryRun,
      inventario: 3,
      equityUsd: 1000,
      pnlDiarioUsd: 1.5,
      nivelRespaldo: "NORMAL",
      totales: { bloques: 10, fills: 2, pnlUsd: 1.5, pnlPct: 0.15 },
    },
    pausar: async (m: string) => void llamadas.push(`pausar:${m}`),
    reanudar: () => void llamadas.push("reanudar"),
    parar: async (m: string) => void llamadas.push(`parar:${m}`),
  } as unknown as Trader;
  return { t, llamadas };
}

const msg = (id: number, text: string, extra: Partial<{ date: number; type: string; chatId: number }> = {}) => ({
  date: extra.date ?? Math.floor(Date.now() / 1000),
  text,
  from: { id },
  chat: { id: extra.chatId ?? id, type: extra.type ?? "private" },
});

test("telegram: solo usuarios de la lista, en privado y con chat.id == from.id", () => {
  assert.equal(mensajeAutorizado(msg(111, "/estado"), [111]), true);
  assert.equal(mensajeAutorizado(msg(222, "/estado"), [111]), false);
  assert.equal(mensajeAutorizado(msg(111, "/estado", { type: "group", chatId: -5 }), [111]), false);
  assert.equal(mensajeAutorizado(msg(111, "/estado", { chatId: 999 }), [111]), false);
});

test("telegram: /reanudar está desactivado en modo real", async () => {
  const { t, llamadas } = trederFalso(false);
  const r = await ejecutarComando("/reanudar", t);
  assert.ok(r.includes("Con dinero real"));
  assert.ok(!llamadas.includes("reanudar"));
});

test("telegram: /reanudar funciona en dry-run; /pausa y /parar actúan", async () => {
  const { t, llamadas } = trederFalso(true);
  await ejecutarComando("/reanudar", t);
  await ejecutarComando("/pausa", t);
  await ejecutarComando("/parar@mi_bot", t);
  assert.deepEqual(llamadas, ["reanudar", "pausar:Telegram", "parar:Telegram"]);
});

test("telegram: no existe ningún comando para operar ni cambiar límites", async () => {
  const { t, llamadas } = trederFalso(true);
  for (const c of ["/comprar 100", "/vender", "/limite 99999", "/set PRIVATE_KEY x", "/env", "/config"]) {
    const r = await ejecutarComando(c, t);
    assert.ok(r.includes("No conozco ese comando"), c);
  }
  assert.deepEqual(llamadas, []);
});

function botDePrueba(ahoraMs = Date.now()) {
  const { t, llamadas } = trederFalso(true);
  const enviados: { metodo: string; cuerpo: Record<string, unknown> }[] = [];
  const bot = new BotTelegram({
    token: TOKEN,
    chatIds: [111],
    trader: t,
    ahora: () => ahoraMs,
    fetchImpl: async (url, init) => {
      enviados.push({
        metodo: url.split("/").pop() ?? "",
        cuerpo: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify({ ok: true, result: [] }));
    },
  });
  return { bot, llamadas, enviados };
}

test("telegram: un desconocido no ejecuta nada y solo se avisa a los dueños", async () => {
  const { bot, llamadas, enviados } = botDePrueba();
  await bot.manejar(msg(666, "/parar"));
  assert.deepEqual(llamadas, []);
  assert.ok(enviados.length >= 1);
  assert.ok(enviados.every((e) => e.cuerpo.chat_id === 111), "la alerta solo va al dueño");
});

test("telegram: las alertas de intrusos tienen límite de frecuencia", async () => {
  const { bot, enviados } = botDePrueba();
  for (let i = 0; i < 5; i++) await bot.manejar(msg(666, "/parar"));
  assert.equal(enviados.length, 1);
});

test("telegram: un comando antiguo (replay) se descarta", async () => {
  const ahora = Date.now();
  const { bot, llamadas } = botDePrueba(ahora);
  await bot.manejar(msg(111, "/parar", { date: Math.floor(ahora / 1000) - 3600 }));
  assert.deepEqual(llamadas, []);
});

test("telegram: el dueño ejecuta /pausa", async () => {
  const { bot, llamadas } = botDePrueba();
  await bot.manejar(msg(111, "/pausa"));
  assert.deepEqual(llamadas, ["pausar:Telegram"]);
});

test("telegram: el bot no se puede crear sin lista de usuarios", () => {
  const { t } = trederFalso();
  assert.throws(() => new BotTelegram({ token: TOKEN, chatIds: [], trader: t }));
});

// ---------------------------------------------------------------- botones

const boton = (de: number, data: string, extra: Record<string, unknown> = {}) => ({
  id: "cb1",
  from: { id: de },
  data,
  message: { message_id: 7, chat: { id: de, type: "private" } },
  ...extra,
});

test("botones: el menú trae botones y cada botón es un comando válido", async () => {
  const { TECLADO_MENU, COMANDO_BOTON } = await import("../src/telegram/teclados.js");
  const todos = TECLADO_MENU.flat();
  assert.ok(todos.length >= 10);
  for (const b of todos) assert.match(b.comando, COMANDO_BOTON);
  assert.ok(!todos.some((b) => b.comando === "/parar"), "parar desde el menú pide confirmación");
});

test("botones: un desconocido no ejecuta nada al tocar un botón", async () => {
  const { bot, llamadas, enviados } = botDePrueba();
  await bot.manejarBoton(boton(666, "/parar"));
  assert.deepEqual(llamadas, []);
  assert.ok(enviados.some((e) => e.metodo === "answerCallbackQuery"));
});

test("botones: un dato manipulado (no es un comando) se rechaza", async () => {
  const { bot, llamadas, enviados } = botDePrueba();
  await bot.manejarBoton(boton(111, "/parar; rm -rf"));
  await bot.manejarBoton(boton(111, "comprar 100"));
  assert.deepEqual(llamadas, []);
  assert.ok(!enviados.some((e) => e.metodo === "sendMessage" || e.metodo === "editMessageText"));
});

test("botones: el dueño pulsa Pausa y se ejecuta, con su teclado", async () => {
  const { bot, llamadas, enviados } = botDePrueba();
  await bot.manejarBoton(boton(111, "/pausa"));
  assert.deepEqual(llamadas, ["pausar:Telegram"]);
  const env = enviados.find((e) => e.metodo === "sendMessage");
  assert.ok(env?.cuerpo.reply_markup, "la respuesta lleva botones");
});

test("botones: Parar desde el menú solo pide confirmación", async () => {
  const { bot, llamadas, enviados } = botDePrueba();
  await bot.manejarBoton(boton(111, "/confirmar_parar"));
  assert.deepEqual(llamadas, []);
  assert.ok(enviados.some((e) => e.metodo === "editMessageText"));
});

test("guía: índice y secciones", async () => {
  const { t } = trederFalso(true);
  assert.match(await ejecutarComando("/guia", t), /Guía/);
  assert.match(await ejecutarComando("/guia_ia", t), /encender dos en concreto/);
  assert.match(await ejecutarComando("/guia_nada", t), /Guía/);
});
