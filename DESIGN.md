# DESIGN.md — mono·color · Página de descarga de SKILL.md

> Documento de diseño del frontend actual de la página **mono·color — Descargar SKILL.md**.
> Refleja el estado del código tal como está implementado (React + Vite + Tailwind CSS v4).

---

## 1. Visión general

| Aspecto | Descripción |
| --- | --- |
| **Propósito** | Servir el archivo `SKILL.md` (v1.2.0, 406 líneas, 34 KB) de la skill `yanliudesign/mono-color-skill`, listo para descargar, con vista previa íntegra e instrucciones de instalación. |
| **Concepto** | La página adopta la propia estética de la skill que distribuye: *impresión editorial de una o dos tintas* — sustrato de papel cálido, tramas halftone, marcas de registro de imprenta, espacio negativo activo y tipografía con tensión. |
| **Regla cromática** | Máximo dos "tintas" por composición: **cobalto domina (70–85 %)** y **terracota acentúa (15–30 %)**. El papel no cuenta como tinta (meta del sistema documentado). |
| **Idioma de UI** | Español, conservando los términos técnicos de la skill en inglés. |
| **Stack** | React 18 · TypeScript · Vite 7 (plugin `vite:singlefile`) · Tailwind CSS v4 · lucide-react (iconos) · Google Fonts. |

### Idioma de diseño (pilares)

1. **Papel primero** — el fondo es sustrato visible, nunca un lavado digital.
2. **Dos tintas con roles** — cobalto estructura y jerarquía; terracota anota, interrumpe y marca acción.
3. **Hairlines y retícula** — bordes de 1 px (`ink/10–15`) como “plegados” de página impresa.
4. **Gesto manual único** — una sola anotación circular terracota por héroe; marcas de registro puntuales.
5. **Tipo con tensión** — salto de escala dramático: display 5–12× sobre el microtexto mono.

---

## 2. Sistema de diseño

### 2.1 Tokens de color (`@theme` en `src/index.css`)

| Token | Hex | Rol |
| --- | --- | --- |
| `paper` | `#FAFAF7` | Fondo principal (sustrato) |
| `parch` | `#F5F1E8` | Beige pálido — tarjetas cálidas, pie de figura |
| `mist` | `#E9E9E5` | Gris frío — zonas de sección alternas (`mist/30`), hover suave |
| `cobalt` | `#2148B8` | **Tinta dominante** — titulares, banda marquee, detalles |
| `cobalt-deep` | `#16307F` | Bordes de la banda cobalt |
| `cobalt-soft` | `#7FA0E8` | Acentos legibles sobre fondo oscuro (`ink`) |
| `terra` | `#C65F38` | **Tinta de acento** — índices, CTA activo, barra de progreso, anotaciones |
| `terra-soft` | `#E08E68` | Terra legible sobre fondo oscuro |
| `oxblood` | `#8F3434` | (token reservado) |
| `ink` | `#20242A` | Texto principal y fondo de la sección documento |
| `lead` | `#5A6070` | Texto terciario / microcopy |

Opacidades auxiliares: `ink/70`, `ink/60`, `ink/50`, hairlines `ink/10–20`, `paper/15–40` en modo oscuro.

### 2.2 Tipografía

| Familia | Clase Tailwind | Uso | Notas |
| --- | --- | --- | --- |
| **Fraunces** (300–900, itálica, opsz 9–144) | `font-display` | Títulos emocionales en itálica ligera, numerales fantasma, comillas | `font-light italic`, `em` dentro de H2 |
| **Space Grotesk** (400–700) | `font-grot` | Cuerpo, H1/H2/H3, stats, marca | `font-bold` con `tracking-[-0.03em]` en display |
| **IBM Plex Mono** (400–600, itálica) | `font-mono` | Navegación, metadatos, chips, código, líneas del documento | mayúsculas + `tracking-[0.14em–0.3em]` |

**Escala tipográfica (responsive, `clamp`)**

| Elemento | Tamaño |
| --- | --- |
| H1 héroe / ghost footer | `clamp(3.6rem, 10.5vw, 9.5rem)` / `clamp(3.4rem, 13vw, 12rem)` |
| H2 de sección | `clamp(2rem, 4.5vw, 3.4rem)` |
| Stats | `2xl → 32px` |
| Cuerpo | `15px → base`, leading `relaxed` |
| Mono meta | `10–13px` |

### 2.3 Texturas y motivos

