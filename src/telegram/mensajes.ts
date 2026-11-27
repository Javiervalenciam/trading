/**
 * Textos del bot de Telegram, pensados para alguien que NO es experto en trading:
 * frases cortas, sin jerga (o explicada), emojis con significado fijo y el mismo
 * diseño en todos los mensajes.
 *
 * Significado fijo de los emojis:
 *   🟢 gana / bien   🔴 pierde / mal   🟡🟠 atención   ⚪ neutro
 *   🛒 compra        💰 venta          📦 monedas guardadas   🧾 comisiones
 *   🧠 inteligencia artificial         🛡️ seguridad           ⏳ esperando
 *
 * Todo dato variable pasa por `esc()` (ver formato.ts).
 */

import type { TraderLike as Trader } from "../loop/trader.js";
import type { Operacion } from "../operaciones/registro.js";
import {
  LINEA,
  barra,
  cantidad,
  cursiva,
  entero,
  esc,
  hora,
  monedaBase,
  negrita,
  num,
  pct,
  pie,
  precio,
  semaforo,
  usd,
  usdPlano,
} from "./formato.js";
import { GUIA_INDICE, seccionGuia } from "./guia.js";

/** Nombre visible del bot en Telegram (el usuario @binandres_bot no cambia). */
export const NOMBRE_BOT = "JaviBullBot";

// ---------------------------------------------------------------- comandos

export interface Comando {
  comando: string;
  descripcion: string;
  grupo: "consultar" | "controlar";
}

/** Lista ÚNICA: alimenta el botón «Menú» de Telegram y /ayuda. */
export const COMANDOS: readonly Comando[] = [
  { comando: "menu", descripcion: "Menú con botones (lo más fácil)", grupo: "consultar" },
  { comando: "estado", descripcion: "Qué está haciendo ahora", grupo: "consultar" },
  { comando: "balance", descripcion: "Cuánto lleva ganado o perdido hoy", grupo: "consultar" },
  { comando: "historial", descripcion: "Resultados de los últimos días", grupo: "consultar" },
  { comando: "operaciones", descripcion: "Últimas compras y ventas", grupo: "consultar" },
  { comando: "ultima", descripcion: "Su última decisión, explicada", grupo: "consultar" },
  { comando: "cartera", descripcion: "Tus monedas (copia ficticia de tu Binance)", grupo: "consultar" },
  { comando: "ia", descripcion: "Qué opina el cerebro de inteligencia artificial", grupo: "consultar" },
  { comando: "cerebros", descripcion: "Elegir qué IA usar, o apagarlas", grupo: "controlar" },
  { comando: "guia", descripcion: "Guía y preguntas frecuentes", grupo: "consultar" },
  { comando: "explicar", descripcion: "Cómo funciona, en palabras sencillas", grupo: "consultar" },
  { comando: "parametros", descripcion: "Su configuración actual", grupo: "consultar" },
  { comando: "pausa", descripcion: "Deja de operar un rato", grupo: "controlar" },
  { comando: "reanudar", descripcion: "Vuelve a operar", grupo: "controlar" },
  { comando: "parar", descripcion: "Parada de emergencia", grupo: "controlar" },
  { comando: "ayuda", descripcion: "Lista de comandos", grupo: "consultar" },
];

export const AYUDA = [
  negrita(`🐂 Comandos de ${NOMBRE_BOT}`),
  LINEA,
  negrita("📊 Consultar"),
  ...COMANDOS.filter((c) => c.grupo === "consultar" && c.comando !== "ayuda").map((c) => `/${c.comando} — ${esc(c.descripcion)}`),
  "",
  negrita("🛑 Controlar"),
  ...COMANDOS.filter((c) => c.grupo === "controlar").map((c) => `/${c.comando} — ${esc(c.descripcion)}`),
  "",
  `🔒 ${cursiva("Por seguridad, desde aquí solo se puede consultar, pausar, parar y elegir la IA. Nunca comprar, vender ni cambiar límites.")}`,
].join("\n");

export const DESCRIPCION_BOT =
  `🐂 ${NOMBRE_BOT} · bot de trading en pruebas.\n\n` +
  "Opera con DINERO FICTICIO usando precios reales de Binance. Te avisa de cada compra y venta, " +
  "te explica sus decisiones con palabras sencillas y al final del día te envía el balance.\n\n" +
  "🔒 Solo responde a su dueño.";
export const DESCRIPCION_CORTA = `🐂 ${NOMBRE_BOT} · trading en pruebas con dinero ficticio · solo responde a su dueño`;

