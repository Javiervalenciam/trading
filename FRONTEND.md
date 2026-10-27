# FRONTEND.md — AI Dev Console · sistema visual **mono·color**

> Documento de diseño del frontend tras el *radical redesign* y la modernización.
> Refleja el código tal como está implementado en `public/` (HTML + CSS + ES modules, sin build ni dependencias).

---

## 1. Visión general

| Aspecto | Descripción |
| --- | --- |
| **Propósito** | Configurar endpoints, API keys, modelos y lanzadores de los asistentes de código instalados en la máquina, con una bóveda de credenciales cifrada. |
| **Concepto** | La interfaz adopta el lenguaje de la skill `mono-color`: **impresión editorial de dos tintas sobre papel**. Sustrato visible, tramas halftone, marcas de registro, hairlines, espacio negativo activo y tipografía con tensión. |
| **Regla cromática** | Máximo dos tintas por composición: **cobalto domina (70–85 %)** y **terracota acentúa (15–30 %)**. El papel no cuenta como tinta. Sin gradientes, sin glassmorphism, sin colores sueltos de señalización. |
| **Idioma de UI** | Español, con los términos técnicos en inglés. |
| **Stack** | HTML5 · CSS3 (variables nativas) · JavaScript ES modules. Cero dependencias, cero `npm install`, cero build. Tipografías del sistema (la CSP del servidor es `default-src 'self'`). |
| **Backend** | Intacto. Ninguna ruta ni contrato de `/api/**` cambió. |

### Idioma de diseño (pilares)

1. **Papel primero** — el fondo es sustrato visible con grano, nunca un lavado digital.
2. **Dos tintas con roles** — cobalto estructura y jerarquiza; terracota indexa, anota y marca la acción irreversible.
3. **Cantos vivos y hairlines** — radio 2 px y bordes de 1 px como “plegados” de página impresa. Las sombras son *duras* (plancha desplazada), nunca difusas.
4. **Una sola densidad por señal** — “ok”, “aviso” y “error” son densidades de las dos tintas, no colores nuevos.
5. **Tipo con tensión** — salto de escala fuerte entre el display (40 px) y el microtexto mono (9,5 px).

---

## 2. Sistema de diseño

### 2.1 Tokens de color (`:root` en `public/styles.css`)

| Token | Hex (papel) | Rol |
| --- | --- | --- |
| `--paper` | `#FAFAF7` | Neutral White — sustrato principal |
| `--parch` | `#F5F1E8` | Pale Beige — pies, formularios, drawer-foot |
| `--mist` | `#E9E9E5` | Cool Gray — bandas alternas, hover |
| `--cobalt` | `#2148B8` | **Tinta dominante** |
| `--cobalt-deep` | `#16307F` | Segunda densidad de la dominante |
| `--cobalt-soft` | `#7FA0E8` | Cobalto legible sobre tinta |
| `--terra` | `#C65F38` | **Tinta de acento** |
| `--terra-deep` | `#9E461F` | Acento denso (acciones destructivas) |
| `--ink` / `--ink-2` | `#20242A` / `#3B4049` | Texto principal y secundario |
| `--lead` / `--lead-2` | `#5A6070` / `#868C9B` | Microcopy y texto terciario |
| `--rule` / `--rule-soft` / `--rule-strong` | `ink` al 14 % / 8 % / 26 % | Hairlines |

**Señales** (`--ok`, `--warn`, `--err`) son alias de `cobalt`, `terra` y `terra-deep`: la interfaz nunca introduce un verde o un rojo de sistema.

**Sustrato alternativo — modo tinta.** `[data-theme="ink"]` cambia el papel por Charcoal `#191C21` e invierte la densidad de las tintas (`cobalt → #7FA0E8`, `terra → #E08E68`) para mantener el contraste. Es el mismo sistema de dos planchas, no un tema nuevo. Se conmuta con el botón de sustrato, con la tecla `T` o desde el paletón; se recuerda en `localStorage` (`aidc.theme`) y se restaura en `restoreTheme()` al arrancar `app.js`.

### 2.2 Tipografía

| Familia | Token | Uso |
| --- | --- | --- |
| **Segoe UI Variable Display / system-ui** | `--font-grot` | Títulos, cifras, nombres de herramienta. `font-weight 700–800`, `letter-spacing −0.03em`. |
| **Georgia** (itálica) | `--font-display` | Una sola palabra en itálica por titular (`instaladas`, `console`) — el gesto editorial. |
| **Cascadia Code / Consolas** | `--font-mono` | Todo el microtexto: etiquetas, botones, endpoints, chips, metadatos. Mayúsculas + `letter-spacing 0.1–0.22em`. |

