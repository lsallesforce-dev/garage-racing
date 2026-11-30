import { GoogleGenerativeAI, type GenerativeModel } from "@google/generative-ai";

const apiKey = process.env.GEMINI_API_KEY!;
const genAI = new GoogleGenerativeAI(apiKey);

// ─── IDs dos modelos — trocar SÓ aqui ──────────────────────────────────────
// Migrado de gemini-2.5-flash em 29/11/2026: o Google redireciona o 2.5 Flash pro
// 3.5 Flash-Lite em 01/12/2026 (mesmo preço). O 3.5 Flash-Lite é mais rígido:
//  - `thinkingBudget` numérico dá HTTP 400 → usar `thinkingConfig.thinkingLevel`
//    ("minimal" | "low" | "medium" | "high");
//  - `temperature`/`topP`/`topK` são ignorados → determinismo vem do prompt;
//  - requisição que TERMINA com turno "model" (prefill) dá HTTP 400;
//  - `candidateCount > 1` dá 400. `googleSearch` (grounding) funciona.
export const GEMINI_MODEL = "gemini-3.5-flash-lite";
// Fallback do 429. gemini-2.0-flash foi desligado (404 desde nov/2026).
export const GEMINI_FALLBACK_MODEL = "gemini-3.1-flash-lite";

/**
 * Nível de raciocínio SÓ da resposta principal do agente B2C (process-whatsapp).
 * null = padrão do modelo. Para ligar/reverter, troque só esta linha.
 */
export const AGENTE_THINKING_LEVEL: "minimal" | "low" | "medium" | "high" | null = null;
/** Pedaço do generationConfig do agente (vazio quando desligado). */
export const thinkingDoAgente = (nivel: typeof AGENTE_THINKING_LEVEL = AGENTE_THINKING_LEVEL): Record<string, unknown> =>
  nivel ? { thinkingConfig: { thinkingLevel: nivel } } : {};

/**
 * Trava contra o HTTP 400 "Requests ending with a model turn are not supported".
 * Se o `contents` de uma requisição terminar em turno "model" (ex.: correção
 * sintética anexada ao fim do histórico), acrescenta um turno "user" neutro.
 * Hoje nenhum caminho faz isso — é rede de segurança pra não cegar o agente.
 */
export function semPrefillDoModelo<T>(request: T): T {
  const r = request as any;
  const contents = r && typeof r === "object" && Array.isArray(r.contents) ? r.contents : null;
  if (!contents || contents.length === 0 || contents[contents.length - 1]?.role !== "model") return request;
  console.warn("⚠️ [gemini] requisição terminava com turno do modelo — anexando turno user neutro");
  return { ...r, contents: [...contents, { role: "user", parts: [{ text: "(continue)" }] }] };
}

/**
 * System instruction pras extrações/classificações em JSON. No 3.5 Flash-Lite a
 * `temperature` é ignorada, então o determinismo que o `temperature: 0` dava
 * tem que vir do prompt.
 */
export const JSON_ESTRITO =
  "Você é um extrator determinístico. Responda SOMENTE com um único objeto JSON válido, " +
  "exatamente no formato pedido, sem texto antes ou depois, sem markdown e sem comentários. " +
  "Para a mesma entrada, devolva sempre a mesma saída. Não invente: o que a entrada não traz é null.";

function comTrava(model: GenerativeModel): GenerativeModel {
  const original = model.generateContent.bind(model);
  model.generateContent = ((req: any, opts?: any) => original(semPrefillDoModelo(req), opts)) as any;
  return model;
}

export const geminiFlashSales = comTrava(genAI.getGenerativeModel(
  { model: GEMINI_MODEL },
  { apiVersion: "v1beta" }
));

// Fallback quando o principal atinge 429.
export const geminiFlashFallback = comTrava(genAI.getGenerativeModel(
  { model: GEMINI_FALLBACK_MODEL },
  { apiVersion: "v1beta" }
));

/**
 * JSON.parse tolerante à saída do Gemini. O modelo às vezes deixa caracteres de controle
 * CRUS (quebra de linha, tab) DENTRO das strings do JSON — ex: uma "resposta" com \n
 * literal — e o JSON.parse padrão rejeita com "Bad control character in string literal".
 * Aqui tentamos o parse normal e, se falhar, escapamos os control chars APENAS dentro de
 * strings (a quebra vira \n escapado, preservando o texto/as bolhas) e tentamos de novo.
 * Lança se ainda assim não for JSON válido — o chamador decide o fallback.
 */
export function parseGeminiJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === "\\") { out += ch; escaped = true; continue; }
      if (ch === '"') { inString = !inString; out += ch; continue; }
      if (inString && ch.charCodeAt(0) < 0x20) {
        if (ch === "\n") out += "\\n";
        else if (ch === "\r") out += "\\r";
        else if (ch === "\t") out += "\\t";
        else out += "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
        continue;
      }
      out += ch;
    }
    return JSON.parse(out);
  }
}

