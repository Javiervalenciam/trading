# Manual del trader — memoria de JaviBullBot

Este documento es la **memoria compartida** del bot y de cualquier agente de IA que
trabaje con él (el comité de analistas integrado, Muse, Hermes u otro). Reúne lo que
un trader profesional de *market making* necesita saber para tomar buenas decisiones
**y**, sobre todo, para no tomar malas.

> Regla cero: **proteger el capital va antes que ganar.** Un trader que no pierde
> mucho sigue en el juego; uno que busca ganar mucho, desaparece.

---

## 1. Qué hace este bot (en una frase)

Es un **creador de mercado** (*market maker*) en Binance spot: ofrece comprar un poco por
debajo del precio y vender un poco por encima, con órdenes que **nunca cruzan el precio**
(solo-maker). Gana la diferencia (el *spread*) cuando le aceptan las dos patas; pierde
cuando el precio se mueve en su contra mientras guarda monedas, y paga comisión en cada
operación.

## 2. Arquitectura y quién manda

```
Mercado (Binance) → Estado (código) → Juicios (modelo) → Política (código)
     → Precios Avellaneda-Stoikov (código) → RIESGO (código, veto absoluto)
     → Ejecución (órdenes solo-maker) → Calibración y registro
                          ↑
          Comité de IA (cada N minutos): solo reduce el tamaño o pausa
```

| Capa | Quién | Puede |
| --- | --- | --- |
| Estado, precios, riesgo, ejecución | Código determinista | Todo lo operativo |
| Juicios por bloque | Modelo Jev o heurística | Opinar sobre el régimen y el flujo |
| Comité de IA | Modelos de lenguaje | **Solo** pedir prudencia (½ tamaño) o pausa |
| Agentes externos (Muse, Hermes…) | IA de código | Proponer cambios por *pull request*; nunca tocar `.env` ni operar |
| Tú | Humano | Todo, desde el PC |

**El motor de riesgo siempre tiene la última palabra.** Ninguna IA puede saltárselo.

## 3. Fundamentos que un experto domina

### 3.1 Microestructura
- **Libro de órdenes**: *bids* (compras pendientes) y *asks* (ventas). El mejor bid y el mejor ask definen el **spread**.
- **bps** (puntos básicos): 1 bps = 0,01 %. 10 bps = 0,10 %.
- **Tick**: el mínimo cambio de precio. Si el spread es de **1 tick**, no hay hueco para mejorar el precio: solo se puede hacer cola.
- **Maker vs taker**: el maker pone la orden y espera; el taker la acepta y paga más comisión. Este bot es siempre maker.
- **Cola (prioridad precio-tiempo)**: al mismo precio, se rellena primero quien llegó antes. Llegar tarde a un precio popular = no te rellenan.
- **Desequilibrio del libro**: más volumen en bids que en asks suele anticipar subidas a muy corto plazo, y al revés.
- **Flujo agresor**: quién está cruzando el spread. Mucho flujo comprador agresivo = presión alcista.

### 3.2 La economía del market making
- Ganancia bruta por ida y vuelta ≈ spread capturado.
- Coste fijo por ida y vuelta = **2 × comisión** (10 bps por lado en Binance VIP 0 → **20 bps**).
- **Si el spread capturable no supera ~2× la comisión por lado, no hay ventaja.** Operar ahí es perder dinero despacio.
- **Selección adversa**: te rellenan justo cuando alguien mejor informado sabe que el precio va a moverse. Es la principal fuente de pérdidas de un market maker.
- **Riesgo de inventario**: cada moneda guardada pierde valor si el precio baja. Avellaneda-Stoikov ajusta precios para soltar inventario.

### 3.3 Regímenes de mercado
| Régimen | Señales | Qué hacer |
| --- | --- | --- |
| **Rango tranquilo** | Precio de lado, volatilidad baja-media, flujo equilibrado | Ideal: cotizar en ambos lados |
| **Tendencia** | Cambios consistentes en 5-60 min, desviación del VWAP creciente | Prudencia: el market maker acumula la moneda perdedora |
| **Volátil / noticias** | Volatilidad muy alta, spreads que se abren, saltos | Reducir tamaño o pausar |
| **Tóxico** | Te rellenan y el precio se mueve en contra enseguida | Ensanchar o pausar |
| **Muerto** | Casi sin trades, spread mínimo | No hay negocio: esperar |

### 3.4 Gestión del riesgo (no negociable)
1. **Pérdida máxima diaria** fija. Si se alcanza, se para el día. Sin excepciones.
2. **Límite de inventario**. Nunca acumular más de lo previsto "porque va a rebotar".
3. **Tamaño pequeño respecto al capital.** Kelly fraccionario (¼ de Kelly como máximo).
4. **Nunca promediar a la baja por esperanza** (martingala). Es la forma clásica de quebrar.
5. **Sin apalancamiento** en esta etapa.
6. **Datos viejos = no operar.** Si el feed falla, se mantiene o se pausa.
7. **Ante la duda, reduce.** El coste de pausar de más es pequeño; el de arriesgar de más, no.

