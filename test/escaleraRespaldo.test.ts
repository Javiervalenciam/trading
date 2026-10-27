import { test } from "node:test";
import assert from "node:assert/strict";
import { EscaleraRespaldo } from "../src/respaldo/escaleraRespaldo.js";

const opciones = {
  fallosParaHeuristica: 2,
  fallosParaDetener: 8,
  fallosFeedParaPausa: 3,
};

test("arranca en NORMAL y permite cotizar", () => {
  const e = new EscaleraRespaldo(opciones);
  assert.equal(e.actual, "NORMAL");
  assert.equal(e.puedeCotizar(), true);
});

test("modelo tardío pasa a TARDIO y no baja de nivel al recuperar", () => {
  const e = new EscaleraRespaldo(opciones);
  e.modeloTardio();
  assert.equal(e.actual, "TARDIO");
  e.exitoModelo();
  assert.equal(e.actual, "NORMAL");
});

test("fallos repetidos escalan a HEURISTICA y luego a DETENIDO", () => {
  const e = new EscaleraRespaldo(opciones);
  e.falloModelo();
  e.falloModelo();
  assert.equal(e.actual, "HEURISTICA");
  assert.equal(e.usarHeuristica(), true);
  for (let i = 0; i < 6; i++) e.falloModelo();
  assert.equal(e.actual, "DETENIDO");
  assert.equal(e.puedeCotizar(), false);
  assert.equal(e.debeAplanar(), true);
});

test("fallos de feed pausan el sistema", () => {
  const e = new EscaleraRespaldo(opciones);
  e.falloFeed();
  e.falloFeed();
  assert.equal(e.actual, "NORMAL");
  e.falloFeed();
  assert.equal(e.actual, "PAUSA");
  assert.equal(e.debeAplanar(), true);
  e.exitoFeed();
  assert.equal(e.actual, "NORMAL");
});

test("reiniciar vuelve a NORMAL desde DETENIDO", () => {
  const e = new EscaleraRespaldo(opciones);
  for (let i = 0; i < 8; i++) e.falloModelo();
  assert.equal(e.actual, "DETENIDO");
  e.reiniciar();
  assert.equal(e.actual, "NORMAL");
});
