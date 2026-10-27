import { test } from "node:test";
import assert from "node:assert/strict";
import { MotorRiesgo } from "../src/riesgo/motorRiesgo.js";
import type { Decision, EstadoMercado, Posicion } from "../src/types.js";

const opciones = {
  perdidaDiariaMaxUsd: 50,
  drawdownMax: 0.1,
  spreadMinBps: 3,
  gasMaxPorBloque: 0.05,
  inventarioMax: 1000,
};

function estado(over: Partial<EstadoMercado> = {}): EstadoMercado {
  return {
    bloque: 1,
    ts: Date.now(),
    mid: 100,
    bestBid: 99.9,
    bestAsk: 100.1,
    spreadBps: 20,
    microprecio: 100,
    desequilibrio: 0,
    volRealizadaBps: 5,
    flujoComprador: 0.5,
    inventario: 0,
    ratioInventario: 0,
    drawdown: 0,
    desviacionVwapBps: 0,
    ...over,
  };
}

const posicion: Posicion = {
  lado: "plano",
  tamano: 0,
  precioEntrada: 0,
  pnlNoRealizadoUsd: 0,
};

const cotizar: Decision = {
  accion: "cotizar_ambos",
  tamano: 200,
  motivo: "test",
  kelly: 0,
};

test("sin infracciones deja pasar la decisión", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado(),
    posicion,
    pnlDiarioUsd: 0,
    gasEstimado: 0,
  });
  assert.equal(vetos.length, 0);
  assert.equal(decision.accion, "cotizar_ambos");
});

test("pérdida diaria máxima detiene la operativa", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado(),
    posicion,
    pnlDiarioUsd: -60,
    gasEstimado: 0,
  });
  assert.equal(decision.accion, "mantener");
  assert.ok(vetos[0]?.includes("PÉRDIDA DIARIA"));
});

test("drawdown máximo detiene la operativa", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado({ drawdown: 0.12 }),
    posicion,
    pnlDiarioUsd: 0,
    gasEstimado: 0,
  });
  assert.equal(decision.accion, "mantener");
  assert.ok(vetos[0]?.includes("DRAWDOWN"));
});

test("spread estrecho impide cotizar (gas > edge)", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado({ spreadBps: 2 }),
    posicion,
    pnlDiarioUsd: 0,
    gasEstimado: 0,
  });
  assert.equal(decision.accion, "mantener");
  assert.ok(vetos[0]?.includes("SPREAD"));
});

test("gas por bloque excesivo impide cotizar", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado(),
    posicion,
    pnlDiarioUsd: 0,
    gasEstimado: 0.1,
  });
  assert.equal(decision.accion, "mantener");
  assert.ok(vetos[0]?.includes("GAS"));
});

test("inventario en el límite fuerza el lado reductor", () => {
  const r = new MotorRiesgo(opciones);
  const { decision, vetos } = r.aplicar(cotizar, {
    estado: estado({ inventario: 1000 }),
    posicion,
    pnlDiarioUsd: 0,
    gasEstimado: 0,
  });
  assert.equal(decision.accion, "cotizar_venta");
  assert.ok(vetos[0]?.includes("INVENTARIO"));
});