No se cargan fuentes externas: la CSP del servidor (`default-src 'self'`) bloquearía Google Fonts y el proyecto no tiene assets binarios.

| Elemento | Tamaño |
| --- | --- |
| Título del póster de acceso | `clamp(3rem, 8.2vw, 6.6rem)` |
| Cifra de la banda de stats | `40px` |
| H2 de sección | `clamp(1.5rem, 3vw, 2.1rem)` |
| Cuerpo | `15px` |
| Microtexto mono | `9.5 – 11px` |

### 2.3 Texturas y motivos

- **Grano de papel** — `body::after` fijo a pantalla completa, ruido `feTurbulence` como data-URI, `mix-blend-mode: multiply` (`screen` en modo tinta), `pointer-events: none`.
- **Tramas halftone** — utilidades `.halftone` / `.halftone-terra` (puntos de 1,1 px en malla de 8–9 px) atenuadas con máscara radial. El póster de acceso lleva un campo de puntos cobalto en la esquina superior derecha.
- **Marcas de registro** — SVG de círculo + cruceta (`.regmark`) en el póster y en la tarjeta de acceso.
- **Retícula fantasma** — cuatro columnas de hairline en el póster (`login-poster::after`).
- **Sombra de imprenta** — `--plate` / `--plate-sm`: `5px 5px 0` y `3px 3px 0` sólidas. El botón primario “colapsa la plancha” al pulsar (`translate` + sombra que se reduce).
- **Velo de trama en los iconos** — cada `.mark` lleva un `::before` de puntos al 22 % para que el glifo lea como plancha impresa.

### 2.4 Retícula y espaciado

- Contenedor: `max-width 1440px`, `--gutter` 28 px (18 px por debajo de 880 px).
- Barra superior fija de 62 px con `backdrop-filter`.
- Las rejillas (`.stats`, `.grid`, `.vault-list`, `.provider-tabs`, `.filters`) se construyen con `gap: 1px` sobre un fondo `--rule`: los separadores **son** la retícula, no bordes añadidos.
- Tarjetas: `repeat(auto-fill, minmax(330px, 1fr))`.

---

## 3. Estructura de la interfaz

### 3.1 Acceso (`#loginScreen`) — póster de dos tintas

Dos columnas (`1.05fr / 0.95fr`), una sola columna por debajo de 1040 px.

- **Póster (izquierda)** — marca de registro + línea mono (`local · 127.0.0.1 · sesión con PIN`); titular apilado `AI DEV` (grotesca 800, cobalto) sobre `console.` (Georgia itálica, punto terracota); párrafo descriptivo; pie con tres datos mono y campo halftone enmascarado.
- **Acceso (derecha, sustrato beige)** — índice `01 / ACCESO`, campo de PIN grande en mono con `letter-spacing 0.42em`, **seis plaquitas** que se entintan conforme tecleas (la sexta en terracota), botón primario a ancho completo con sombra de plancha, aviso de error como cita con filete terracota, nota de cifrado y firma de las dos tintas con sus hex.

### 3.2 Barra superior

Marca (dos círculos superpuestos cobalto/terracota) · filtro de rejilla con `kbd` que abre el paletón · Bóveda (con contador terracota) · Recargar · **Nueva herramienta** (primario) · sustrato · seguridad · bloquear. Por debajo de 880 px los botones colapsan a icono.

### 3.3 Banda de cifras (`.stats`)

Cuatro celdas con hairline: etiqueta mono terracota, cifra grotesca de 40 px en cobalto, subtexto mono. Las celdas pares llevan un lavado de `mist` al 42 %. Mientras carga, `.stat:empty` pinta una barra pulsante.

### 3.4 Sección de herramientas

`SectionHeader` con índice mono terracota (`01 /`), título grotesco y una palabra en Georgia itálica cobalto. A la derecha, leyenda de estado.

**Filtros segmentados** — `Todas · Instaladas · Con clave · Propias`, con contador en cada pestaña y `aria-pressed`. A su derecha, el recuento del resultado actual.

**Tarjeta de herramienta** — marca de plataforma (44 px), nombre, descripción a dos líneas, píldora de estado, píldoras de categoría, tabla de metadatos con hairlines (endpoint · modelo · proveedores), chips de modelos (el predeterminado en cobalto), nota de error como cita terracota y dos acciones. Al pasar el ratón, un filete cobalto de 3 px crece desde arriba en el borde izquierdo.

