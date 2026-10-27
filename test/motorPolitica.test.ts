import { test } from "node:test";
import assert from "node:assert/strict";
import { MotorPolitica } from "../src/politica/motorPolitica.js";
import type { Juicios } from "../src/types.js";

const opciones = {
  umbralConfianzaDireccion: 0.62,
  umbralToxicidad: 0.7,
  kellyMax: 0.25,
  tamanoOrden: 200,
};

function juicios(over: Partial<Juicios> = {}): Juicios {
  return {
    regimen: "reversion",
    regimenProb: 0.55,
    toxicidadFlujo: 0.2,
    entornoCotizacion: 2,
    riesgoSeleccionAdversa: 0.2,
    sesgoDireccional: "neutral",
    probAlza: 0.5,
    calidadEjecucion: 2.5,
    ...over,
  };
}

test("régimen caótico => mantener", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ regimen: "caotico" }));
  assert.equal(d.accion, "mantener");
});

test("entorno pobre => mantener", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ entornoCotizacion: 0.5 }));
  assert.equal(d.accion, "mantener");
});

test("flujo tóxico => ensanchar", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ toxicidadFlujo: 0.8 }));
  assert.equal(d.accion, "ensanchar");
});

test("sesgo alcista con confianza suficiente => cotizar_compra con Kelly", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ sesgoDireccional: "alza", probAlza: 0.7 }));
  assert.equal(d.accion, "cotizar_compra");
  // Kelly = 2*0.7 - 1 = 0.4, topado a 0.25
  assert.equal(d.kelly, 0.25);
  assert.equal(d.tamano, 250);
});

test("Kelly nunca supera el tope configurado", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ sesgoDireccional: "alza", probAlza: 0.99 }));
  assert.ok(d.kelly <= opciones.kellyMax);
});

test("sesgo por debajo del umbral => market making simétrico", () => {
  const p = new MotorPolitica(opciones);
  const d = p.decidir(juicios({ sesgoDireccional: "alza", probAlza: 0.6 }));
  assert.equal(d.accion, "cotizar_ambos");
});
