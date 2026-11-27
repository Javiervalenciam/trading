# jev-trader-es

Bot de trading HFT 24/7 construido sobre el modelo **Jev** de TypeSafe (modelo
System One). El sistema separa de forma estricta el **cálculo determinista**
(código) del **juicio probabilístico** (modelo), siguiendo el manual de
`article.md`:

> El código calcula el estado. Jev interpreta el estado. El código aplica la
> política. La ejecución coloca la orden.

Jev no es el sistema de trading: es la capa de decisión dentro de él. Todo lo
computable (mid, spread, imbalance, volatilidad, inventario, drawdown, VWAP,
Avellaneda-Stoikov) vive en código. Jev sólo responde preguntas atómicas de
juicio sobre un estado compacto, y una capa de riesgo dura tiene veto absoluto.

## Arquitectura

Nueve etapas por bloque (`src/loop/trader.ts`):

1. **Feed** — leer el order book y los trades (`src/venue/`).
2. **Estado** — instantánea densa y numérica, determinista (`src/estado/`).
3. **Batería de juicios** — 6 preguntas atómicas a Jev en una sola llamada,
   con la regla de la fecha límite del bloque (`src/jev/`).
4. **Interpretación** — respuestas tipadas a juicios legibles.
5. **Política** — umbrales en código, uno por acción, Kelly fraccionario
   (`src/politica/`).
6. **Precios** — precio de reserva y spread Avellaneda-Stoikov (`src/precios/`).
7. **Riesgo** — vetos duros no negociables, siempre ganan (`src/riesgo/`).
8. **Ejecución** — colocación (o simulación) de la orden post-only.
9. **Calibración** — se encola el triple decisión/probabilidad/resultado y se
   resuelve tras el horizonte (`src/calibracion/`).

Una **escalera de respaldo** (`src/respaldo/`) mantiene el sistema autónomo:
`NORMAL → TARDIO → HEURISTICA → PAUSA → DETENIDO`.

| Capa | Determinista | Delegada a Jev |
| --- | --- | --- |
| Estado, precios, riesgo, política, ejecución | ✅ | ❌ |
| Régimen, toxicidad, entorno, selección adversa, dirección, calidad | ❌ | ✅ |

## Requisitos

- Node.js **20+** (usa `fetch`, `--test` y `--env-file` nativos).

## Instalación

```bash
npm install
cp .env.example .env   # en Windows: copy .env.example .env
```

## Configuración

Toda la parametrización vive en `.env` (ver `.env.example` para el detalle de
cada variable). Las claves principales:

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `MODELO` | `mock` | `jev` (API real) o `mock` (heurística local sin coste). |
| `TYPESAFE_API_KEY` | — | Clave de API de TypeSafe (obligatoria si `MODELO=jev`). |
| `JEV_MODELO` | `jev-latest` | Versión del modelo. **Fíjala**: tus umbrales están calibrados a un modelo. |
| `JEV_TIMEOUT_MS` | `250` | Fecha límite de la decisión dentro del bloque. |
| `VENUE` | `simulado` | Venue de mercado (`simulado` incluido; otros se añaden en `src/venue/`). |
| `PAR` | `MON-USDC` | Par a operar. |
| `BLOQUE_MS` | `300` | Cadencia de bloque (Monad ~300, Solana ~400). |
| `HORIZONTE_BLOQUES` | `100` | Horizonte de la predicción direccional y de la resolución de calibración. |
| `PRIVATE_KEY` | — | Sin valor ⇒ **dry-run** (fills simulados). Con valor ⇒ órdenes reales. |
| `PUERTO` | `8787` | Puerto del dashboard. |

El resto (estrategia, riesgo, política) también se ajusta por entorno sin tocar
el código.

## Uso

```bash
npm run dev        # desarrollo con recarga (tsx watch)
npm start          # ejecución directa (tsx)
npm run typecheck  # comprobación de tipos (tsc --noEmit)
npm test           # batería de pruebas (node --test)
npm run build      # compila a dist/
npm run serve      # ejecuta dist/ con --env-file=.env
```