export const MENU = [
  negrita(`🐂 ${NOMBRE_BOT} · menú`),
  LINEA,
  "Toca un botón. ¿Dudas? 📖 Guía.",
].join("\n");

export const CONFIRMAR_PARAR = [
  negrita("⏹ ¿Parar el bot?"),
  "Cancela todas las órdenes y se apaga hasta la próxima jornada.",
  "",
  cursiva("Si solo quieres un descanso, usa ⏸ Pausa."),
].join("\n");

// ---------------------------------------------------------------- traducciones

const ACCIONES: Record<string, { emoji: string; texto: string; corto: string }> = {
  mantener: { emoji: "⏳", texto: "esperando una buena oportunidad", corto: "Esperando" },
  cotizar_compra: { emoji: "🛒", texto: "ofreciendo comprar", corto: "Ofreciendo comprar" },
  cotizar_venta: { emoji: "💰", texto: "ofreciendo vender", corto: "Ofreciendo vender" },
  cotizar_ambos: { emoji: "🔁", texto: "ofreciendo comprar y vender", corto: "Comprar y vender" },
  ensanchar: { emoji: "🌊", texto: "ofreciendo con más margen porque el mercado está movido", corto: "Con más margen" },
  aplanar: { emoji: "📤", texto: "cerrando su posición para quedar a cero", corto: "Cerrando posición" },
};
export const accion = (a: string) => ACCIONES[a] ?? { emoji: "•", texto: a, corto: a };

const SALUD: Record<string, string> = {
  NORMAL: "🟢 todo en orden",
  TARDIO: "🟡 va un poco lento",
  HEURISTICA: "🟠 modo de respaldo (decide con reglas simples)",
  PAUSA: "🟠 sin datos del mercado, esperando",
  DETENIDO: "🔴 detenido por fallos",
};
export const salud = (nivel: string | null) => (nivel ? (SALUD[nivel] ?? esc(nivel)) : "—");

/** Traduce un veto del motor de riesgo a una frase para no expertos. */
export function vetoLlano(veto: string): string {
  const v = veto.toUpperCase();
  if (v.startsWith("SPREAD ESTRECHO")) return "La diferencia entre comprar y vender es demasiado pequeña: no cubriría las comisiones.";
  if (v.startsWith("PÉRDIDA DIARIA")) return "Alcanzó la pérdida máxima permitida por hoy.";
  if (v.startsWith("DRAWDOWN")) return "Ha bajado demasiado desde su mejor momento: frena por seguridad.";
  if (v.startsWith("INVENTARIO EN LÍMITE")) return "Ya guarda el máximo de monedas permitido.";
  if (v.startsWith("GAS ALTO")) return "El coste por operación es demasiado alto ahora.";
  return esc(veto);
}
const vetoCorto = (clave: string) => {
  const c = clave.toUpperCase();
  if (c.startsWith("SPREAD")) return "margen demasiado pequeño";
  if (c.startsWith("PÉRDIDA")) return "pérdida máxima del día";
  if (c.startsWith("DRAWDOWN")) return "bajada desde el máximo";
  if (c.startsWith("INVENTARIO")) return "demasiadas monedas guardadas";
  if (c.startsWith("GAS")) return "coste alto";
  return clave.toLowerCase();
};

const REGIMEN: Record<string, string> = {
  rango: "tranquilo, moviéndose de lado",
  tendencia: "con tendencia clara",
  volatil: "muy movido",
  "volátil": "muy movido",
};

// ---------------------------------------------------------------- mensajes

export interface Contexto {
  par: string;
  ficticio: boolean;
}

/** Línea de una operación ejecutada. */
export function lineaOperacion(o: Operacion, par: string): string {
  const base = monedaBase(o.par ?? par);
  const valor = o.precio * o.tamano;
  return o.lado === "compra"
    ? `🛒 ${negrita("Compró")} ${cantidad(o.tamano)} ${esc(base)} a ${precio(o.precio)} · ≈ ${usdPlano(valor)} · ${hora(o.ts)}`
    : `💰 ${negrita("Vendió")} ${cantidad(o.tamano)} ${esc(base)} a ${precio(o.precio)} · ≈ ${usdPlano(valor)} · ${hora(o.ts)}`;
}

export function mensajeOperaciones(ops: Operacion[], ctx: Contexto, pnlHoy: number, maxLineas = 20): string {
  const visibles = ops.slice(0, maxLineas);
  const resto = ops.length - visibles.length;
  return [
    negrita(
      `💱 ${ops.length === 1 ? "Nueva operación" : `${ops.length} nuevas operaciones`} · ${
        new Set(ops.map((o) => o.par ?? ctx.par)).size > 1 ? "varias monedas" : monedaBase(ops[0]?.par ?? ctx.par)
      }`,
    ),
    LINEA,
    ...visibles.map((o) => lineaOperacion(o, ctx.par)),
    ...(resto > 0 ? [cursiva(`… y ${resto} más (en data/operaciones.jsonl)`)] : []),
    LINEA,
    `${semaforo(pnlHoy)} Resultado de hoy hasta ahora: ${negrita(usd(pnlHoy))}`,
  ].join("\n");
}

