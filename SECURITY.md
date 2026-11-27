# Seguridad — reglas del bot

Este bot maneja claves (API, Telegram y, en modo real, una cartera). Las reglas
están hechas para que **un error tuyo, un paquete malicioso o una cuenta
comprometida no puedan costarte más de lo que has decidido arriesgar**.

## Principios

1. **Dry-run por defecto.** Sin `PRIVATE_KEY` el bot no puede perder dinero.
2. **Mínimo privilegio.** Cada clave solo puede hacer lo imprescindible y tiene un tope de gasto.
3. **Por control remoto solo se reduce el riesgo.** Telegram puede pausar o parar, nunca operar ni subir límites.
4. **Los secretos no viajan.** No van al chat, al repo, al cuaderno, a los logs ni a procesos hijos que no los necesitan.
5. **Código de terceros = no confiable hasta revisarlo.** Se lee antes de ejecutarlo y se ejecuta aislado.

## Reglas de oro para los secretos

| Regla | Por qué |
| --- | --- |
| Los secretos viven solo en `.env` (local) o en **Colab Secrets**. | Un archivo ignorado por git y un almacén cifrado no acaban en commits. |
| Nunca pegues una clave en un chat, issue, captura o notebook. | Los chats y logs se guardan y se indexan. Un secreto pegado = secreto filtrado. |
| Una clave por propósito, con tope de gasto en el proveedor. | Si una se filtra, el daño tiene techo. |
| Si una clave pudo filtrarse: **revócala primero, investiga después.** | Un secreto filtrado se explota en minutos. |
| `.env` jamás se lee por herramientas automáticas (ver `.claude/settings.json`). | Evita que un agente o script lo vuelque a un log. |

### Qué clave es cada una

| Variable | Qué permite | Medida |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | Gastar tu saldo de la API de Jev | Tope de gasto en el panel de TypeSafe. Solo viaja a `api.typesafe.ai` (lista blanca en código). |
| `TELEGRAM_BOT_TOKEN` | Controlar el bot | Si se filtra: `/revoke` en @BotFather. Aun así, solo los IDs de `TELEGRAM_CHAT_IDS` pueden dar órdenes. |
| `PRIVATE_KEY` | **Mover fondos de la cartera** | Cartera **dedicada** con fondos mínimos, nunca tu cartera principal. **Nunca en Colab.** |
| Claves de Gemini/Alpaca (otros proyectos) | Gasto / órdenes | Alpaca solo **paper**. Gemini con tope de facturación. |

## Barreras que ya están en el código

| Barrera | Dónde | Qué evita |
| --- | --- | --- |
| Lista blanca de host para la clave de Jev (`api.typesafe.ai`, https, sin credenciales en la URL) | `src/seguridad/guardias.ts` | Un `.env` manipulado que envíe tu clave a otro servidor. |
| `MODO_REAL=CONFIRMO_DINERO_REAL` obligatorio si hay `PRIVATE_KEY` | `guardias.ts` | Pasar a dinero real rellenando una variable por despiste. |
| `PRIVATE_KEY` rechazada en Colab | `guardias.ts` | Una clave de cartera en una máquina compartida y efímera. |
| Topes duros en modo real (pérdida diaria ≤ 200 USD, drawdown ≤ 20 %) | `guardias.ts` (`LIMITES_MODO_REAL`) | Un `.env` que quite los frenos de riesgo. |
| El bot de Telegram no arranca sin `TELEGRAM_CHAT_IDS`; solo IDs de usuario positivos | `guardias.ts`, `telegram/bot.ts` | Un bot abierto a cualquiera, o controlado desde un grupo. |
| Redacción de secretos en toda salida de `console.*` | `src/seguridad/redactar.ts` | Claves en logs, errores o capturas. |
| Panel solo en `127.0.0.1`, solo `GET`, comprobación de `Host`, errores genéricos, path traversal corregido | `servidor/servidor.ts` | Panel sin autenticación expuesto a la red; DNS rebinding; lectura de archivos fuera de `web/`. |
| Interruptor `KILL` (archivo) y `/parar` | `loop/trader.ts` | Poder apagar el bot aunque no tengas acceso al código. |
| Escáner de secretos + hook pre-commit | `scripts/escanear-secretos.mjs`, `.githooks/` | Subir una clave a git. |
| Permisos de Claude Code: no leer `.env`/claves, no `curl \| sh`, confirmar `pip/npm install` y `git push` | `.claude/settings.json` | Que un agente lea o filtre secretos o ejecute instaladores sin revisar. |