- **Grano de papel global** — `body::after` fijo a pantalla completa con ruido `feTurbulence` embebido como SVG data-URI, `opacity: .5`, `mix-blend-mode: multiply`, `z-index 80`, `pointer-events: none`.
- **Tramas halftone** — utilidades `.halftone` (puntos cobalto de 1.15 px / malla 9 px) y `.halftone-terra` (1.1 px / 8 px), atenuadas con máscara radial (`mask-image: radial-gradient(...)`) para fundirse hacia el papel. Variante `.dots-on-dark` para puntos de papel sobre bloques de tinta.
- **Marcas de registro** (`RegMark`) — SVG de cruz + círculo calado, posicionado en las 4 esquinas del póster del héroe y en la tarjeta de disparadores.
- **Anotación manual** — elipse terracota irregular (SVG con `stroke-dasharray` y rotación −7°) sobre el póster, con animación `float-y` (5 s, translación vertical ±6 px).
- **Hairlines** — retícula fantasma de 4 columnas en el héroe (`border-l ink/[0.06]`) y divisores `border-ink/10–15` en todas las secciones.
- **Sombra de imprenta** — el CTA principal usa sombra dura `6px 6px 0 0 cobalt` que colapsa a `3px 3px` en hover (gesto de “plancha”).

### 2.4 Retícula y espaciado

- Contenedor: `max-w-[1400px] mx-auto`, padding `px-6 md:px-8`.
- Ritmo vertical de sección: `py-24 md:py-32`.
- Rejillas: `lg:grid-cols-12` (héroe 7/5, sistema 7/4, tintas 5/7).
- Anclas con compensación de barra fija: `scroll-mt-24`.
- Sélection personalizada: fondo `cobalt`, texto `paper`.

---

## 3. Estructura de la página (orden de secciones)

### 0. `ScrollProgress`
Barra fija superior de 3 px (`bg-terra`, `z-70`) cuyo ancho sigue el scroll vía `scaleX(porcentaje)` con listener pasivo.

### 1. `TopBar`
Fija (`h-14`, `bg-paper/85 backdrop-blur`, hairline inferior).
- Izquierda: marca — SVG de dos círculos superpuestos (cobalto + terracota) + `mono·color` (Space Grotesk semibold) + `/ skill.md` en mono.
- Centro (≥ lg): navegación ancla — `Sistema · Tintas · Documento · Instalar`, mono 11 px, hover cobalto.
- Derecha: enlace **DESIGN.md** (descarga), icono GitHub y `DownloadButton` compacto (`bg-ink`, etiqueta `SKILL.md ↓`).

### 2. `Hero` (`pt-28 md:pt-36`)
Decoración: hairlines de columna, campo halftone superior-derecho enmascarado.
- **Columna editorial (7/12)** — eyebrow con `RegMark` terracota (`repo / yanliudesign — skill lista para usar`); H1 apilado con ligero solape: `MONO·` (Space Grotesk 900, cobalto) + `color.*` (Fraunces itálica, ink, asterisco terracota); párrafo descriptivo; nota de versión/licencia; CTAs (`DownloadButton` con sombra dura + enlace “Ver el documento” con `ArrowDown`); chips de metadatos: `v1.2.0 · 406 líneas · 34 KB · text/markdown · MIT*`.
- **Columna visual (5/12)** — figura con el póster generado por IA (`hero-poster.jpg`, `aspect-[3/4]`), marco hairline desplazado (`-right-5 -top-5`), marcas de registro en esquinas, anotación elíptica terracota flotante, caption rotada −90° (`fig. 01 — salida de ejemplo · cobalt + terracotta`), hover `−translate-y-1.5`.

### 3. `Marquee`
Banda cobalto (`border-y cobalt-deep`, texto papel): 9 ítems (`skill.md lista · one ink · two plates · halftone · risograph · 25–55% papel vacío · duotone · editorial grid · 3:4 vertical`) separados por icono `Asterisk` terracota. Animación `marquee` 30 s lineal infinita con contenido duplicado (`aria-hidden`) y **pausa en hover**.

### 4. `Stats`
Rejilla 2×2 → 4 columnas con hairlines: `1.2.0` (versión), `SKILL.md` (archivo), `406 / 34 KB` (líneas/peso), `MIT` (licencia). Valores Space Grotesk semibold + etiqueta mono terracota.

### 5. `#sistema` — “01 / Cómo trabaja la skill”
- `SectionHeader` (índice mono terracota + título grot + itálica Fraunces cobalto + nota derecha).
- 5 pasos en filas con hairline: numeral fantasma Fraunces itálica (`cobalt/30`, a 3xl/4xl) que vira a terracota en hover; título + descripción; hover de fila `bg-mist/40`.
- Columna lateral (4/12): tarjeta beige `disparadores de ejemplo` con 3 citas reales del README en mono itálica, `RegMark` en esquina y nota de uso.