export function textoEstado(trader: Trader, ctx: Contexto & { ia?: string; cartera?: boolean }): string {
  const r = trader.resumen;
  const ult = trader.instantanea;
  const titulo = !r.corriendo ? "⏹ Detenido" : r.pausado ? `⏸ En pausa (${r.motivoParada})` : "▶️ Trabajando";
  const a = ult ? accion(ult.decision.accion) : null;
  const mid = ult?.estado.mid ?? 0;
  const base = monedaBase(ctx.par);
  return [
    negrita(titulo),
    LINEA,
    `💬 Ahora mismo: ${a ? negrita(`${a.emoji} ${a.texto}`) : "—"}`,
    `🩺 Salud: ${salud(r.nivelRespaldo)}`,
    ...(ctx.ia ? [`🧠 IA: ${ctx.ia}`] : []),
    "",
    negrita("Hoy, en esta sesión"),
    `${semaforo(r.totales.pnlUsd)} Resultado: ${negrita(usd(r.totales.pnlUsd))}`,
    `🛒 Operaciones: ${entero(r.totales.fills)} · órdenes enviadas: ${entero(r.totales.cotizaciones)}`,
    ctx.cartera
      ? `👛 Tus monedas: /cartera`
      : `📦 Guardado: ${cantidad(r.inventario)} ${esc(base)}${mid && r.inventario ? ` (≈ ${usdPlano(Math.abs(r.inventario) * mid)})` : ""}`,
    "",
    `/ultima para saber por qué · /balance para el detalle`,
    pie(ctx.ficticio),
  ].join("\n");
}

export function explicarUltima(trader: Trader): string {
  const e = trader.instantanea;
  if (!e) return "⏳ Todavía no ha tomado ninguna decisión. Prueba en unos segundos.";
  const a = accion(e.decision.accion);
  const j = e.juicios;
  const lineas = [
    negrita(`🧩 Su última decisión${e.par ? ` · ${monedaBase(e.par)}` : ""} · ${hora(e.ts)}`),
    LINEA,
    `${a.emoji} Decidió: ${negrita(a.texto)}`,
  ];
  if (e.vetos.length > 0) {
    lineas.push("", negrita("🛡️ Por qué no hizo más"), ...e.vetos.map((v) => `• ${vetoLlano(v)}`));
  } else {
    lineas.push(`💡 Motivo: ${cursiva(e.decision.motivo)}`);
  }
  lineas.push(
    "",
    negrita("📍 Cómo ve el mercado"),
    `💲 Precio: ${precio(e.estado.mid)}`,
    `↔️ Diferencia compra-venta: ${num(e.estado.spreadBps / 100, 2)} % ${cursiva("(lo que podría ganar en cada ida y vuelta)")}`,
  );
  if (j) {
    lineas.push(
      `🌊 Mercado: ${esc(REGIMEN[j.regimen] ?? j.regimen)}`,
      `📈 Probabilidad de que suba: ${negrita(`${Math.round(j.probAlza * 100)} %`)}`,
      `⚠️ Riesgo de que alguien mejor informado le gane: ${Math.round(j.riesgoSeleccionAdversa * 100)} %`,
    );
  } else {
    lineas.push(cursiva("El análisis no llegó a tiempo en este segundo: por regla, espera."));
  }
  if (e.orden) {
    const estado =
      e.orden.estado === "revertida"
        ? "no se envió (habría cruzado el precio o era muy pequeña)"
        : e.orden.estado === "perdida"
          ? "falló el envío"
          : "enviada, esperando a que alguien la acepte";
    lineas.push(
      "",
      `${e.orden.lado === "compra" ? "🛒 Oferta de compra" : "💰 Oferta de venta"}: ${cantidad(e.orden.tamano)} a ${precio(e.orden.precio)} → ${esc(estado)}`,
    );
  }
  return lineas.join("\n");
}

