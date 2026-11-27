# Instrucciones para agentes de IA (Muse, Hermes, Claude, Codex…)

Si eres un agente de IA trabajando en este repositorio, **lee esto antes de hacer nada.**

## Contexto

- Proyecto: **JaviBullBot** (`jev-trader-es`), bot de *market making* en TypeScript.
- Estado: **pruebas con dinero ficticio** (precios reales de Binance, fills simulados).
- Dueño y único aprobador: Javier.
- Conocimiento de trading y reglas de decisión: [MANUAL_TRADER.md](MANUAL_TRADER.md). Léelo entero.
- Seguridad: [SECURITY.md](../../SECURITY.md). Es obligatorio.

## Qué puedes hacer

1. **Analizar** el rendimiento con los datos de `data/` y los endpoints locales (ver §6 del manual).
2. **Escribir informes** en `docs/informes/AAAA-MM-DD-tema.md`: qué viste, con qué datos y qué propones.
3. **Proponer cambios** de código o de parámetros en una **rama nueva** con *pull request*, incluyendo:
   - la hipótesis ("ensanchar el spread mínimo reduce pérdidas por comisiones"),
   - los datos que la apoyan (días, operaciones, PnL antes/después),
   - los tests (`npm test` debe pasar) y el riesgo del cambio.
4. **Añadir tests** que cubran casos reales encontrados en los datos.

## Qué NO puedes hacer nunca

- Leer, imprimir, copiar o modificar `.env`, `.env.*`, tokens o claves. (Están bloqueados en `.claude/settings.json`.)
- Activar dinero real, subir límites de riesgo, quitar vetos o desactivar guardias de seguridad.
- Hacer `push` a `main`, forzar `push` o reescribir el historial.
- Instalar dependencias nuevas sin justificarlo en el PR (cada dependencia es superficie de ataque).
- Ejecutar instaladores tipo `curl … | sh`.
- Enviar mensajes por Telegram ni operar en ningún exchange.
- Cambiar la estrategia basándote en menos de 20 días de datos.

## Cómo comprobar tu trabajo

```bash
npm run typecheck
npm test
npm run seguridad:escanear
```

## Integrar tu propio "cerebro" en el bot

Si quieres que un modelo opine **en vivo** dentro del comité de IA, no hace falta tocar
código si expone una API compatible con OpenAI (`/chat/completions`):

```
IA_COMPATIBLE_URL=http://127.0.0.1:PUERTO/v1   # servidor local (Hermes, Ollama, LM Studio…)
IA_COMPATIBLE_MODELO=nombre-del-modelo
IA_COMPATIBLE_KEY=                             # si lo requiere
```

Hosts permitidos: Google AI Studio, OpenAI, OpenRouter, Groq y `localhost`
(`src/cerebro/proveedores.ts`, `HOSTS_IA_PERMITIDOS`). Añadir otro host requiere un PR
revisado por Javier.
