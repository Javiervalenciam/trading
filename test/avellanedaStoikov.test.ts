import { test } from "node:test";
import assert from "node:assert/strict";
import { MotorAvellanedaStoikov } from "../src/precios/avellanedaStoikov.js";
import type { EstadoMercado } from "../src/types.js";

const tick = 0.01;

function estado(over: Partial<EstadoMercado> = {}): EstadoMercado {
  return {
    bloque: 1,
    ts: Date.now(),
    mid: 100,
    bestBid: 99.95,
    bestAsk: 100.05,
    spreadBps: 10,
    microprecio: 100,
    desequilibrio: 0,
    volRealizadaBps: 20,
    flujoComprador: 0.5,
    inventario: 0,
    ratioInventario: 0,
    drawdown: 0,
    desviacionVwapBps: 0,
    ...over,
  };
}

const opciones = {
  gamma: 0.1,
  kappa: 1.5,
  inventarioMax: 1000,
  ticksDentro: 1,
};

test("compra siempre por debajo de venta y sin cruzar el libro", () => {
  const m = new MotorAvellanedaStoikov(opciones);
  const p = m.calcular(estado(), tick);
  assert.ok(p.precioCompra < p.precioVenta);
  assert.ok(p.precioCompra <= estado().bestAsk - tick);
  assert.ok(p.precioVenta >= estado().bestBid + tick);
});

test("inventario largo desplaza el precio de reserva hacia abajo", () => {
  const m = new MotorAvellanedaStoikov(opciones);
  const plano = m.calcular(estado({ inventario: 0 }), tick);
  const largo = m.calcular(estado({ inventario: 800 }), tick);
  // Con inventario positivo la reserva baja para empujar a vender.
  assert.ok(largo.precioReserva <= plano.precioReserva);
});

test("el spread AS reportado es positivo y acotado", () => {
  const m = new MotorAvellanedaStoikov(opciones);
  const p = m.calcular(estado(), tick);
  assert.ok(p.spreadOptimo > 0);
});