export const EXPLICACION = [
  negrita(`🧠 Cómo funciona ${NOMBRE_BOT}`),
  LINEA,
  `Piensa en una ${negrita("casa de cambio")}: compra un poco más barato y vende un poco más caro. Esa pequeña diferencia es su ganancia.`,
  "",
  negrita("Cada segundo hace esto:"),
  `1️⃣ ${negrita("Mira el mercado")} en Binance: precios y quién compra o vende.`,
  `2️⃣ ${negrita("Piensa")}: ¿está tranquilo o agitado? ¿hay riesgo?`,
  `3️⃣ ${negrita("Decide")}: esperar, ofrecer comprar u ofrecer vender.`,
  `4️⃣ ${negrita("Pone su precio")}: compra un poquito por debajo y vende un poquito por encima.`,
  `5️⃣ ${negrita("Pasa el control de seguridad")}: si algo es arriesgado, no lo hace.`,
  `6️⃣ ${negrita("Espera")} a que alguien acepte su precio. Nunca persigue el precio.`,
  "",
  negrita("💰 Cuándo gana"),
  "Cuando compra y después vende más caro.",
  "",
  negrita("💸 Cuándo pierde"),
  "• Si el precio se mueve en su contra mientras guarda monedas.",
  "• Por las comisiones: Binance cobra un 0,10 % en cada operación.",
  "",
  negrita("🛡️ Sus frenos de seguridad"),
  "• Pérdida máxima por día: si la alcanza, para.",
  "• Un límite de monedas que puede guardar.",
  "• No opera si la ganancia posible no cubre las comisiones.",
  "",
  negrita("🧠 La inteligencia artificial"),
  "Si está activa, la IA revisa el mercado cada media hora con una consulta muy corta (y se la salta si nada cambió). Solo puede pedir prudencia (operar con menos dinero o pausar), nunca arriesgar más. Con /cerebros eliges cuál usar o la apagas.",
  "",
  cursiva("Ahora usa dinero ficticio: estamos midiendo si sería rentable antes de arriesgar nada real."),
].join("\n");

export function mensajeResumen(
  trader: Trader,
  ctx: Contexto,
  decisiones: Map<string, number>,
  vetos: Map<string, number>,
  horas: number,
): string {
  const r = trader.resumen;
  const total = [...decisiones.values()].reduce((a, b) => a + b, 0);
  const lineas = [
    negrita(`🕐 Resumen · ${monedaBase(ctx.par)} · ${num(horas, 1)} h trabajando`),
    LINEA,
    `${semaforo(r.totales.pnlUsd)} Resultado: ${negrita(usd(r.totales.pnlUsd))} (${pct(r.totales.pnlPct)})`,
    `🛒 Operaciones: ${entero(r.totales.fills)} · 🧾 Comisiones: ${usdPlano(r.totales.comisionesUsd)}`,
    ...(ctx.par.includes(",") ? [] : [`📦 Guardado: ${cantidad(r.inventario)} ${esc(monedaBase(ctx.par))}`]),
    `🩺 Salud: ${salud(r.nivelRespaldo)}`,
  ];
  if (total > 0) {
    lineas.push("", negrita("¿Qué estuvo haciendo?"));
    for (const [a, n] of [...decisiones].sort((x, y) => y[1] - x[1]).slice(0, 4)) {
      const f = n / total;
      lineas.push(`${accion(a).emoji} ${barra(f)} ${Math.round(f * 100)} % ${esc(accion(a).corto.toLowerCase())}`);
    }
  }
  const frenos = [...vetos].sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (frenos.length > 0) {
    lineas.push("", negrita("🛡️ Lo que más le frenó"), ...frenos.map(([v, n]) => `• ${esc(vetoCorto(v))} (${entero(n)} veces)`));
  }
  lineas.push("", pie(ctx.ficticio));
  return lineas.join("\n");
}

export function mensajeSaludo(ctx: Contexto & { finHoy: Date | null; ia: string }): string {
  const h = new Date().getHours();
  const saludo = h < 12 ? "☀️ ¡Buenos días!" : h < 19 ? "🌤️ ¡Buenas tardes!" : "🌙 ¡Buenas noches!";
  return [
    negrita(`${saludo} ${NOMBRE_BOT} empieza a trabajar 🐂`),
    LINEA,
    ctx.par.includes(",")
      ? `📍 Mercados: ${negrita(ctx.par.split(",").map(monedaBase).join(" · "))} ${cursiva("(tu cartera, con dinero ficticio)")}`
      : `📍 Mercado: ${negrita(monedaBase(ctx.par))} ${cursiva(`(${ctx.par})`)}`,
    ...(ctx.finHoy ? [`⏰ Hoy trabaja hasta las ${negrita(hora(ctx.finHoy))}`] : []),
    `🧠 IA: ${ctx.ia}`,
    "",
    `Te aviso de cada compra y venta, y al cerrar te envío el ${negrita("balance del día")}.`,
    `👇 Toca un botón, o escribe /menu cuando quieras. ¿Dudas? /guia`,
    "",
    pie(ctx.ficticio),
  ].join("\n");
}

