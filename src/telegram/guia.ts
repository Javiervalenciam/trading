/**
 * Guía de uso del bot (/guia): preguntas frecuentes en secciones cortas, cada
 * una con su propio botón para no mandar un muro de texto.
 */

import { LINEA, cursiva, negrita } from "./formato.js";

export interface SeccionGuia {
  id: string;
  titulo: string;
  boton: string;
  texto: string;
}

const s = (id: string, boton: string, titulo: string, lineas: string[]): SeccionGuia => ({
  id,
  boton,
  titulo,
  texto: [negrita(titulo), LINEA, ...lineas].join("\n"),
});

export const SECCIONES_GUIA: readonly SeccionGuia[] = [
  s("empezar", "🚀 Empezar", "🚀 Primeros pasos", [
    `👉 Escribe /menu (o pulsa ${negrita("Menú")} abajo a la izquierda) y toca un botón. No hace falta memorizar comandos.`,
    "",
    `📊 ${negrita("Estado")}: qué está haciendo ahora.`,
    `💰 ${negrita("Balance")}: cuánto lleva ganado o perdido hoy.`,
    `👛 ${negrita("Cartera")}: tus monedas ficticias y si va mejor que no hacer nada.`,
    `💱 ${negrita("Operaciones")}: últimas compras y ventas.`,
    "",
    cursiva("Todo es con dinero ficticio y precios reales de Binance."),
  ]),
  s("ia", "🧠 IA", "🧠 Elegir la inteligencia artificial", [
    `${negrita("¿Cómo enciendo una IA concreta?")}`,
    "Abre /cerebros y toca su botón (✅ encendida, ⛔ apagada). Cada toque la cambia.",
    "También escribiendo: /on_3 enciende la 3, /off_2 apaga la 2.",
    "",
    `${negrita("¿Y si quiero encender dos en concreto?")}`,
    "Toca las dos (o /on_3 y luego /on_5).",
    "Para que queden SOLO esas dos: primero «🔕 Apagar todas» (/ia_off) y después tócalas.",
    "",
    `${negrita("¿Gasta más tener varias encendidas?")}`,
    "No. Se turnan: en cada revisión pregunta a UNA sola. Si falla, prueba con otra.",
    "",
    `${negrita("¿Cuánto gasta?")}`,
    "≈ 300 tokens por consulta, una cada 30 min, máximo 24 al día. Si el mercado no cambió, ni pregunta.",
    "",
    `${negrita("¿Qué puede hacer la IA?")}`,
    "Solo pedir prudencia (operar con la mitad) o pausar. Nunca arriesgar más ni comprar por su cuenta.",
    "",
    cursiva("Tu elección se recuerda aunque el bot se reinicie."),
  ]),
  s("cartera", "👛 Cartera", "👛 La cartera copiada", [
    "El bot copia los saldos de tu Binance real y opera con ellos, pero con DINERO FICTICIO. Tu cuenta real no se toca nunca (el bot ni siquiera tiene claves para hacerlo).",
    "",
    `${negrita("¿Por qué hay monedas que no tengo?")}`,
    "Se añadieron con saldo ficticio para probar más mercados (BTC, SOL, ETH, Anthropic, Google...).",
    "",
    `${negrita("¿Qué significa «frente a no hacer nada»?")}`,
    "Compara tu cartera de ahora con la que tendrías si el bot no hubiera tocado nada. Es la medida real de si aporta.",
    "",
    `${negrita("¿Por qué no vende una moneda?")}`,
    "Binance exige 1-5 USD por orden. Si no hay saldo suficiente, no se puede.",
    "",
    cursiva("Monedas, saldos y tamaño de las órdenes se cambian en el .env del PC."),
  ]),
  s("operar", "💱 Operar", "💱 Cómo opera y por qué espera", [
    "Compra un poco por debajo del precio y vende un poco por encima. Esa diferencia es su ganancia.",
    "",
    `${negrita("¿Por qué pasa mucho rato esperando?")}`,
    "• Si la diferencia entre compra y venta no cubre la comisión (0,10 %), no opera.",
    "• Si el mercado se mueve fuerte o va perdiendo, frena.",
    "• Fuera del horario de trabajo está apagado.",
    "Esperar también es una decisión: evita pérdidas.",
    "",
    `${negrita("¿Cuándo trabaja?")}`,
    "Según el horario del .env (de serie: L-V 8:00-17:00, sábados 8:00-11:00). Al cerrar te manda el balance.",
  ]),
  s("control", "🛑 Pausa", "🛑 Pausar, reanudar y parar", [
    `⏸ ${negrita("Pausa")}: deja de poner órdenes y cancela las que tenía. Se reanuda con ▶️.`,
    `⏹ ${negrita("Parar")}: parada de emergencia, apaga el bot hasta la próxima jornada. Desde el menú pide confirmación.`,
    "",
    `${negrita("¿Puedo cambiar límites o comprar desde aquí?")}`,
    "No, a propósito: si alguien entrara en tu Telegram, solo podría pausar o apagar. Los límites se cambian en el .env del PC.",
    "",
    `${negrita("¿Quién puede usar el bot?")}`,
    "Solo tu cuenta. Si otro lo intenta, te llega un aviso de seguridad.",
  ]),
];

export const GUIA_INDICE = [
  negrita("📖 Guía de JaviBullBot"),
  LINEA,
  "Toca un tema:",
  ...SECCIONES_GUIA.map((x) => `• ${x.titulo}`),
  "",
  cursiva("También puedes escribir /guia_ia, /guia_cartera, /guia_operar, /guia_control o /guia_empezar."),
].join("\n");

export const seccionGuia = (id: string) => SECCIONES_GUIA.find((x) => x.id === id) ?? null;
