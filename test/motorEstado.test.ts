import { test } from "node:test";
import assert from "node:assert/strict";
import { MotorEstado } from "../src/estado/motorEstado.js";
import type { Libro } from "../src/types.js";

function libro(bloque: number, bid: number, ask: number): Libro {
  return {
    bloque,
    ts: Date.now(),
    bids: [
      { precio: bid, tamano: 300 },
      { precio: bid - 0.01, tamano: 200 },
    ],
    asks: [
      { precio: ask, tamano: 100 },
      { precio: ask + 0.01, tamano: 150 },
    ],
  };
}

test("calcula mid y spread en bps", () => {
  const motor = new MotorEstado({ ventana: 50, inventarioMax: 1000 });
  const estado = motor.calcular(libro(1, 100, 100.1), 0, 1000);
  assert.equal(estado.mid, 100.05);
  // spread = (100.1 - 100) / 100.05 * 10000 ~= 9.995 bps
  assert.ok(Math.abs(estado.spreadBps - 9.995) < 0.01);
});

test("desequilibrio positivo cuando hay más volumen comprador", () => {
  const motor = new MotorEstado({ ventana: 50, inventarioMax: 1000 });
  // bids (300+200=500) > asks (100+150=250) => desequilibrio > 0
  const estado = motor.calcular(libro(1, 100, 100.1), 0, 1000);
  assert.ok(estado.desequilibrio > 0);
});

test("ratio de inventario se normaliza y satura en [-1, 1]", () => {
  const motor = new MotorEstado({ ventana: 50, inventarioMax: 1000 });
  const estado = motor.calcular(libro(1, 100, 100.1), 5000, 1000);
  assert.equal(estado.ratioInventario, 1);
});

test("flujo comprador refleja los trades registrados", () => {
  const motor = new MotorEstado({ ventana: 50, inventarioMax: 1000 });
  motor.registrarTrades([
    { ts: Date.now(), precio: 100, tamano: 300, lado: "compra" },
    { ts: Date.now(), precio: 100, tamano: 100, lado: "venta" },
  ]);
  const estado = motor.calcular(libro(1, 100, 100.1), 0, 1000);
  // 300 / 400 = 0.75
  assert.equal(estado.flujoComprador, 0.75);
});

test("drawdown crece al caer el equity desde el pico", () => {
  const motor = new MotorEstado({ ventana: 50, inventarioMax: 1000 });
  motor.calcular(libro(1, 100, 100.1), 0, 1000); // pico = 1000
  const estado = motor.calcular(libro(2, 100, 100.1), 0, 900);
  // (1000 - 900) / 1000 = 0.1
  assert.equal(estado.drawdown, 0.1);
});