### 3.5 Drawer de configuración

Panel derecho de 660 px con borde de tinta y sombra de plancha. Cabecera (índice + nombre), cuerpo con bloques (`Información`, `Predeterminados`, pestañas de proveedor, bloque del proveedor activo, `Notas`) y pie fijo (`Generar .bat`, `Lanzar ahora`, `Eliminar` en las propias).

Las **pestañas de proveedor** muestran la marca, el nombre, un punto de estado (terracota si hay clave) y el número de modelos. El resultado de *Probar conexión* aparece como cita con filete: cobalto si responde, terracota si la clave es rechazada, terracota densa si falla.

El bloque **Modelos** lleva el recuento junto a la etiqueta y, alineada a la derecha, la marca de la última detección. Cada chip incluye una × que sólo se tiñe de terracota al pasar por encima. *Probar conexión y detectar modelos* extiende esa misma cita de resultado con una tabla de una fila por modelo: casilla de selección en cobalto sólido cuando está marcada, puesto en el ranking, nombre en monoespaciada, barra de latencia relativa, milisegundos, estado (`responde` en cobalto, el resto en terracota) y la ★ del predeterminado. Los modelos guardados que el endpoint ya no ofrece van tachados bajo un filete discontinuo, y el pie repite qué modelo quedará como predeterminado antes de guardar.

El pie del drawer y la tarjeta no lanzan de inmediato: abren el modal **06 / arranque**, con el nombre de la herramienta, su comando como subtítulo, el campo de carpeta precargado con la recordada, las últimas carpetas usadas como chips punteados y la casilla de recordar. El bloque `Información` muestra la carpeta de arranque vigente.

### 3.6 Paletón de comandos (`Ctrl/⌘ + K`)

Capa centrada con tres bloques sin repetir cabecera: **Herramientas** (abre su drawer), **Proveedores** (abre el drawer ya posicionado en ese proveedor) y **Acciones** (nueva herramienta, bóveda, recargar, PIN, sustrato, bloquear). Navegación con `↑ ↓`, ejecución con `↵`, cierre con `Esc`; la fila activa se entinta en cobalto.

### 3.7 Bóveda y modales

Formulario sobre sustrato beige y lista de credenciales en rejilla de hairline, cada una con su marca de plataforma, clave enmascarada con borde discontinuo, acciones y selector de destino. Todos los modales comparten la tarjeta de papel con borde de tinta y sombra de plancha.

**Confirmación propia** (`#confirmModal`) sustituye a `window.confirm()` en las tres acciones destructivas (eliminar proveedor, credencial y herramienta): índice, título con el nombre real del objeto, explicación de lo que ocurre y botón en tinta de acento.

### 3.8 Mascota — pulpo pixelado

`public/mascot.js` dibuja un pulpo como rejilla de `<rect>` en un `viewBox` de 16×17 con `shape-rendering: crispEdges`: cuerpo en cobalto, contorno en cobalto denso, ojos de papel y mejillas + boca en terracota. Vive fijo en la esquina inferior izquierda con `z-index: 45`, por debajo del velo de los modales para no estorbar.

Animaciones en CSS: flotación (`mascot-bob`, 3,4 s), ondeo de los cuatro tentáculos con desfase por `--i` y parpadeo por pasos. Al pulsarlo aparece una burbuja con consejos rotatorios (atajos, prueba de conexión, bóveda, seguridad) que se cierra sola a los 9 s. El saludo inicial ocurre una sola vez y queda anotado en `localStorage` (`aidc.mascot`).

---

## 4. Iconografía de plataformas (`public/brands.js`)

Registro de marcas dibujadas a mano como **planchas de una sola tinta** (`currentColor`), no archivos de marca oficiales. Cada entrada declara su patrón, su glifo y qué plancha usa:

| Plancha | Marcas |
| --- | --- |
| **Cobalto** (dominante) | OpenAI · Google Gemini · Meta · xAI · DeepSeek · OpenRouter · Ollama · Cohere · Perplexity · NVIDIA · Azure · Microsoft · Together · Zhipu · Qwen · Moonshot · GitHub · VS Code · Cursor · Windsurf · Cline · Continue · OpenCode · endpoints locales |
| **Terracota** (acento) | Anthropic / Claude · Mistral · Groq · Hugging Face · AWS Bedrock · Fireworks · Hermes |