const NIVEL_AVISO: Record<string, string> = {
  HEURISTICA: "El análisis falla o va lento: por ahora decide con reglas simples de respaldo.",
  PAUSA: "No llegan datos del mercado: deja de operar hasta que vuelvan.",
  DETENIDO: "Demasiados fallos seguidos: se ha detenido por seguridad.",
};
export const mensajeAvisoSalud = (nuevo: string, anterior: string) =>
  [negrita("⚠️ Atención"), LINEA, esc(NIVEL_AVISO[nuevo] ?? `Cambió de ${anterior} a ${nuevo}.`), "", cursiva("Te aviso cuando se recupere.")].join("\n");

export const mensajeRecuperado = () => `${negrita("✅ Todo vuelve a estar en orden.")} El bot sigue trabajando con normalidad.`;

export function mensajeHistorial(
  dias: { fecha: string; pnlUsd: number; fills: number }[],
): string {
  if (dias.length === 0) {
    return [negrita("📅 Tus últimos días"), LINEA, "Todavía no hay días cerrados.", cursiva("El primer balance llegará al final de la jornada.")].join("\n");
  }
  const total = dias.reduce((s, d) => s + d.pnlUsd, 0);
  const ganadores = dias.filter((d) => d.pnlUsd > 0).length;
  const perdedores = dias.filter((d) => d.pnlUsd < 0).length;
  const NOMBRE = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  return [
    negrita("📅 Tus últimos días"),
    LINEA,
    ...dias
      .slice()
      .reverse()
      .map((d) => {
        const [a, m, dd] = d.fecha.split("-").map(Number);
        const dia = NOMBRE[new Date(a!, m! - 1, dd!).getDay()];
        return `${semaforo(d.pnlUsd)} ${dia} ${String(dd).padStart(2, "0")}/${String(m).padStart(2, "0")}   ${negrita(usd(d.pnlUsd))} · ${entero(d.fills)} operaciones`;
      }),
    LINEA,
    `${semaforo(total)} ${negrita("Acumulado:")} ${negrita(usd(total))}`,
    `🟢 ${ganadores} día(s) ganando · 🔴 ${perdedores} perdiendo`,
  ].join("\n");
}

export interface DatosParametros {
  par: string;
  venue: string;
  tamanoOrden: number;
  inventarioMax: number;
  perdidaDiariaMaxUsd: number;
  spreadMinBps: number;
  comisionBps: number;
  bloqueMs: number;
  horario: string;
  ia: string;
  ficticio: boolean;
}

export function mensajeParametros(p: DatosParametros): string {
  const base = monedaBase(p.par);
  return [
    negrita("⚙️ Configuración actual"),
    LINEA,
    `📍 Mercado: ${negrita(base)} ${cursiva(`(${p.par} · ${p.venue})`)}`,
    `💵 Tamaño de cada orden: ${cantidad(p.tamanoOrden)} ${esc(base)}`,
    `📦 Máximo que puede guardar: ${cantidad(p.inventarioMax)} ${esc(base)}`,
    `🛡️ Pérdida máxima por día: ${usdPlano(p.perdidaDiariaMaxUsd)}`,
    `📏 Margen mínimo para operar: ${num(p.spreadMinBps / 100, 2)} %`,
    `🧾 Comisión por operación: ${num(p.comisionBps / 100, 2)} %`,
    `⏱ Decide cada ${num(p.bloqueMs / 1000, p.bloqueMs % 1000 ? 1 : 0)} s`,
    `🕐 Horario: ${esc(p.horario)}`,
    `🧠 IA: ${p.ia}`,
    "",
    cursiva("Se cambia solo en el archivo .env del PC, nunca desde Telegram."),
    pie(p.ficticio),
  ].join("\n");
}

// ---------------------------------------------------------------- inteligencia artificial

const MODO_IA: Record<string, { emoji: string; titulo: string; efecto: string }> = {
  normal: { emoji: "🟢", titulo: "Todo normal", efecto: "El bot opera con su tamaño habitual." },
  prudente: { emoji: "🟡", titulo: "Prudencia", efecto: "El bot opera con la MITAD de tamaño." },
  pausar: { emoji: "🔴", titulo: "Pausa", efecto: "El bot no pone órdenes hasta la próxima revisión." },
};
const SESGO_IA: Record<string, string> = { alcista: "📈 cree que subirá", bajista: "📉 cree que bajará", neutral: "↔️ sin dirección clara" };
const EMOJI_ANALISTA: Record<string, string> = { tendencia: "📈", riesgo: "🛡️", flujo: "🌊", volatilidad: "🌪️", rentabilidad: "💹" };
const NOMBRE_ANALISTA: Record<string, string> = {
  tendencia: "Tendencia",
  riesgo: "Riesgo",
  flujo: "Flujo de órdenes",
  volatilidad: "Volatilidad",
  rentabilidad: "Rentabilidad",
};

