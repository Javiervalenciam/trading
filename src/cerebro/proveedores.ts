/**
 * Proveedores de IA (modelos de lenguaje) para el comité de analistas.
 *
 *   ProveedorGemini            Google AI Studio (tiene capa gratuita).
 *   ProveedorCompatibleOpenAI  Cualquier API con el formato de OpenAI:
 *                              OpenAI, OpenRouter (incluye modelos Hermes),
 *                              Groq, OpenCode Zen, o un servidor LOCAL (Ollama, LM Studio,
 *                              un agente Hermes en tu PC...).
 *
 * Seguridad:
 *   - Hosts en lista blanca, fijos en el código. https obligatorio salvo localhost.
 *   - La clave va SOLO en cabeceras, nunca en la URL; se redacta de los logs.
 *   - Lo que devuelve el modelo es TEXTO NO CONFIABLE: el comité lo valida
 *     contra un esquema estricto y lo acota antes de usarlo.
 */

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const HOSTS_IA_PERMITIDOS: readonly string[] = [
  "generativelanguage.googleapis.com",
  "api.openai.com",
  "openrouter.ai",
  "api.groq.com",
  "opencode.ai",
  // Proveedores de terceros que el usuario usa con su agente Hermes (añadidos a petición suya
  // tras probarlos: solo reciben números públicos de mercado, nunca secretos del bot).
  "api.river.ai",
  "api.hcnsec.cn",
  "zro.moonmath.ai",
  "freemodel.in",
  "localhost",
  "127.0.0.1",
];

const MODELO_VALIDO = /^[\w.\-:/]{1,100}$/;

export class ErrorLimiteIA extends Error {}

export interface ProveedorIA {
  /** Nombre legible, p. ej. "Gemini (gemini-flash-latest)". */
  readonly nombre: string;
  /** Pide una respuesta en JSON. Devuelve el objeto ya parseado (no validado). */
  pedirJSON(sistema: string, usuario: string): Promise<unknown>;
  /** Consumo acumulado desde que arrancó el bot (si el proveedor lo informa). */
  readonly consumo?: Consumo;
}

export interface Consumo {
  llamadas: number;
  tokensEntrada: number;
  tokensSalida: number;
}

/** Tope de tokens de RESPUESTA por llamada. La respuesta esperada ocupa ~40 tokens. */
export const MAX_TOKENS_RESPUESTA = 120;

const nuevoConsumo = (): Consumo => ({ llamadas: 0, tokensEntrada: 0, tokensSalida: 0 });

/** Comprueba una URL base de proveedor. Devuelve el motivo si no es válida. */
export function motivoUrlInvalida(base: string): string | null {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return "no es una URL válida";
  }
  if (!HOSTS_IA_PERMITIDOS.includes(u.hostname)) {
    return `el host "${u.hostname}" no está en la lista blanca (${HOSTS_IA_PERMITIDOS.join(", ")})`;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return "debe usar https (http solo en localhost)";
  if (u.username || u.password) return "no debe llevar credenciales en la URL";
  return null;
}

function extraerJSON(texto: string): unknown {
  const limpio = texto.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(limpio);
  } catch {
    const m = /\{[\s\S]*\}/.exec(limpio);
    if (m) return JSON.parse(m[0]);
    throw new Error("La IA no devolvió JSON");
  }
}

async function comprobar(r: Response, quien: string): Promise<any> {
  if (r.status === 429) throw new ErrorLimiteIA(`${quien}: límite de peticiones alcanzado`);
  const cuerpo = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) throw new Error(`${quien}: HTTP ${r.status} ${String(cuerpo?.error?.message ?? "").slice(0, 160)}`);
  return cuerpo;
}

export class ProveedorGemini implements ProveedorIA {
  readonly nombre: string;
  readonly consumo = nuevoConsumo();
  private readonly http: FetchLike;

  constructor(
    private readonly clave: string,
    private readonly modelo = "gemini-flash-latest",
    private readonly timeoutMs = 30_000,
    fetchImpl?: FetchLike,
    /** Modelo más ligero al que pasar si el principal está saturado (503). "" = sin respaldo. */
    private readonly respaldo = "gemini-flash-lite-latest",
    private readonly maxTokens = MAX_TOKENS_RESPUESTA,
  ) {
    if (!clave || clave.length < 20) throw new Error("GEMINI_API_KEY vacía o no válida");
    if (!MODELO_VALIDO.test(modelo)) throw new Error("GEMINI_MODELO no válido");
    if (respaldo && !MODELO_VALIDO.test(respaldo)) throw new Error("GEMINI_MODELO_RESPALDO no válido");
    this.nombre = `Gemini (${modelo})`;
    this.http = fetchImpl ?? ((u, i) => fetch(u, i));
  }

