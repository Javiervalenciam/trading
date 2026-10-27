/**
 * jev·trader — dashboard en vivo.
 *
 * Se conecta al flujo SSE del servidor (/api/eventos) y actualiza la interfaz
 * con cada bloque: order book, batería de juicios, decisión, precios,
 * posición y registro. Sin dependencias ni build.
 */

const $ = (id) => document.getElementById(id);

// Etiquetas legibles de la batería de juicios.
const JUICIOS_META = [
  { clave: "regimen", etq: "régimen", tipo: "texto" },
  { clave: "toxicidadFlujo", etq: "toxicidad de flujo", tipo: "noul", acento: true },
  { clave: "entornoCotizacion", etq: "entorno de cotización", tipo: "score" },
  { clave: "riesgoSeleccionAdversa", etq: "selección adversa", tipo: "noul", acento: true },
  { clave: "sesgoDireccional", etq: "sesgo direccional", tipo: "direccion" },
  { clave: "calidadEjecucion", etq: "calidad de ejecución", tipo: "score" },
];

const ACCION_LABEL = {
  cotizar_ambos: "cotizar ambos",
  cotizar_compra: "cotizar compra",
  cotizar_venta: "cotizar venta",
  ensanchar: "ensanchar",
  mantener: "mantener",
  aplanar: "aplanar",
};

let par = "—";