Con la configuración por defecto (`MODELO=mock`, `VENUE=simulado`,
`PRIVATE_KEY` vacía) el bot arranca en **dry-run** sin coste ni red: genera un
order book sintético, ejecuta el pipeline completo y sirve el dashboard.

Abre el dashboard en **http://localhost:8787**.

> **Seguridad:** el dashboard no incluye autenticación; solo escucha en
> `127.0.0.1` (variable `HOST`). No lo expongas a una red pública sin poner
> delante un proxy con control de acceso. **Lee [SECURITY.md](SECURITY.md)**
> antes de poner claves reales: el arranque se bloquea si la configuración es
> insegura, el modo real exige confirmación explícita y `PRIVATE_KEY` nunca se
> admite en Google Colab.

## Paper trading con precios reales de Binance

`VENUE=binance-paper` + `PAR=HAEDALUSDT` (o el que elijas con
`node scripts/pares-binance.mjs`) usa el order book y los trades **reales** de
Binance por WebSocket público, **sin API key**, con dinero ficticio y comisión
maker simulada (`FEE_MAKER_BPS`, 10 por defecto). Cada operación se guarda en
`data/operaciones.jsonl` y se avisa por Telegram. Ver `.env.example`.

## Spot Testnet de Binance

`VENUE=binance-testnet` coloca órdenes post-only **reales en el testnet** (saldos
ficticios) con firma HMAC-SHA256, y lee los fills de la cuenta. Sirve para
robustecer la ejecución (rechazos, fills parciales, límites, desfase de reloj);
la rentabilidad se mide con `binance-paper`. Necesita claves **del testnet**
(`BINANCE_TESTNET_API_KEY` / `BINANCE_TESTNET_API_SECRET`): ver `.env.example`
y [SECURITY.md](SECURITY.md).

## Cerebro de IA (comité de analistas)

Con `GEMINI_API_KEY` (Google AI Studio, capa gratuita) y/o una API compatible
con OpenAI (`IA_COMPATIBLE_URL`: OpenRouter, Groq o un servidor local como
Hermes u Ollama), tres analistas de IA (tendencia, riesgo y flujo de órdenes)
revisan el mercado cada `CEREBRO_INTERVALO_MIN` minutos. Un juez determinista
consolida sus opiniones. **La IA solo puede reducir riesgo** (operar con la
mitad de tamaño o pausar) y si falla, el bot vuelve a sus reglas. Memoria y
reglas para agentes: [docs/cerebro/MANUAL_TRADER.md](docs/cerebro/MANUAL_TRADER.md)
y [docs/cerebro/AGENTES.md](docs/cerebro/AGENTES.md).

## Control por Telegram y Google Colab

Con `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_IDS` definidos, el bot responde a
`/estado`, `/pnl`, `/pausa`, `/parar` y `/reanudar` (solo en dry-run). Por
Telegram **solo se puede reducir el riesgo**, nunca operar. El cuaderno
`colab/jev_trader_colab.ipynb` lo ejecuta en Colab en dry-run, con los secretos
en Colab Secrets y el código fijado a un commit revisado. Colab no es un VPS:
detalles y límites en [SECURITY.md](SECURITY.md).

## Pasar a Jev real

1. Consigue una clave en https://typesafe.ai y ponla en `TYPESAFE_API_KEY`.
2. `MODELO=jev` en `.env`.
3. Fija `JEV_MODELO` a una versión concreta y déjala anotada: los umbrales de
   política están calibrados a un modelo, y una actualización silenciosa rompe
   el sistema sin avisar.

Si el cliente Jev no puede iniciarse, el sistema cae automáticamente al modelo
mock y lo registra por consola.

## Conectar un venue real

`src/venue/venue.ts` define la interfaz `Venue`. Para conectar Kuru (Monad),
un DEX de Solana o Hyperliquid, implementa esa interfaz y regístrala en
`crearVenue()` (`src/venue/index.ts`). El resto del sistema no cambia.

Dos detalles que deciden si sobrevive a la realidad (`article.md`, Parte 5):