  /** Si el modelo principal está saturado o falla el servidor, reintenta con el de respaldo. */
  async pedirJSON(sistema: string, usuario: string): Promise<unknown> {
    try {
      return await this.pedirA(this.modelo, sistema, usuario);
    } catch (e) {
      const saturado = /HTTP 5\d\d/.test(String((e as Error).message)) || (e as Error).name === "TimeoutError";
      if (!saturado || !this.respaldo || this.respaldo === this.modelo) throw e;
      return this.pedirA(this.respaldo, sistema, usuario);
    }
  }

  /** Si el modelo rechaza desactivar el "pensamiento", se deja de enviar esa opción. */
  private sinPensar = true;

  private async pedirA(modelo: string, sistema: string, usuario: string): Promise<unknown> {
    try {
      return await this.pedirUna(modelo, sistema, usuario);
    } catch (e) {
      if (!this.sinPensar || !/HTTP 400.*think/i.test(String((e as Error).message))) throw e;
      this.sinPensar = false;
      return this.pedirUna(modelo, sistema, usuario);
    }
  }

  private async pedirUna(modelo: string, sistema: string, usuario: string): Promise<unknown> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;
    const r = await this.http(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.clave },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sistema }] },
        contents: [{ role: "user", parts: [{ text: usuario }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: this.maxTokens,
          responseMimeType: "application/json",
          // Sin "pensar": los modelos 2.5+ gastan tokens razonando si no se limita.
          ...(this.sinPensar ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    this.consumo.llamadas++;
    const d = await comprobar(r, `Gemini (${modelo})`);
    this.consumo.tokensEntrada += Number(d?.usageMetadata?.promptTokenCount) || 0;
    this.consumo.tokensSalida += Number(d?.usageMetadata?.candidatesTokenCount) || 0;
    const texto = d?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
    return extraerJSON(texto);
  }
}

export class ProveedorCompatibleOpenAI implements ProveedorIA {
  readonly nombre: string;
  readonly consumo = nuevoConsumo();
  private readonly http: FetchLike;
  private readonly esOpenRouter: boolean;
  private readonly base: string;

  constructor(
    base: string,
    private readonly clave: string,
    private readonly modelo: string,
    private readonly timeoutMs = 30_000,
    fetchImpl?: FetchLike,
    private readonly maxTokens = MAX_TOKENS_RESPUESTA,
  ) {
    const motivo = motivoUrlInvalida(base);
    if (motivo) throw new Error(`IA_COMPATIBLE_URL: ${motivo}`);
    if (!MODELO_VALIDO.test(modelo)) throw new Error("IA_COMPATIBLE_MODELO no válido");
    this.base = base.replace(/\/+$/, "");
    this.nombre = `${new URL(this.base).hostname} (${modelo})`;
    this.esOpenRouter = new URL(this.base).hostname === "openrouter.ai";
    this.http = fetchImpl ?? ((u, i) => fetch(u, i));
  }

  async pedirJSON(sistema: string, usuario: string): Promise<unknown> {
    const r = await this.http(`${this.base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.clave ? { authorization: `Bearer ${this.clave}` } : {}),
      },
      body: JSON.stringify({
        model: this.modelo,
        temperature: 0.2,
        // Tope bajo a propósito: la respuesta cabe en ~40 tokens. Usa modelos que NO razonan.
        max_tokens: this.maxTokens,
        response_format: { type: "json_object" },
        // OpenRouter: si el modelo razona, que lo haga al mínimo y sin devolverlo.
        ...(this.esOpenRouter ? { reasoning: { effort: "low", exclude: true } } : {}),
        messages: [
          { role: "system", content: sistema },
          { role: "user", content: usuario },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    this.consumo.llamadas++;
    const d = await comprobar(r, this.nombre);
    this.consumo.tokensEntrada += Number(d?.usage?.prompt_tokens) || 0;
    this.consumo.tokensSalida += Number(d?.usage?.completion_tokens) || 0;
    return extraerJSON(String(d?.choices?.[0]?.message?.content ?? ""));
  }
}