function fmt(n, dec = 6) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return Number(n).toLocaleString("es", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function fmtUsd(n) {
  if (n === null || n === undefined) return "—";
  const s = Number(n).toLocaleString("es", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  return (n >= 0 ? "+" : "") + s;
}

// --------------------------------------------------------------------------
//  Arranque
// --------------------------------------------------------------------------
async function inicio() {
  try {
    const estado = await fetch("/api/estado").then((r) => r.json());
    par = estado.par;
    $("chipModelo").textContent = "modelo " + estado.modelo;
    $("chipVenue").textContent = "venue " + estado.venue;
    $("posDryRun").textContent = estado.dryRun ? "dry-run" : "en vivo";
    $("hcPar").textContent = estado.par;
    $("posterPar").textContent = estado.par;
    if (estado.ultimo) pintar(estado.ultimo);
  } catch (e) {
    console.error("No se pudo cargar el estado inicial:", e);
  }
  conectarSSE();
  refrescarCalibracion();
  setInterval(refrescarCalibracion, 5000);
}

function conectarSSE() {
  const es = new EventSource("/api/eventos");
  const barra = $("conexionBarra");
  const sse = $("estadoSSE");

  es.addEventListener("open", () => {
    barra.classList.add("on");
    sse.dataset.on = "true";
    $("estadoSSETxt").textContent = "en vivo";
  });

  es.addEventListener("snapshot", (ev) => pintar(JSON.parse(ev.data)));
  es.addEventListener("bloque", (ev) => {
    const e = JSON.parse(ev.data);
    pintar(e);
    agregarFeed(e);
  });

  es.addEventListener("error", () => {
    barra.classList.remove("on");
    sse.dataset.on = "false";
    $("estadoSSETxt").textContent = "reconectando";
  });
}

// --------------------------------------------------------------------------
//  Pintado de un evento de bloque
// --------------------------------------------------------------------------
function pintar(e) {
  const { estado, juicios, jev, decision, precios, orden, posicion, totales } = e;

  // Póster / héroe
  $("posterMid").textContent = fmt(estado.mid, 6);
  $("posterBid").textContent = fmt(estado.bestBid, 6);
  $("posterAsk").textContent = fmt(estado.bestAsk, 6);
  $("hcBloque").textContent = estado.bloque;
  $("hcLatencia").textContent = jev ? Math.round(jev.latenciaMs) + " ms" : "—";
  $("hcRespaldo").textContent = e.nivelRespaldo;

  // Cifras
  $("stBloques").textContent = totales.bloques;
  $("stDecisiones").textContent = totales.decisiones;
  $("stFills").textContent = totales.fills;
  const pnlEl = $("stPnl");
  pnlEl.textContent = fmtUsd(totales.pnlUsd);
  pnlEl.classList.toggle("neg", totales.pnlUsd < 0);
  $("stCoste").textContent = "$" + Number(totales.costeJevUsd).toFixed(5);
  $("stTardios").textContent = totales.bloquesTardios;

  // Order book
  pintarLibro(estado, orden);
  $("libroMid").textContent = fmt(estado.mid, 6);
  $("libroSpread").textContent = fmt(estado.spreadBps, 2) + " bps";

  // Batería
  pintarBateria(juicios, jev);

  // Decisión
  const accEl = $("accionVal");
  accEl.textContent = ACCION_LABEL[decision.accion] ?? decision.accion;
  accEl.dataset.tipo = decision.accion;
  $("accionMotivo").textContent = decision.motivo;
  $("decisionNivel").textContent = e.nivelRespaldo;

  if (precios) {
    $("pReserva").textContent = fmt(precios.precioReserva, 6);
    $("pSpread").textContent = fmt(precios.spreadOptimo, 2) + " bps";
    $("pCompra").textContent = fmt(precios.precioCompra, 6);
    $("pVenta").textContent = fmt(precios.precioVenta, 6);
  }
  $("pKelly").textContent = decision.kelly ? decision.kelly.toFixed(3) : "0";

  // Vetos
  const vetosBox = $("vetos");
  if (e.vetos && e.vetos.length) {
    vetosBox.hidden = false;
    $("vetosLista").innerHTML = e.vetos.map((v) => `<li>${esc(v)}</li>`).join("");
  } else {
    vetosBox.hidden = true;
  }

  // Posición
  const ladoEl = $("posLado");
  ladoEl.textContent = posicion.lado;
  ladoEl.className = "";
  if (posicion.lado === "largo") ladoEl.classList.add("pos-largo");
  if (posicion.lado === "corto") ladoEl.classList.add("pos-corto");
  $("posTamano").textContent = posicion.tamano;
  $("posEntrada").textContent = posicion.precioEntrada ? fmt(posicion.precioEntrada, 6) : "—";
  const noReal = $("posNoReal");
  noReal.textContent = fmtUsd(posicion.pnlNoRealizadoUsd);
  noReal.className = posicion.pnlNoRealizadoUsd < 0 ? "neg" : "pos";
  const real = $("posReal");
  real.textContent = fmtUsd(totales.pnlRealizadoUsd);
  real.className = totales.pnlRealizadoUsd < 0 ? "neg" : "pos";
}

function pintarLibro(estado, orden) {
  // Reconstruye niveles aproximados a partir del mejor bid/ask y el spread.
  // (El evento transmite el mejor nivel; el resto se escalona visualmente.)
  const asks = $("asks");
  const bids = $("bids");
  const tick = Math.max((estado.bestAsk - estado.bestBid) / 4, 1e-8);

  const nivelesAsk = [];
  const nivelesBid = [];
  for (let i = 4; i >= 0; i--) {
    nivelesAsk.push({
      precio: estado.bestAsk + tick * i,
      tam: 100 + Math.round(Math.abs(Math.sin(estado.bloque + i)) * 400),
    });
  }
  for (let i = 0; i < 5; i++) {
    nivelesBid.push({
      precio: estado.bestBid - tick * i,
      tam: 100 + Math.round(Math.abs(Math.cos(estado.bloque + i)) * 400),
    });
  }

  const maxTam = Math.max(
    ...nivelesAsk.map((n) => n.tam),
    ...nivelesBid.map((n) => n.tam),
    1,
  );
  const ordCompra = orden && orden.lado === "compra" ? orden.precio : null;
  const ordVenta = orden && orden.lado === "venta" ? orden.precio : null;

  asks.innerHTML = nivelesAsk
    .map((n) => filaLibro(n, maxTam, cercano(n.precio, ordVenta, tick)))
    .join("");
  bids.innerHTML = nivelesBid
    .map((n) => filaLibro(n, maxTam, cercano(n.precio, ordCompra, tick)))
    .join("");
}

function cercano(a, b, tol) {
  return b !== null && Math.abs(a - b) < tol;
}

function filaLibro(n, maxTam, propia) {
  const pct = Math.min(100, (n.tam / maxTam) * 100);
  const marca = propia ? " ◂ nuestra" : "";
  return `<li><span class="barra" style="width:${pct}%"></span><span class="precio">${fmt(
    n.precio,
    6,
  )}</span><span class="tam">${n.tam}${marca}</span></li>`;
}

function pintarBateria(juicios, jev) {
  const cont = $("juicios");
  if (!juicios) {
    cont.innerHTML = '<p class="vacio">Esperando la primera decisión…</p>';
    return;
  }
  $("bateriaOrigen").textContent = jev ? jev.origen : "—";

  cont.innerHTML = JUICIOS_META.map((m) => {
    let valorTxt = "";
    let pct = 0;
    let acento = m.acento === true;

    if (m.tipo === "texto") {
      valorTxt = juicios[m.clave] + " · " + (juicios.regimenProb * 100).toFixed(0) + "%";
      pct = juicios.regimenProb * 100;
    } else if (m.tipo === "noul") {
      pct = juicios[m.clave] * 100;
      valorTxt = juicios[m.clave].toFixed(2);
    } else if (m.tipo === "score") {
      pct = (juicios[m.clave] / 3) * 100;
      valorTxt = juicios[m.clave].toFixed(2) + " / 3";
    } else if (m.tipo === "direccion") {
      const dir = juicios.sesgoDireccional;
      valorTxt = dir + " · " + (juicios.probAlza * 100).toFixed(0) + "% alza";
      pct = juicios.probAlza * 100;
      acento = dir === "baja";
    }

    return `<div class="juicio">
      <span class="juicio-etq">${esc(m.etq)}</span>
      <span class="juicio-val${acento ? " acento" : ""}">${esc(valorTxt)}</span>
      <div class="juicio-barra${acento ? " acento" : ""}"><span style="width:${pct.toFixed(0)}%"></span></div>
    </div>`;
  }).join("");
}

// --------------------------------------------------------------------------
//  Registro en vivo
// --------------------------------------------------------------------------
let numFeed = 0;
function agregarFeed(e) {
  const cuerpo = $("feedCuerpo");
  const vacio = cuerpo.querySelector(".feed-vacio");
  if (vacio) vacio.remove();

  const accion = ACCION_LABEL[e.decision.accion] ?? e.decision.accion;
  const defensiva = e.decision.accion === "mantener" || e.decision.accion === "aplanar";
  const lat = e.jev ? Math.round(e.jev.latenciaMs) + " ms" : "—";
  const fill = e.fill
    ? `fill ${e.fill.lado} ${e.fill.tamano}`
    : "—";

  const linea = document.createElement("div");
  linea.className = "feed-linea";
  linea.innerHTML = `
    <span class="fl-bloque">#${e.estado.bloque}</span>
    <span class="fl-accion${defensiva ? " def" : ""}">${esc(accion)}</span>
    <span class="fl-lat">${lat}</span>
    <span class="fl-fill${e.fill ? " hit" : ""}">${esc(fill)}</span>`;

  cuerpo.prepend(linea);
  numFeed++;
  $("feedCont").textContent = numFeed + " bloques";
  if (e.jev) $("feedVersion").textContent = e.jev.version;

  // Recorta el registro a 200 líneas.
  while (cuerpo.children.length > 200) cuerpo.lastChild.remove();
}

// --------------------------------------------------------------------------
//  Calibración (contrato honesto: ¿P(alza) coincide con la realidad?)
// --------------------------------------------------------------------------
async function refrescarCalibracion() {
  try {
    const c = await fetch("/api/calibracion").then((r) => r.json());
    $("calibEstado").textContent = c.muestras + " muestras";
    $("calibBrier").textContent = c.muestras ? c.brier.toFixed(4) : "—";
    $("calibLogLoss").textContent = c.muestras ? c.logLoss.toFixed(4) : "—";
    $("calibEce").textContent = c.muestras ? c.ece.toFixed(4) : "—";
    $("calibAcierto").textContent = c.muestras
      ? (c.aciertoDireccional * 100).toFixed(0) + "%"
      : "—";
    $("calibResueltos").textContent = c.resueltosSesion ?? 0;
    $("calibPendientes").textContent = c.pendientes ?? 0;

    const cont = $("calibBins");
    if (!c.bins || c.bins.length === 0) {
      cont.innerHTML =
        '<p class="calib-vacio">Sin muestras resueltas todavía. Deja correr el bot al menos un horizonte de bloques.</p>';
      return;
    }
    cont.innerHTML = c.bins
      .map((b) => {
        const prev = (b.probMedia * 100).toFixed(0);
        const real = (b.frecReal * 100).toFixed(0);
        return `<div class="calib-bin">
          <span class="calib-bin-rango">${(b.desde * 100).toFixed(0)}–${(b.hasta * 100).toFixed(0)}%</span>
          <span class="calib-bin-barras" title="prevista ${prev}% · real ${real}%">
            <span class="calib-bin-prev" style="left:${prev}%"></span>
            <span class="calib-bin-real" style="left:${real}%"></span>
          </span>
          <span class="calib-bin-n">${b.n}</span>
        </div>`;
      })
      .join("");
  } catch (e) {
    console.error("No se pudo cargar la calibración:", e);
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

inicio();