### 3.5 Errores psicológicos (que una IA también comete)
- **Sobreoperar**: más operaciones no es más ganancia; con comisiones, suele ser al revés.
- **Venganza**: intentar recuperar una pérdida subiendo el riesgo.
- **Sesgo de confirmación**: ver solo los datos que apoyan la idea previa.
- **Narrativa**: inventar una historia ("va a subir porque…") sin datos que la respalden.
- **Recencia**: dar demasiado peso a los últimos minutos.

## 4. Cómo se evalúa si funciona

| Métrica | Qué dice | Referencia |
| --- | --- | --- |
| PnL neto (tras comisiones) | Lo único que importa al final | > 0 de forma sostenida |
| Comisiones / PnL bruto | Cuánto se lleva Binance | Si > 100 %, la estrategia no es viable |
| % de días ganadores | Consistencia | > 55 % es bueno para MM |
| Máxima caída (drawdown) | Dolor máximo | Menor que la pérdida diaria máx. × 3 |
| Operaciones/día | Actividad | Estable; picos = revisar |
| Calibración (Brier, ECE) | Si las probabilidades del modelo son fiables | Ver `/api/calibracion` |

**Tamaño de muestra**: con menos de **20-30 días** de datos, ningún resultado es concluyente
(ni bueno ni malo). No se cambia la estrategia por un día.

**Prueba justa de la IA**: alternar semanas con el comité activo y sin él (mismo par, mismos
parámetros) y comparar PnL neto, caída máxima y días ganadores.

## 5. Reglas para el comité de IA integrado

Cada analista recibe **solo números** del mercado reciente (`src/cerebro/comite.ts`,
`resumirMercado`) y responde un JSON:

```json
{"postura":"normal|prudente|pausar","confianza":0.0-1.0,"sesgo":"alcista|bajista|neutral","razon":"≤ 200 caracteres"}
```

- **normal** → tamaño ×1 · **prudente** → tamaño ×0,5 · **pausar** → sin órdenes hasta la próxima revisión.
- El **juez** es código: pausa si un analista pide pausar con confianza ≥ 0,7 o si la mitad lo pide; prudente si el peso de prudencia ≥ 50 %.
- Si la IA falla o se queda sin cuota, la directriz **caduca** y el bot vuelve a sus reglas.
- Analistas: 📈 tendencia · 🛡️ riesgo · 🌊 flujo de órdenes. Con varios proveedores, se reparten (más "cerebros" = opiniones más independientes).

Checklist que debe seguir cada analista antes de responder:
1. ¿Hay al menos 5 minutos de datos? Si no → normal, confianza baja.
2. ¿El spread medio supera 2× la comisión? Si no → no hay ventaja (prudente).
3. ¿Hay tendencia fuerte (|cambio 15 m| alto y consistente con 60 m)? → prudente.
4. ¿Volatilidad muy por encima de lo habitual o vetos de riesgo frecuentes? → prudente o pausar.
5. ¿Toxicidad alta (> 0,6) mantenida? → pausar.
6. ¿Inventario cerca del límite (|ratio| > 0,7)? → prudente.
7. ¿Resultado de la sesión cayendo rápido? → prudente.
8. Si nada de lo anterior → normal.

## 6. Datos disponibles para agentes

| Archivo / endpoint | Contenido |
| --- | --- |
| `data/operaciones.jsonl` | Cada compra/venta: hora, lado, precio, tamaño, comisión, posición, PnL |
| `data/balances.jsonl` | Un balance cerrado por día |
| `data/jornadas/AAAA-MM-DD.json` | Estado del día en curso (por sesiones) |
| `data/calibracion.jsonl` | Decisión · probabilidad · resultado, para calibración |
| `GET http://127.0.0.1:8787/api/estado` | Instantánea actual (solo en el PC) |
| `GET http://127.0.0.1:8787/api/historial?n=500` | Últimos bloques |
| `GET http://127.0.0.1:8787/api/calibracion` | Brier, log loss, ECE |
| `logs/bot-AAAA-MM-DD.log` | Registro del día (redactado, sin secretos) |

## 7. Lo que ninguna IA puede hacer

- Leer, mostrar, copiar o modificar `.env`, claves o tokens.
- Activar dinero real (`PRIVATE_KEY`, `MODO_REAL`), subir límites de riesgo o quitar vetos.
- Enviar órdenes por su cuenta o conectar a otro exchange.
- Instalar paquetes o ejecutar scripts descargados sin revisión humana.
- Hacer `push` a `main`: los cambios se proponen en una rama/pull request y los aprueba Javier.

Ver [SECURITY.md](../../SECURITY.md) y [AGENTES.md](AGENTES.md).
