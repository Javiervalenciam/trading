import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RegistroCalibracion } from "../src/calibracion/registro.js";
import type { EstadoMercado, Juicios } from "../src/types.js";

function estado(mid: number, bloque: number): EstadoMercado {
  return {
    bloque,
    ts: Date.now(),
    mid,
    bestBid: mid - 0.05,
    bestAsk: mid + 0.05,
    spreadBps: 10,
    microprecio: mid,
    desequilibrio: 0,
    volRealizadaBps: 5,
    flujoComprador: 0.5,
    inventario: 0,
    ratioInventario: 0,
    drawdown: 0,
    desviacionVwapBps: 0,
  };
}

function juicios(over: Partial<Juicios> = {}): Juicios {
  return {
    regimen: "tendencial",
    regimenProb: 0.6,
    toxicidadFlujo: 0.2,
    entornoCotizacion: 2,
    riesgoSeleccionAdversa: 0.2,
    sesgoDireccional: "alza",
    probAlza: 0.7,
    calidadEjecucion: 2.5,
    ...over,
  };
}

test("un triple no se escribe hasta cumplir su horizonte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "calib-"));
  try {
    const reg = new RegistroCalibracion(dir, 3);
    reg.encolar({
      ts: Date.now(),
      bloque: 100,
      version: "test",
      origen: "mock",
      estado: estado(100, 100),
      juicios: juicios(),
    });
    assert.equal(reg.pendiente, 1);
    assert.equal(reg.tamano, 0);

    // Bloque anterior al objetivo: no resuelve.
    await reg.resolver(102, 100.5);
    assert.equal(reg.tamano, 0);

    // Horizonte cumplido (100 + 3): resuelve.
    await reg.resolver(103, 101);
    assert.equal(reg.tamano, 1);
    assert.equal(reg.pendiente, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("el análisis calcula métricas de calibración desde el JSONL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "calib-"));
  try {
    const reg = new RegistroCalibracion(dir, 1);
    // Predicción alcista que acierta (sube).
    reg.encolar({
      ts: Date.now(),
      bloque: 1,
      version: "test",
      origen: "mock",
      estado: estado(100, 1),
      juicios: juicios({ probAlza: 0.9 }),
    });
    await reg.resolver(2, 101); // subió => y = 1

    // Predicción alcista que falla (baja).
    reg.encolar({
      ts: Date.now(),
      bloque: 2,
      version: "test",
      origen: "mock",
      estado: estado(100, 2),
      juicios: juicios({ probAlza: 0.8 }),
    });
    await reg.resolver(3, 99); // bajó => y = 0

    const a = await reg.analizar();
    assert.equal(a.muestras, 2);
    assert.ok(a.brier >= 0 && a.brier <= 1);
    assert.ok(a.logLoss > 0);
    assert.ok(a.ece >= 0);
    // Un acierto de dos predicciones alcistas.
    assert.equal(a.aciertoDireccional, 0.5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