/**
 * Lê a resposta de um agente conversacional que DEVERIA vir em JSON com um campo
 * de texto (`campo`, ex. "resposta"). O 3.5 Flash-Lite às vezes ignora o
 * responseMimeType e devolve só a frase pro cliente ("Isso, ele é motor 2.0 flex
 * normal, não é híbrido...") — Carmatti 29/11. Ordem:
 *  1. JSON direto (parseGeminiJson);
 *  2. JSON embrulhado em texto/```json``` → recorta do 1º "{" ao último "}";
 *  3. linguagem natural sem cara de JSON → { [campo]: texto, _textoPuro: true }.
 * Lança só se for lixo (vazio, ou parece JSON quebrado — aí não dá pra mandar
 * pro cliente).
 */
export function parseGeminiJsonOuTexto(text: string, campo = "resposta"): any {
  const bruto = (text ?? "").trim();
  try {
    const j = parseGeminiJson(bruto);
    if (j && typeof j === "object") return j;
  } catch { /* segue */ }
  const ini = bruto.indexOf("{");
  const fim = bruto.lastIndexOf("}");
  if (ini >= 0 && fim > ini) {
    try {
      const j = parseGeminiJson(bruto.slice(ini, fim + 1));
      if (j && typeof j === "object") return j;
    } catch { /* segue */ }
  }
  const pareceJson = /^[{\[`]/.test(bruto) || new RegExp(`"${campo}"\\s*:`).test(bruto);
  if (!bruto || pareceJson || bruto.length > 2000) {
    throw new Error(`Saída do Gemini não é JSON nem texto aproveitável: ${bruto.slice(0, 120)}`);
  }
  return { [campo]: bruto, _textoPuro: true };
}

// Dimensão do vetor. TEM que bater com a coluna `veiculos.embedding`, que é
// vector(1536) desde a era OpenAI — por isso 1536 e não o default do modelo.
// gemini-embedding-001 é MRL: truncar pra 1536 é suportado oficialmente.
export const EMBEDDING_DIMS = 1536;
const EMBEDDING_MODEL = "gemini-embedding-001";

/**
 * Retorna o vetor de embedding ou null se indisponível.
 * null sinaliza explicitamente "busca semântica indisponível" — nunca retorna zeros
 * para não poluir o pgvector com vetores nulos que parecem válidos.
 *
 * ⚠️ Chamada via fetch, não pelo SDK: o @google/generative-ai 0.24.1 não tem
 * `outputDimensionality` no EmbedContentRequest e descarta o campo em silêncio —
 * voltariam 3072 dims que não entram na coluna vector(1536).
 *
 * Histórico: rodava em `text-embedding-005`, que é modelo do VERTEX AI e nunca
 * existiu nesta API — dava 404 em toda mensagem desde ~abril/2026 e a busca
 * semântica ficava desligada sem ninguém notar (a textual segurava sozinha).
 * `text-embedding-004` também já saiu do ar.
 */
export async function generateEmbedding(text: string): Promise<number[] | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBEDDING_MODEL}:embedContent?key=${apiKey}`;
  const body = JSON.stringify({
    model: `models/${EMBEDDING_MODEL}`,
    content: { parts: [{ text }] },
    outputDimensionality: EMBEDDING_DIMS,
  });

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

      if (!res.ok) {
        const detalhe = (await res.text()).slice(0, 200);
        // 404 = modelo fora do ar nesta key. Não adianta insistir — avisa alto,
        // porque foi exatamente assim que a semântica morreu calada da última vez.
        if (res.status === 404) {
          console.error(`🚨 Embedding: modelo ${EMBEDDING_MODEL} não existe nesta API key (404). Busca semântica DESLIGADA.`);
          return null;
        }
        if (res.status === 429 && attempt < 2) {
          const wait = (attempt + 1) * 2000;
          console.warn(`⏳ Embedding rate limit, aguardando ${wait}ms (tentativa ${attempt + 1}/3)`);
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        console.warn(`⚠️ Embedding falhou (HTTP ${res.status}): ${detalhe}`);
        return null;
      }

      const values: number[] | undefined = (await res.json())?.embedding?.values;
      if (!values || values.length === 0) return null;
      if (values.length !== EMBEDDING_DIMS) {
        // Guarda-chuva: dimensão errada quebraria o insert no pgvector com um
        // erro obscuro lá na frente. Melhor recusar aqui.
        console.error(`🚨 Embedding veio com ${values.length} dims, esperado ${EMBEDDING_DIMS}. Descartando.`);
        return null;
      }

      // Truncagem MRL desnormaliza o vetor. O match_veiculos usa distância de
      // cosseno (<=>), que é invariante a escala, então isso não muda ranking —
      // mas normalizar mantém os vetores comparáveis se um dia trocar o operador.
      const norma = Math.sqrt(values.reduce((s, v) => s + v * v, 0));
      return norma > 0 ? values.map((v) => v / norma) : values;
    } catch (error: any) {
      console.warn(`⚠️ Embedding indisponível (tentativa ${attempt + 1}/3):`, String(error).slice(0, 200));
      return null;
    }
  }
  return null;
}