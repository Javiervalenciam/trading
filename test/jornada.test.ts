import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RegistroJornada,
  calcularBalance,
  dentroDeHorario,
  describirHorario,
  finDeJornada,
  parsearHorario,
  textoBalance,
  type DiaJornada,
} from "../src/operaciones/jornada.js";
import { AYUDA, COMANDOS, EXPLICACION, ejecutarComando, explicarUltima } from "../src/telegram/bot.js";
import type { Trader } from "../src/loop/trader.js";
import type { EventoBloque } from "../src/types.js";

const HORARIO = "L-V 08:00-17:00; S 08:00-11:00";
// 30/11/2026 es lunes; 05/12/2026 sábado; 06/12/2026 domingo.
const fecha = (d: number, h: number, m = 0) => new Date(2026, d >= 30 ? 10 : 11, d, h, m);

// ---------------------------------------------------------------- horario

test("horario: lunes a viernes de 8 a 17 y sábado de 8 a 11", () => {
  const h = parsearHorario(HORARIO);
  assert.equal(dentroDeHorario(fecha(30, 7, 59), h), false);
  assert.equal(dentroDeHorario(fecha(30, 8, 0), h), true);
  assert.equal(dentroDeHorario(fecha(30, 16, 59), h), true);
  assert.equal(dentroDeHorario(fecha(30, 17, 0), h), false);
  assert.equal(dentroDeHorario(fecha(5, 10, 30), h), true); // sábado
  assert.equal(dentroDeHorario(fecha(5, 11, 0), h), false);
  assert.equal(dentroDeHorario(fecha(6, 10, 0), h), false); // domingo
});

test("horario: fin de jornada de hoy y descripción legible", () => {
  const h = parsearHorario(HORARIO);
  assert.equal(finDeJornada(fecha(30, 9), h)?.getHours(), 17);
  assert.equal(finDeJornada(fecha(5, 9), h)?.getHours(), 11);
  assert.equal(finDeJornada(fecha(6, 9), h), null);
  assert.equal(describirHorario(h), "L-V 08:00–17:00 · S 08:00–11:00");
});

test("horario: rechaza formatos inválidos", () => {
  assert.throws(() => parsearHorario("lunes 8-17"));
  assert.throws(() => parsearHorario("L-V 17:00-08:00"));
  assert.throws(() => parsearHorario("L-V 25:00-26:00"));
});

// ---------------------------------------------------------------- balance

const dia = (sesiones: Partial<DiaJornada["sesiones"][string]>[]): DiaJornada => ({
  fecha: "2026-11-30",
  par: "HAEDALUSDT",
  modo: "dinero ficticio, precios reales",
  cerrada: false,
  sesiones: Object.fromEntries(
    sesiones.map((s, i) => [
      String(i),
      {
        inicio: 0, ultimo: 3_600_000, bloques: 0, ordenes: 0, fills: 0, compras: 0, ventas: 0,
        volumenUsd: 0, realizadoUsd: 0, comisionesUsd: 0, pnlUsd: 0, posicionFinal: 0, ...s,
      },
    ]),
  ),
});

test("balance: suma las sesiones del día y desglosa el resultado", () => {
  const b = calcularBalance(
    dia([
      { pnlUsd: -2, realizadoUsd: 1, comisionesUsd: 2.5, fills: 10, compras: 6, ventas: 4, volumenUsd: 1000 },
      { pnlUsd: 3, realizadoUsd: 3.2, comisionesUsd: 0.5, fills: 4, compras: 2, ventas: 2, volumenUsd: 400 },
    ]),
    "horario",
  );
  assert.equal(b.sesiones, 2);
  assert.ok(Math.abs(b.pnlUsd - 1) < 1e-9);
  assert.ok(Math.abs(b.pnlPct - 0.1) < 1e-9);
  assert.equal(b.fills, 14);
  assert.equal(b.compras, 8);
  assert.ok(Math.abs(b.horas - 2) < 1e-9);
  // realizado 4,2 − comisiones 3 + no realizado = 1  ⇒  no realizado = −0,2
  assert.ok(Math.abs(b.noRealizadoUsd - -0.2) < 1e-9);
});