export interface DatosIA {
  modo: string;
  sesgo: string;
  ts: number;
  opiniones: { analista: string; proveedor: string; postura: string; confianza: number; razon: string }[];
}

export function iaCorto(d: DatosIA | null, activos: number): string {
  if (activos === 0) return "desactivada";
  if (!d) return `activa (${activos} cerebro${activos === 1 ? "" : "s"}), primera revisión en unos minutos`;
  const m = MODO_IA[d.modo] ?? MODO_IA.normal!;
  return `${m.emoji} ${m.titulo.toLowerCase()} (revisó a las ${hora(d.ts)})`;
}

export function mensajeIA(d: DatosIA | null, proveedores: string[], intervaloMin: number): string {
  const cabecera = [negrita("🧠 Cerebro de inteligencia artificial"), LINEA];
  if (proveedores.length === 0) {
    return [...cabecera, "Está desactivada.", cursiva("Se activa poniendo una clave de IA en el .env del PC.")].join("\n");
  }
  const pieIA = [
    "",
    `🤖 Cerebros: ${esc(proveedores.join(" · "))}`,
    `🔁 Revisa cada ${entero(intervaloMin)} min`,
    cursiva("La IA solo puede pedir prudencia o pausa. Nunca arriesgar más ni operar por su cuenta."),
  ];
  if (!d) return [...cabecera, "⏳ Aún no ha hecho su primera revisión.", ...pieIA].join("\n");
  const m = MODO_IA[d.modo] ?? MODO_IA.normal!;
  return [
    ...cabecera,
    `${m.emoji} ${negrita(`Decisión del comité: ${m.titulo}`)}`,
    esc(m.efecto),
    `Opinión sobre el precio: ${esc(SESGO_IA[d.sesgo] ?? d.sesgo)}`,
    "",
    negrita(`Qué dijo cada analista (${hora(d.ts)})`),
    ...d.opiniones.map((o) => {
      const mo = MODO_IA[o.postura] ?? MODO_IA.normal!;
      return `${EMOJI_ANALISTA[o.analista] ?? "•"} ${negrita(NOMBRE_ANALISTA[o.analista] ?? o.analista)}: ${mo.emoji} ${esc(mo.titulo.toLowerCase())} · seguridad ${barra(o.confianza, 5)}\n   ${cursiva(o.razon)}`;
    }),
    ...pieIA,
  ].join("\n");
}

export function mensajeCambioIA(d: DatosIA | null, anterior: string, motivo: "cambio" | "caducada"): string {
  if (motivo === "caducada" || !d) {
    return [
      negrita("🧠 La IA no responde"),
      `Vuelve al modo normal (antes: ${esc(MODO_IA[anterior]?.titulo.toLowerCase() ?? anterior)}).`,
      cursiva("El bot sigue con sus reglas y frenos de siempre. Puede ser falta de cuota gratuita o de conexión."),
    ].join("\n");
  }
  const m = MODO_IA[d.modo] ?? MODO_IA.normal!;
  const principal = [...d.opiniones].sort((a, b) => b.confianza - a.confianza)[0];
  return [
    negrita(`🧠 La IA cambia de opinión: ${m.emoji} ${m.titulo}`),
    LINEA,
    esc(m.efecto),
    ...(principal ? ["", `💬 ${cursiva(principal.razon)}`] : []),
    "",
    `/ia para ver la opinión de cada analista`,
  ].join("\n");
}

// ---------------------------------------------------------------- selector de cerebros

export interface FilaCerebro {
  n: number;
  nombre: string;
  encendido: boolean;
  llamadas: number;
  tokens: number;
}

export interface ControlCerebros {
  lista(): FilaCerebro[];
  fijar(n: number, encendido: boolean): Promise<string | null>;
  todos(encendido: boolean): Promise<void>;
  /** Consumo del día: llamadas hechas, revisiones ahorradas y tope diario. */
  hoy?(): { llamadas: number; ahorradas: number; max: number; intervaloMin: number };
}