Reservar el acento para las marcas de identidad cálida da variedad dentro de la regla de dos tintas y mantiene el reparto por debajo del 30 %.

- El asterisco de Anthropic y la traca de Fireworks se generan con `burst(rayos, radio interior, radio exterior, grosor)`.
- Las planchas escalonadas de Mistral se generan con `cells([[col,row], …])`.
- `markHtml(text, label, size)` devuelve el glifo o, si no hay coincidencia, un **monograma** con las iniciales. Los tamaños son `sm 22px · md 30px · lg 44px · xl 56px`.
- La detección de herramienta usa **sólo `id` + `name`**: las descripciones dicen cosas como «compatible con OpenAI» y falsearían la marca.

---

## 5. Interacción y movimiento

- **Atajos**: `Ctrl/⌘ + K` paletón · `/` foco en el filtro · `N` nueva herramienta · `B` bóveda · `R` recargar · `S` seguridad · `T` sustrato · `L` bloquear · `Esc` cierra la capa superior. Las teclas sueltas se ignoran mientras escribes en un campo o hay una capa abierta.
- **Foco**: `trapFocus` encierra el tabulador dentro del drawer; al cerrarlo el foco vuelve al elemento que lo abrió. Anillo de foco de dos capas (`--ring`) visible sobre ambos sustratos.
- **Micro-movimiento**: el botón primario hunde su plancha al pulsar; la tarjeta crece un filete al pasar el ratón; el drawer entra desde la derecha y los modales suben 14 px; los avisos entran desde la derecha.
- **Carga**: esqueletos pulsantes en la banda de cifras y en la rejilla.
- `prefers-reduced-motion: reduce` anula **todas** las animaciones y transiciones, incluidas las de la mascota.
- `@media print` retira grano, barra, avisos, mascota y capas: el panel ya es papel.

---

## 6. Accesibilidad

- Botones con `type="button"`; acciones de sólo icono con `aria-label`; elementos decorativos con `aria-hidden`.
- Filtros con `aria-pressed`; pestañas de proveedor con `role="tab"` + `aria-selected`; paletón con `role="dialog"` y lista `role="listbox"`.
- `aria-live="polite"` en la rejilla y `assertive` en los avisos; la burbuja de la mascota es `role="status"`.
- Enlace de salto al contenido y título oculto para lectores de pantalla.
- Contraste: texto `--ink` sobre `--paper` ≈ 14:1; en modo tinta las tintas suben a `cobalt-soft` / `terra-soft` para mantener el contraste sobre Charcoal.

---

## 7. Responsive

| Rango | Cambios clave |
| --- | --- |
| `≥ 1040px` | Acceso a dos columnas; banda de cifras a 4; rejilla de 3 columnas a partir de ~1100 px. |
| `< 1040px` | El póster de acceso pasa arriba; cifras 2×2. |
| `< 880px` | Gutter a 18 px; el filtro colapsa a icono; los botones de la barra pierden etiqueta (salvo el primario); drawer a pantalla completa; rejilla a una columna; avisos a ancho completo; mascota a 52 px. |
| `< 560px` | Cifras en una columna; filtros a ancho completo; modales con 12 px de margen. |

---

## 8. Archivos

| Archivo | Contenido |
| --- | --- |
| `public/index.html` | Estructura: acceso, barra, contenido, drawer, modales (bóveda, herramienta, proveedor, PIN, confirmación), paletón, anfitrión de la mascota, avisos. |
| `public/styles.css` | Sistema completo en 21 secciones numeradas: tokens, base, utilidades de trama, controles, acceso, shell, cifras, rejilla, marcas, drawer, modales, bóveda, paletón, avisos, pie, mascota, responsive y movimiento reducido. |
| `public/app.js` | Estado, llamadas a `/api/**`, render, paletón, filtros, confirmaciones, sustrato y atajos. |
| `public/brands.js` | Registro de marcas de plataforma y `markHtml()`. |
| `public/mascot.js` | Pulpo pixelado, burbuja de consejos y animación. |

### Notas de implementación

- La CSP del servidor (`script-src 'self'`) prohíbe scripts en línea: el sustrato guardado se restaura desde `app.js` (`restoreTheme()`), no desde una etiqueta `<script>` en el `<head>`.
- Todo el HTML inyectado pasa por `esc()`; los glifos de marca son literales del propio registro.

---

*Registro vivo del frontend — actualizar junto con `public/styles.css`, `public/app.js`, `public/brands.js` y `public/mascot.js`.*