- **Fecha límite del bloque:** si la decisión no vuelve antes del siguiente
  bloque, se mantiene. Nunca se cotiza sobre estado obsoleto.
- **Honestidad del gas:** un loop ingenuo de cancelar-y-reponer cada bloque
  pierde dinero de forma estructural. Necesitas spread más ancho, tiempos de
  descanso más largos o un edge direccional real de la batería.

## Calibración

Cada decisión se registra como un **triple** (decisión · probabilidad ·
resultado) en `data/calibracion.jsonl`. El resultado se resuelve tras
`HORIZONTE_BLOQUES` comparando el mid futuro con el de la decisión.

El endpoint `GET /api/calibracion` (y la sección **06 / calibración** del
dashboard) calcula sobre esos triples resueltos:

- **Brier score** y **log loss** sobre el evento "el mid subió".
- **Expected Calibration Error (ECE)** y la **curva de fiabilidad** por bins.
- **Acierto direccional** del sesgo predicho.

Si la curva de fiabilidad se dobla, aplica un reajuste (p. ej. Platt scaling)
en la capa de política. La calibración del modelo se verifica contra **tu**
venue, no contra los números del proveedor.

## Endpoints del servidor

| Ruta | Descripción |
| --- | --- |
| `GET /api/estado` | Instantánea: modelo, venue, dry-run, último bloque. |
| `GET /api/historial?n=N` | Últimos N eventos de bloque. |
| `GET /api/calibracion` | Métricas de calibración (Brier, log loss, ECE, bins). |
| `GET /api/eventos` | SSE: `snapshot` al conectar y un `bloque` por bloque. |
| `GET /*` | Dashboard estático (`web/`). |

## Estructura del proyecto

```
src/
  index.ts               Punto de entrada: ensambla y arranca todo.
  types.ts               Tipos de dominio compartidos.
  config/                Carga de configuración desde .env.
  estado/                Motor de estado determinista.
  jev/                   Cliente Jev, modelo mock y batería de juicios.
  politica/              Motor de política (umbrales + Kelly).
  precios/               Motor Avellaneda-Stoikov.
  riesgo/                Motor de riesgo (vetos duros).
  respaldo/              Escalera de respaldo.
  calibracion/           Registro de triples y análisis de calibración.
  venue/                 Abstracción de venue + venue simulado.
  loop/                  El loop 24/7 que orquesta las nueve etapas.
  servidor/              Servidor HTTP + SSE del dashboard.
web/                     Dashboard sin build (HTML + CSS + ES modules).
test/                    Pruebas de las capas deterministas y de calibración.
data/                    Registros de calibración (JSONL).
```

## Descargo

Página y sistema de referencia, no oficiales. Jev hace las decisiones baratas y
rápidas; **el edge sigue siendo tu trabajo**. Un bot que pierde dinero seguirá
perdiéndolo más rápido y más barato. Verifica la calibración antes de arriesgar
capital real.

## Licencia

MIT.

---

## Autor

<table>
  <tr>
    <td width="112" align="center" valign="middle">
      <img src="docs/readme/javier.png" width="96" height="96" alt="Javier Valencia">
    </td>
    <td valign="middle">
      <strong>Javier Valencia</strong><br>
      <sub>ADMINISTRADOR AMBIENTAL · DATA ANALYST · COLOMBIA</sub><br><br>
      <em>Bot HFT con cálculo determinista, juicio del modelo y riesgo con veto.</em>
    </td>
  </tr>
</table>

<p>
  <a href="https://javiervalencia.pro/"><img src="docs/readme/social/web.svg" width="44" height="44" alt="Sitio web"></a>&nbsp;&nbsp;<a href="https://github.com/Javiervalenciam"><img src="docs/readme/social/github.svg" width="44" height="44" alt="GitHub"></a>&nbsp;&nbsp;<a href="https://x.com/Javiervamo"><img src="docs/readme/social/x.svg" width="44" height="44" alt="X"></a>&nbsp;&nbsp;<a href="https://www.linkedin.com/in/javier-andres-valencia-moreno"><img src="docs/readme/social/linkedin.svg" width="44" height="44" alt="LinkedIn"></a>
</p>