export function mensajeCerebros(c: ControlCerebros): string {
  const filas = c.lista();
  if (filas.length === 0) {
    return [negrita("🧠 Cerebros de IA"), LINEA, "No hay ninguno configurado.", cursiva("Se añaden con una clave de IA en el .env del PC.")].join("\n");
  }
  const on = filas.filter((f) => f.encendido).length;
  const h = c.hoy?.();
  return [
    negrita("🧠 Cerebros de IA"),
    LINEA,
    ...filas.map(
      (f) =>
        `${f.encendido ? "✅" : "⛔"} ${negrita(`${f.n}.`)} <code>${esc(f.nombre)}</code>\n` +
        `   ${f.encendido ? `apagar: /off_${f.n}` : `encender: /on_${f.n}`} · ${entero(f.llamadas)} consultas · ${entero(f.tokens)} tokens`,
    ),
    "",
    on === 0
      ? "🔕 IA apagada: el bot opera solo con sus reglas (cero tokens)."
      : `🔌 Encendidos: ${on} · se turnan, ${negrita("una sola consulta")} por revisión.`,
    ...(h
      ? [
          `📊 Hoy: ${entero(h.llamadas)}${h.max ? ` de ${entero(h.max)}` : ""} consultas · ${entero(h.ahorradas)} ahorradas (mercado sin cambios) · cada ${entero(h.intervaloMin)} min`,
        ]
      : []),
    "",
    `👇 Toca un cerebro para encenderlo o apagarlo.`,
    cursiva("Encender más cerebros NO gasta más: se turnan, una consulta por revisión."),
  ].join("\n");
}

// ---------------------------------------------------------------- cartera

export interface FilaCartera {
  moneda: string;
  inicial: number;
  actual: number;
  precio: number;
  operando: boolean;
}

export function mensajeCartera(d: {
  filas: FilaCartera[];
  valorInicial: number;
  valorActual: number;
  valorSiNoHiciera: number;
  comisionesUsd: number;
  sinSaldo: number;
  escala: number;
  omitidas: { moneda: string; motivo: string }[];
}): string {
  const dif = d.valorActual - d.valorSiNoHiciera;
  const filas = [...d.filas].sort((a, b) => b.actual * b.precio - a.actual * a.precio);
  return [
    negrita("👛 Tu cartera (copia con dinero ficticio)"),
    LINEA,
    ...filas.map((f) => {
      const cambio = f.actual - f.inicial;
      const delta = Math.abs(cambio) > f.inicial * 1e-9 + 1e-12 ? ` ${cambio > 0 ? "🟢 +" : "🔴 "}${cantidad(cambio)}` : "";
      return `${f.operando ? "▶️" : "💤"} ${negrita(esc(f.moneda))}: ${cantidad(f.actual)}${delta} · ≈ ${usdPlano(f.actual * f.precio)}`;
    }),
    LINEA,
    `💼 Valor ahora: ${negrita(usdPlano(d.valorActual))} ${cursiva(`(al empezar: ${usdPlano(d.valorInicial)})`)}`,
    `${semaforo(dif)} Frente a no hacer nada: ${negrita(usd(dif))}`,
    `🧾 Comisiones pagadas: ${usdPlano(d.comisionesUsd)}`,
    ...(d.sinSaldo > 0 ? [`🪫 Órdenes recortadas por falta de saldo: ${entero(d.sinSaldo)}`] : []),
    ...(d.omitidas.length > 0
      ? ["", negrita("💤 No se operan"), ...d.omitidas.map((o) => `• ${esc(o.moneda)}: ${esc(o.motivo)}`)]
      : []),
    "",
    cursiva(
      d.escala === 1
        ? "Mismos saldos que tu Binance real. Binance exige 1-5 USD por orden: con saldos pequeños hay monedas que no se pueden vender."
        : `Saldos de tu Binance ×${num(d.escala, 2)} (CARTERA_ESCALA).`,
    ),
    pie(true),
  ].join("\n");
}

// ---------------------------------------------------------------- comandos

export interface ExtrasComando {
  /** Par del mercado (para los textos). */
  par?: string;
  /** Últimas operaciones ejecutadas (para /operaciones). */
  operaciones?: (n: number) => Operacion[];
  /** Texto del balance del día en curso (para /balance). */
  balanceHoy?: () => Promise<string>;
  /** Texto con los balances de días anteriores (para /historial). */
  historial?: () => Promise<string>;
  /** Parámetros no secretos (para /parametros). */
  parametros?: () => string;
  /** Opinión del comité de IA (para /ia) y su estado en una línea. */
  ia?: () => string;
  iaCorto?: () => string;
  /** Menú para encender/apagar cerebros de IA (/cerebros, /on_N, /off_N). */
  cerebros?: ControlCerebros;
  /** Texto de la cartera espejo (/cartera). Solo en VENUE=binance-cartera. */
  cartera?: () => string;
}