Todo esto tiene tests (`test/seguridad.test.ts`): `npm test`.

## Binance: paper trading sin API key

El venue `binance-paper` usa **solo datos públicos** de Binance (WebSocket de mercado, sin cuenta): precios y trades reales, dinero ficticio. No necesita ni admite una API key, así que **no hay nada que robar** y no puede enviar una orden real. Una API key de Binance no da datos más rápidos ni más reales; solo sirve para operar con tu cuenta.

- Los hosts (`data-api.binance.vision`, `data-stream.binance.vision`) están fijos en el código, no en `.env`.
- El modelo de fills es conservador (cola, latencia, comisión del 0,10 %) pero sigue siendo una simulación: úsalo para descartar estrategias, no como promesa de beneficio.
- Si algún día operas con dinero real en Binance: clave **sin permiso de retiro**, con **IP restringida**, solo spot, en una subcuenta con fondos mínimos, y nunca en Colab.

## Binance Spot Testnet (claves de prueba)

`VENUE=binance-testnet` envía órdenes `LIMIT_MAKER` (post-only) **reales al testnet** de Binance, con saldos ficticios. Valida la ejecución, no la rentabilidad (su libro no es el mercado real).

- **Solo claves del testnet** (se generan en testnet.binance.vision con tu cuenta de GitHub, tipo HMAC-SHA256). **Nunca** claves de tu cuenta real: si hay `BINANCE_API_KEY`/`BINANCE_API_SECRET` en el entorno, el arranque se bloquea.
- El host está fijo en el código: una clave de la red real no se enviaría a ningún sitio (el testnet la rechazaría).
- La clave va solo en la cabecera `X-MBX-APIKEY`; el secreto **no sale del proceso**, solo viaja la firma HMAC. Ambas se redactan de logs y Telegram, y el escáner las detecta en el código.
- Va en tu `.env` local o en Colab Secrets. Aunque sean de prueba, trátalas como secretos: con ellas se opera en esa cuenta.
- Sin apalancamiento, margen ni retiradas: solo spot. Los futuros (Futures Demo) no están soportados a propósito: el motor de riesgo no modela margen ni liquidación.
- Si el testnet devuelve 429/418 el bot se pausa según `Retry-After`; insistir provoca bloqueo de IP.

## Telegram

- Responde **solo** a usuarios de `TELEGRAM_CHAT_IDS`, en chat privado y con `chat.id == from.id`. Los demás se ignoran y tú recibes un aviso (máx. 1 cada 10 min).
- Comandos: `/estado`, `/pnl`, `/operaciones`, `/rentabilidad`, `/pausa`, `/parar`, `/reanudar` (**solo dry-run**), `/ayuda`.
- Cada operación ejecutada llega agrupada cada 30 s, más un resumen cada hora y un aviso inmediato si el respaldo se degrada.
- No existe ningún comando para operar, cambiar límites ni leer configuración. Si te roban la cuenta de Telegram, lo peor que pueden hacer es **apagar** el bot.
- Se descartan los mensajes de más de 60 s y las actualizaciones pendientes al arrancar (un comando viejo no se ejecuta tarde).
- Activa la **verificación en dos pasos** de tu cuenta de Telegram: es la protección real de este canal.

## Software de terceros (la lección de Gemini-TradingAgents)

Antes de ejecutar nada que venga de un hilo, un tweet o un repo desconocido:

1. **Mira quién lo publica**: antigüedad de la cuenta y del repo, historial, estrellas reales. (El repo revisado tenía 2 días y venía de una cuenta de 4 días.)
2. **Clónalo sin ejecutar** y lee el instalador y el código que toca red, procesos y claves.
3. **Nunca `curl … | sh` ni `iwr … | iex`** sin leer antes el script. Descárgalo, léelo, ejecútalo después.
4. **Entorno aislado**: un venv por herramienta; `pip install --only-binary=:all:` y `npm ci --ignore-scripts`.
5. **Versiones fijas** y, para código propio, **commit fijo** (el cuaderno de Colab exige el hash).
6. **Claves de prueba** con tope de gasto la primera vez; nunca las de producción.
7. Pasa solo las variables necesarias a los procesos hijos (el cuaderno de Colab ya lo hace).
8. Ejecuta `npm run seguridad:escanear` antes de compartir el repo.

## Google Colab: qué sí y qué no

**Sí**: dry-run, paper trading, pruebas del bot de Telegram, backtests.
**No**: `PRIVATE_KEY`, dinero real, nada que deba estar activo 24/7.

- Colab **no es un VPS**: las sesiones se cortan por inactividad y tienen un máximo de horas según el plan; el disco se borra. No intentes sortear esos límites (incumple sus condiciones).
- Usa **Colab Secrets**, con acceso desde el cuaderno solo para los secretos que hagan falta.
- **No montes Google Drive**: daría al cuaderno acceso a todos tus archivos.
- No compartas el cuaderno con los secretos cargados ni con salidas guardadas. Antes de compartir: *Editar → Borrar todas las salidas*.
- Para operar 24/7 con dinero real usa un **VPS propio** pequeño: usuario sin privilegios, SSH solo por clave, firewall que cierre todo salvo SSH, sin exponer el panel, fondos mínimos en la cartera.

## Interruptores de emergencia

| Qué | Cómo |
| --- | --- |
| Parar desde el móvil | `/parar` en Telegram (cancela órdenes y detiene el loop) |
| Parar con archivo | crear `KILL` en la carpeta (`echo. > KILL`) o `/content/KILL` en Colab |
| Parar el proceso | `Ctrl+C` (cancela órdenes antes de salir) |
| Cortar el acceso | Revocar el token en @BotFather; revocar la clave de TypeSafe; mover los fondos fuera de la cartera dedicada |

## Antes de pasar a dinero real (todas, en orden)

1. Semanas en dry-run con calibración revisada (`/api/calibracion`).
2. Un venue real implementado **con `cancelarTodo()`** (ver "Pendiente").
3. Cartera dedicada con fondos que puedas perder por completo.
4. Telegram con verificación en dos pasos y `TELEGRAM_CHAT_IDS` correcto.
5. `PERDIDA_DIARIA_MAX_USD` y `DRAWDOWN_MAX` bajos; `MODO_REAL=CONFIRMO_DINERO_REAL` puesto a mano, en tu máquina o VPS, nunca en Colab.
6. Primer día con tamaño mínimo y vigilando.

## Si crees que se filtró una clave

1. **Revoca** la clave en el proveedor (BotFather, TypeSafe, tu exchange). Si es `PRIVATE_KEY`: mueve los fondos a otra cartera nueva de inmediato.
2. Crea una nueva y ponla solo en `.env` / Colab Secrets.
3. Si estuvo en git: quitarla del último commit **no basta**; está en el historial. Trátala como pública.
4. Revisa en el proveedor el uso reciente.

## Activar el hook pre-commit (una vez)

```powershell
npm run seguridad:hooks
```

## Pendiente / límites conocidos

- **No hay venue real implementado.** Cuando lo añadas, `cancelarTodo()` (opcional en la interfaz `Venue`) debe ser obligatorio en la práctica: lo usan la pausa, `KILL`, `/parar` y el cierre del proceso.
- El panel no tiene autenticación: por eso solo escucha en `127.0.0.1`. Si lo expones, hazlo detrás de un proxy con control de acceso.
- La redacción de logs es una red de seguridad y puede redactar de más (p. ej. hashes de 64 hex).
- Los pesos de TimesFM se descargan de Hugging Face (`safetensors`, sin pickle) sin fijar revisión; fíjala si lo usas en producción.
- El hook pre-commit se puede saltar con `--no-verify`; la protección completa necesita además un escáner en el servidor (p. ej. *push protection* de GitHub).