### 6. `#tintas` — “02 / Sistema de tintas” (fondo `mist/30`)
- **8 placas de una tinta** — rejilla `gap-px` hairline; cada celda: bloque de color `h-24` con overlay de puntos, al hacer **clic copia el hex** (feedback *copiado* + icono `Check`), nombre + hex + uso editorial.
- **3 sustratos adaptativos** — filas con muestra 9×9 enmarcada, nombre/uso y `CopyButton` solo-icono.
- **9 recetas de dos tintas** — círculos superpuestos (segundo círculo `-ml-3 mix-blend-multiply`) + nombre + hexes con el signo `+` en terracota; copia el par completo. Nota de reparto de placas `70–85 % / 15–30 %`.

### 7. `#documento` — “03 / El archivo, íntegro” (sección oscura `bg-ink`)
- Cabecera: título con itálica `cobalt-soft`, a la derecha **“Copiar contenido”** (borde `paper/25`) y `DownloadButton` en papel.
- **Panel** con borde `paper/15`:
  - *Toolbar*: icono `FileText` terracota + `SKILL.md` + metadatos (`text/markdown · utf-8`) + contadores (`líneas` dinámico / `34 KB`).
  - *Cuerpo*: `max-h-[68vh]` con scroll propio (`doc-scroll`, scrollbar fino claro). Carga por `fetch('/download/SKILL.md')`: mientras tanto **esqueletos `animate-pulse`**; en error, mensaje con el botón de descarga como vía alternativa.
  - **Coloración por línea**: frontmatter atenuado (`paper/35`), encabezados `#` en `terra-soft` semibold, citas `>` en `cobalt-soft` itálica, resto `paper/85`; números de línea 10 px `paper/25`, no seleccionables.
  - Degradado inferior `from-ink` como fundido de lectura.
- Nota de procedencia (repo/rama/copia local).

### 8. `#instalar` — “04 / Instalación en dos pasos”
Dos tarjetas a columnas gemelas:
- **Paso 01 — clonar**: `pre` con el comando `git clone … ~/.claude/skills/mono-color` coloreado por tokens (prompt gris, URL cobalto, destino terracota) + `CopyButton`; pie con la alternativa manual (dejar el `.md` descargado en la carpeta de skills).
- **Paso 02 — activar** (fondo `parch/50`): cita disparadora con comilla gigante Fraunces terracota + `CopyButton`; pie: otros agentes pueden cargar el SKILL.md directamente.

### 9. `Footer`
- Texto fantasma gigante `SKILL.MD` con contorno (`text-outline` → `-webkit-text-stroke: 1.5–2 px cobalt`).
- Fila de créditos: autoría (Yan Liu — Dreameryanyan, página no oficial) · enlace interno **DESIGN.md** (descarga) · enlaces externos (Repositorio / LinkedIn / X con iconos SVG propios de marca y `ArrowUpRight`) · nota © 2026 Yan Liu.

---

## 4. Inventario de componentes (`src/components.tsx`)

| Componente | Comportamiento |
| --- | --- |
| `Reveal` | `IntersectionObserver` (threshold `.12`, `rootMargin -8%`); añade `.in` una vez y desconecta. Transición `opacity + translateY(30px)` en `0.9 s cubic-bezier(.22,1,.36,1)` con `transition-delay` por prop. |
| `CopyButton` | `navigator.clipboard` con fallback `execCommand`; estado *copiado* 1.8 s; variante `iconOnly`; etiquetas configurables (es). |
| `DownloadButton` | Máquina de estados `idle → busy → done`: fetch a `/download/SKILL.md`, descarga por `Blob` + `a[download="SKILL.md"]` con `revokeObjectURL`; overlay terracota que sube (`translate-y`) al completarse; icono `Download` (rebote en busy) / `Check`; vuelve a idle a los 2.6 s. |
| `downloadSkill()` | Helper asíncrono con fallback a ancla directa. |
| `RegMark` | SVG de marca de registro (círculo + cruceta), `currentColor`. |
| `SectionHeader` | Cabecera canónica de sección: índice mono terracota, título `font-grot` con `em` Fraunces cobalto, slot `right` para nota, hairline inferior. |

Iconografía: `lucide-react` (`ArrowDown`, `ArrowUpRight`, `Asterisk`, `Check`, `Copy`, `Download`, `FileText`) + SVGs inline propios para GitHub y LinkedIn en `App.tsx`.

---

## 5. Datos del frontend (`src/App.tsx`)