/** Ejecuta un comando y devuelve la respuesta (HTML). Pura respecto a Telegram (testeable). */
export async function ejecutarComando(texto: string, trader: Trader, extras: ExtrasComando = {}): Promise<string> {
  const comando = texto.trim().split(/\s+/)[0]?.toLowerCase().split("@")[0] ?? "";
  const r = trader.resumen;
  const par = extras.par ?? "";
  const ficticio = r.dryRun;

  switch (comando) {
    case "/start":
    case "/menu":
      return MENU;

    case "/ayuda":
      return AYUDA;

    case "/guia":
      return GUIA_INDICE;

    case "/confirmar_parar":
      return CONFIRMAR_PARAR;

    case "/estado":
      return textoEstado(trader, { par, ficticio, ia: extras.iaCorto?.(), cartera: !!extras.cartera });

    case "/balance":
      return (await extras.balanceHoy?.()) ?? "El balance diario no está disponible.";

    case "/historial":
      return (await extras.historial?.()) ?? "No hay historial disponible.";

    case "/ultima":
      return explicarUltima(trader);

    case "/ia":
      return extras.ia?.() ?? [negrita("🧠 Inteligencia artificial"), LINEA, "Está desactivada.", cursiva("Se activa poniendo una clave de IA en el .env del PC.")].join("\n");

    case "/cartera":
      return (
        extras.cartera?.() ??
        [
          negrita("👛 Cartera"),
          LINEA,
          "El bot está operando un solo mercado.",
          cursiva("Para copiar tu cartera: VENUE=binance-cartera y CARTERA=... en el .env."),
        ].join("\n")
      );

    case "/cerebros":
      return extras.cerebros ? mensajeCerebros(extras.cerebros) : "🧠 No hay cerebros de IA configurados.";

    case "/ia_on":
    case "/ia_off":
      if (!extras.cerebros) return "🧠 No hay cerebros de IA configurados.";
      await extras.cerebros.todos(comando === "/ia_on");
      return `${comando === "/ia_on" ? "✅ Todas las IA encendidas." : "🔕 IA apagada: cero consumo de tokens."}\n\n${mensajeCerebros(extras.cerebros)}`;

    case "/explicar":
      return EXPLICACION;

    case "/parametros":
      return extras.parametros?.() ?? "Parámetros no disponibles.";

    case "/operaciones": {
      const ops = extras.operaciones?.(10) ?? [];
      if (ops.length === 0) return [negrita("💱 Operaciones"), LINEA, "Todavía no hay compras ni ventas hoy.", cursiva("Te aviso en cuanto haga la primera.")].join("\n");
      return [negrita(`💱 Últimas ${ops.length} operaciones`), LINEA, ...ops.slice().reverse().map((o) => lineaOperacion(o, par))].join("\n");
    }

    case "/pausa":
      await trader.pausar("Telegram");
      return [negrita("⏸ En pausa"), "No pone órdenes nuevas y canceló las que tenía.", "", "Escribe /reanudar cuando quieras que siga."].join("\n");

    case "/reanudar":
      if (!r.dryRun) return `🔒 ${negrita("Con dinero real")} no se puede reanudar desde Telegram. Hazlo en el PC.`;
      if (!r.corriendo) return "⏹ El bot está detenido. Volverá a arrancar en la próxima jornada (o reinícialo en el PC).";
      trader.reanudar();
      return `${negrita("▶️ Reanudado.")} Vuelve a trabajar.`;

    case "/parar":
      await trader.parar("Telegram");
      return [
        negrita("⏹ Parada de emergencia"),
        "Canceló todas las órdenes y se detuvo.",
        "",
        cursiva("Volverá a arrancar solo en la próxima jornada (o reinícialo en el PC)."),
      ].join("\n");

    default: {
      const g = /^\/guia_([a-z]+)$/.exec(comando);
      if (g) return seccionGuia(g[1]!)?.texto ?? GUIA_INDICE;
      const m = /^\/(on|off)_(\d{1,2})$/.exec(comando);
      if (m && extras.cerebros) {
        const nombre = await extras.cerebros.fijar(Number(m[2]), m[1] === "on");
        if (!nombre) return `🤔 No existe el cerebro ${esc(m[2])}. Mira /cerebros.`;
        return `${m[1] === "on" ? "✅ Encendido" : "⛔ Apagado"}: ${esc(nombre)}\n\n${mensajeCerebros(extras.cerebros)}`;
      }
      return `🤔 No conozco ese comando. Pulsa ${negrita("Menú")} o escribe /ayuda.`;
    }
  }
}