test("balance: el texto está en español y trae el acumulado", () => {
  const b = calcularBalance(dia([{ pnlUsd: -3.42, realizadoUsd: -1.1, comisionesUsd: 2.32, fills: 14 }]), "horario");
  const previo = { ...b, fecha: "2026-11-27", pnlUsd: 5 };
  const t = textoBalance(b, [previo, b]);
  assert.match(t, /Balance del día · lunes 30 de noviembre/);
  assert.match(t, /Hoy perdió 3,42 USD/);
  assert.match(t, /Comisiones pagadas a Binance: −2,32 USD/);
  assert.match(t, /Acumulado:<\/b> <b>\+1,58 USD<\/b> en 2 días/);
  assert.match(t, /1 día\(s\) ganando · 🔴 1 perdiendo/);
});

test("jornada: cierra días anteriores que quedaron abiertos (PC apagado) y guarda el histórico", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jornada-"));
  try {
    await mkdir(join(dir, "jornadas"), { recursive: true });
    await writeFile(join(dir, "jornadas", "2026-11-27.json"), JSON.stringify({ ...dia([{ pnlUsd: 2 }]), fecha: "2026-11-27" }));
    const r = new RegistroJornada(dir, "HAEDALUSDT", "ficticio", () => fecha(30, 9));
    const pendientes = await r.pendientesDeCierre();
    assert.deepEqual(pendientes.map((d) => d.fecha), ["2026-11-27"]);
    const texto = await r.cerrar(pendientes[0]!, "apagado");
    assert.match(texto, /El PC se apagó antes de la hora de cierre/);
    assert.deepEqual(await r.pendientesDeCierre(), [], "ya no queda pendiente");

    // Hoy: dos arranques el mismo día suman sesiones; cerrar dos veces no duplica el día.
    await r.abrir();
    r.observar({
      ts: fecha(30, 10).getTime(),
      totales: { bloques: 5, cotizaciones: 3, fills: 1, pnlRealizadoUsd: 0, comisionesUsd: 0.2, pnlUsd: -0.2 },
      posicion: { lado: "largo", tamano: 7000 },
      fills: [{ lado: "compra", precio: 0.0244, tamano: 7000 }],
    } as unknown as EventoBloque);
    await r.cerrarHoy("horario");
    await r.cerrarHoy("horario");
    const h = await r.historico();
    assert.deepEqual(h.map((b) => b.fecha), ["2026-11-27", "2026-11-30"]);
    assert.equal(h[1]!.compras, 1);
    assert.ok(Math.abs(h[1]!.volumenUsd - 170.8) < 1e-6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- menú

test("menú: comandos válidos para Telegram (minúsculas, ≤ 32) y en español", () => {
  for (const c of COMANDOS) {
    assert.match(c.comando, /^[a-z0-9_]{1,32}$/, c.comando);
    assert.ok(c.descripcion.length >= 3 && c.descripcion.length <= 256);
  }
  for (const c of COMANDOS) if (c.comando !== "ayuda") assert.ok(AYUDA.includes(`/${c.comando}`), c.comando);
  assert.match(EXPLICACION, /Cómo funciona JaviBullBot/);
});

test("menú: /balance, /historial y /parametros usan sus fuentes", async () => {
  const trader = { resumen: { totales: {} } } as unknown as Trader;
  const extras = {
    balanceHoy: async () => "BALANCE X",
    historial: async () => "HISTORIAL Y",
    parametros: () => "PARAMETROS Z",
  };
  assert.equal(await ejecutarComando("/balance", trader, extras), "BALANCE X");
  assert.equal(await ejecutarComando("/historial", trader, extras), "HISTORIAL Y");
  assert.equal(await ejecutarComando("/parametros", trader, extras), "PARAMETROS Z");
});

test("/ultima explica la decisión en lenguaje llano", () => {
  const trader = {
    instantanea: {
      ts: fecha(30, 10).getTime(),
      bloque: 42,
      decision: { accion: "mantener", motivo: "VETO DE RIESGO — Spread insuficiente." },
      vetos: ["SPREAD ESTRECHO: 5.00 bps < 18 bps"],
      estado: { mid: 0.0244, spreadBps: 5 },
      juicios: { regimen: "rango", regimenProb: 0.7, probAlza: 0.55, toxicidadFlujo: 0.2, riesgoSeleccionAdversa: 0.3 },
      orden: null,
    },
  } as unknown as Trader;
  const t = explicarUltima(trader);
  assert.match(t, /Decidió: <b>esperando una buena oportunidad<\/b>/);
  assert.match(t, /La diferencia entre comprar y vender es demasiado pequeña/);
  assert.match(t, /Probabilidad de que suba: <b>55 %<\/b>/);
});