| Conjunto | Contenido |
| --- | --- |
| `INKS` (8) | Una tinta: Cobalt/Ultramarine `#2148B8`, Royal Blue `#2058D4`, Botanical Green `#008A4B`, Mint Green `#5EB783`, Terracotta `#C65F38`, Signal Red `#C83232`, Aubergine `#63365F`, Charcoal `#30343A` (con uso editorial por tinta). |
| `SUBSTRATES` (3) | Neutral White `#FAFAF7`, Cool Gray `#E9E9E5`, Pale Beige `#F5F1E8`. |
| `PAIRS` (9) | Recetas de dos tintas con hexes exactos (Cobalt + Terracotta, Powder Blue + Signal Red, etc.). |
| `STEPS` (5) | Flujo: leer entrada → elegir layout → asignar placas → componer → generar e inspeccionar. |
| `TRIGGERS` (3) | Prompts de activación reales del README. |
| `MARQUEE` (9) | Frases del vocabulario de la skill. |
| Constantes | `REPO`, `INSTALL_CMD`, `SKILL_URL = /download/SKILL.md`, `SKILL_SIZE = 34 KB`. |
| Estado | `DocPreview` mantiene el texto del `.md` (fetch + split por líneas) y bandera de error. |

---

## 6. Interacciones y movimiento

- **Scroll**: barra de progreso terracota; `scroll-behavior: smooth`; anclas con `scroll-mt-24` para no quedar bajo la barra fija.
- **Reveal escalonado**: delays de 50–320 ms por elemento dentro de cada bloque.
- **Marquee** infinito, `animation-play-state: paused` en hover.
- **Micro-hover**: flechas que se desplazan (CTA, enlaces externos), CTA cuya sombra dura colapsa, filas de pasos con fondo, numerales que cambian de tinta, figura del héroe que “flota” (−6 px).
- **Ambient**: `float-y` en la anotación; esqueletos pulsantes durante la carga del documento.

---

## 7. Assets

| Archivo | Ruta servida | Detalle |
| --- | --- | --- |
| `SKILL.md` | `/download/SKILL.md` | 34 KB · 406 líneas · text/markdown |
| `DESIGN.md` | `/download/DESIGN.md` | Este documento |
| `hero-poster.jpg` | `/images/hero-poster.jpg` | Póster IA dos-tintas (ciclista halftone cobalto + anotación terracota), 3:4 |
| Favicon | data-URI | Dos círculos superpuestos cobalto/terracota |
| Fuentes | Google Fonts | Fraunces · Space Grotesk · IBM Plex Mono (`display=swap`) |

---

## 8. CSS global (`src/index.css`)

- `@theme`: tokens de color, familias, `animate-marquee` (+`@keyframes`) y `animate-spin-slow`.
- `@layer base`: `html { scroll-behavior: smooth }`, `body` con fondo papel + Space Grotesk + `overflow-x: clip`, `::selection` cobalto/papel.
- Utilidades planas: grano (`body::after`), `.halftone`, `.halftone-terra`, `.dots-on-dark`, `.reveal`/`.in`, `.text-outline` (stroke 1.5 → 2 px), `.doc-scroll` (scrollbar WebKit + Firefox), `@keyframes float-y`.

---

## 9. Accesibilidad

- Botones con `type="button"`; acciones solo-icono con `aria-label`.
- Elementos decorativos con `aria-hidden`; fila duplicada del marquee excluida del árbol de accesibilidad.
- `alt` descriptivo en el póster del héroe.
- Contraste cuidado en modo oscuro: textos `paper/85`, acentos `terra-soft`/`cobalt-soft`.
- *Pendiente intencional*: respeta parcialmente `prefers-reduced-motion` (punto de mejora documentado).

---

## 10. Responsive

| Rango | Cambios clave |
| --- | --- |
| `< sm` | Columnas únicas; chips envolventes; marca de línea oculta en TopBar. |
| `sm – lg` | Stats 2×2; swatches 2 columnas; recetas 2 columnas. |
| `< lg` | Navegación central oculta; menú de anclas accesible por secciones. |
| `≥ lg` | Rejillas 12 columnas completas; hairlines de columna en héroe; stats en 4; documento con margen amplio. |

---

## 11. Build y distribución

- `vite:singlefile` inyecta JS+CSS en `dist/index.html` (~291 KB, gzip ~87 KB).
- `public/` se copia íntegra a `dist/` (`download/`, `images/`).
- Verificado con `npm run build` (Vite 7).

---

*Generado como registro vivo del estado del frontend — actualizar junto con cambios en `src/App.tsx`, `src/components.tsx` y `src/index.css`.*
