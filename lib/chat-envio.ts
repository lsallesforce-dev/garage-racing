// Regras do envio pelo painel do Chat. Puro: roda no navegador e no servidor.

import { precosOferta } from "@/lib/oferta";

export type CanalEnvio = "whatsapp_avisa" | "whatsapp_meta" | "instagram" | "facebook";
export type TipoAnexo = "foto" | "video" | "audio" | "documento";
export type StatusEnvio = "enviada" | "entregue" | "lida" | "falhou";

export const NOME_DO_CANAL: Record<CanalEnvio, string> = {
  whatsapp_avisa: "WhatsApp", whatsapp_meta: "WhatsApp", instagram: "Instagram", facebook: "Messenger",
};

// ─── Anexos: o que cada canal aceita ─────────────────────────────────────────

const MB = 1024 * 1024;

const TIPOS: Record<string, { tipo: TipoAnexo; ext: string }> = {
  "image/jpeg": { tipo: "foto", ext: "jpg" },
  "image/png": { tipo: "foto", ext: "png" },
  "video/mp4": { tipo: "video", ext: "mp4" },
  "audio/mpeg": { tipo: "audio", ext: "mp3" },
  "audio/ogg": { tipo: "audio", ext: "ogg" },
  "audio/mp4": { tipo: "audio", ext: "m4a" },
  "audio/aac": { tipo: "audio", ext: "aac" },
  "audio/amr": { tipo: "audio", ext: "amr" },
  "audio/wav": { tipo: "audio", ext: "wav" },
  "application/pdf": { tipo: "documento", ext: "pdf" },
};

// Navegadores dão nomes diferentes pro mesmo formato.
const APELIDOS: Record<string, string> = {
  "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/mp3": "audio/mpeg",
  "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/opus": "audio/ogg",
  "audio/x-aac": "audio/aac", "image/jpg": "image/jpeg",
};

/** Resposta citada sem o recurso nativo: o trecho vai no próprio texto. */
export function textoCitado(trecho: string, texto: string): string {
  const curto = trecho.replace(/\s+/g, " ").trim().slice(0, 160);
  return `“${curto}”\n${texto}`;
}

export const mimeNormalizado = (mime: string): string => {
  const m = String(mime ?? "").toLowerCase().split(";")[0].trim();
  return APELIDOS[m] ?? m;
};

const LIMITES: Record<CanalEnvio, Partial<Record<TipoAnexo, { mb: number; mimes: string[] }>>> = {
  whatsapp_meta: {
    foto: { mb: 5, mimes: ["image/jpeg", "image/png"] },
    video: { mb: 16, mimes: ["video/mp4"] },
    audio: { mb: 15, mimes: ["audio/mpeg", "audio/ogg", "audio/mp4", "audio/aac", "audio/amr"] },
    documento: { mb: 15, mimes: ["application/pdf"] },
  },
  whatsapp_avisa: {
    foto: { mb: 5, mimes: ["image/jpeg", "image/png"] },
    video: { mb: 16, mimes: ["video/mp4"] },
    audio: { mb: 15, mimes: ["audio/mpeg", "audio/ogg", "audio/mp4", "audio/aac", "audio/amr", "audio/wav"] },
    documento: { mb: 15, mimes: ["application/pdf"] },
  },
  instagram: {
    foto: { mb: 8, mimes: ["image/jpeg", "image/png"] },
    video: { mb: 25, mimes: ["video/mp4"] },
    // OGG é convertido pra M4A no servidor (lib/chat-audio.ts).
    audio: { mb: 15, mimes: ["audio/mp4", "audio/aac", "audio/wav", "audio/ogg"] },
  },
  facebook: {
    foto: { mb: 8, mimes: ["image/jpeg", "image/png"] },
    video: { mb: 25, mimes: ["video/mp4"] },
    audio: { mb: 15, mimes: ["audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/ogg"] },
    documento: { mb: 15, mimes: ["application/pdf"] },
  },
};

export type RegraAnexo =
  | { ok: true; tipo: TipoAnexo; ext: string; mime: string }
  | { ok: false; erro: string };

export function regraAnexo(canal: CanalEnvio, mimeBruto: string, bytes: number): RegraAnexo {
  const mime = mimeNormalizado(mimeBruto);
  const rede = NOME_DO_CANAL[canal];
  const info = TIPOS[mime];
  if (!info) return { ok: false, erro: "Esse tipo de arquivo não é aceito. Envie foto (JPG/PNG), vídeo MP4, áudio ou PDF." };
  const limite = LIMITES[canal][info.tipo];
  if (!limite) return { ok: false, erro: `O ${rede} não aceita PDF. Mande como foto ou use outro canal.` };
  if (!limite.mimes.includes(mime)) {
    return { ok: false, erro: `O ${rede} não aceita este formato de ${info.tipo === "audio" ? "áudio" : info.tipo} (.${info.ext}). Formatos aceitos: ${limite.mimes.map((m) => "." + TIPOS[m].ext).join(", ")}.` };
  }
  if (!(bytes > 0)) return { ok: false, erro: "Arquivo vazio." };
  if (bytes > limite.mb * MB) {
    return { ok: false, erro: `Arquivo de ${(bytes / MB).toFixed(1)} MB. O limite no ${rede} para ${info.tipo === "documento" ? "PDF" : info.tipo} é ${limite.mb} MB.` };
  }
  return { ok: true, tipo: info.tipo, ext: info.ext, mime };
}

/** Texto gravado na conversa quando o anexo vai sem legenda. */
export function rotuloDoAnexo(tipo: TipoAnexo, nome: string): string {
  if (tipo === "foto") return "📷 Foto";
  if (tipo === "video") return "📹 Vídeo";
  if (tipo === "audio") return "🎤 Áudio";
  return `📄 ${nome || "Documento.pdf"}`;
}

// ─── Status ──────────────────────────────────────────────────────────────────

/** De quais status a mensagem pode PASSAR para `novo` (webhooks chegam fora de ordem). */
export function statusAnteriores(novo: StatusEnvio): StatusEnvio[] {
  if (novo === "entregue") return ["enviada"];
  if (novo === "lida") return ["enviada", "entregue"];
  if (novo === "falhou") return ["enviada"];
  return [];
}

/** Motivo em português da falha que a Cloud API informa depois, por webhook. */
export function motivoMeta(codigo: number | string | undefined, detalhe?: string): string {
  const conhecidos: Record<string, string> = {
    "131047": "Passaram mais de 24h desde a última mensagem do cliente. Só um modelo aprovado entrega.",
    "131026": "O número não recebeu: pode não ter WhatsApp ou estar com o app desatualizado.",
    "131049": "A Meta segurou a mensagem (limite de mensagens de marketing para este cliente).",
    "131042": "Problema de pagamento na conta do WhatsApp da loja.",
    "131053": "A Meta não conseguiu processar o arquivo enviado.",
    "131052": "A Meta não conseguiu baixar o arquivo enviado.",
    "130472": "A Meta não entregou (regra de teste para mensagens de marketing).",
  };
  const k = String(codigo ?? "");
  return conhecidos[k] ?? `${detalhe || "A Meta recusou a entrega."}${k ? ` (código ${k})` : ""}`;
}

// ─── Janela de 24h (só WhatsApp pela Meta) ───────────────────────────────────

export function janelaFechada(canal: CanalEnvio | null, ultimaDoCliente: string | null, agora: number): boolean {
  if (canal !== "whatsapp_meta") return false;
  if (!ultimaDoCliente) return true;
  return agora - new Date(ultimaDoCliente).getTime() > 24 * 3_600_000;
}

// ─── Modelo de retomada ──────────────────────────────────────────────────────
// Só vale modelo APROVADO cujo nome começa com "retomada": os demais modelos da
// loja são avisos ao gerente ou campanhas. Variáveis do corpo:
//   1 variável  → {{1}} nome da loja
//   2 variáveis → {{1}} primeiro nome do cliente, {{2}} nome da loja

export type ModeloRetomada = { nome: string; idioma: string; texto: string; params: string[] };

export function modelosDeRetomada(
  templates: any[], nomeCliente: string | null, nomeLoja: string,
): ModeloRetomada[] {
  const primeiro = String(nomeCliente ?? "").trim().split(/\s+/)[0] || "tudo bem";
  const loja = nomeLoja.trim() || "nossa loja";
  const out: ModeloRetomada[] = [];
  for (const t of templates ?? []) {
    if (t?.status !== "APPROVED" || t?.language !== "pt_BR" || !/^retomada/.test(String(t?.name))) continue;
    const comps: any[] = t.components ?? [];
    const corpo = String(comps.find((c) => c?.type === "BODY")?.text ?? "");
    // Cabeçalho de mídia ou variável fora do corpo precisaria de dado que não temos.
    const outros = comps.filter((c) => c?.type !== "BODY");
    if (!corpo || /\{\{/.test(JSON.stringify(outros)) || outros.some((c) => c?.type === "HEADER" && c?.format !== "TEXT")) continue;
    const vars = new Set(corpo.match(/\{\{\s*\d+\s*\}\}/g) ?? []).size;
    if (vars > 2 || /\{\{\s*[a-z_]/i.test(corpo)) continue;
    const params = vars === 2 ? [primeiro, loja] : vars === 1 ? [loja] : [];
    const texto = corpo.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => params[Number(n) - 1] ?? "");
    out.push({ nome: t.name, idioma: t.language, texto, params });
  }
  return out;
}

// ─── Carro do estoque ────────────────────────────────────────────────────────

export const FOTOS_POR_CARRO = 4;
export const COLUNAS_CARRO_CHAT =
  "id, marca, modelo, versao, ano, ano_modelo, quilometragem_estimada, preco_sugerido, preco_de, fotos, capa_marketing_url";

export function fotosDoCarro(v: any): string[] {
  const fotos = (Array.isArray(v?.fotos) ? v.fotos : []).filter((u: unknown) => typeof u === "string" && u.startsWith("https://"));
  if (fotos.length) return fotos.slice(0, FOTOS_POR_CARRO);
  const capa = String(v?.capa_marketing_url ?? "");
  return capa.startsWith("https://") ? [capa] : [];
}

export function nomeDoCarro(v: any): string {
  const modelo = String(v?.modelo ?? "").trim();
  const versao = String(v?.versao ?? "").trim();
  return [v?.marca, modelo, versao && !modelo.toLowerCase().includes(versao.toLowerCase()) ? versao : ""]
    .map((s) => String(s ?? "").trim()).filter(Boolean).join(" ");
}

/** Só o que está no cadastro: campo vazio não aparece. */
export function textoDoCarro(v: any, vitrine: string | null): string {
  const reais = (n: number) => `R$ ${n.toLocaleString("pt-BR")}`;
  const anos = [v?.ano, v?.ano_modelo].filter(Boolean).map(String);
  const ano = anos.length === 2 && anos[0] !== anos[1] ? anos.join("/") : anos[anos.length - 1];
  const km = Number(v?.quilometragem_estimada ?? 0);
  const preco = Number(v?.preco_sugerido ?? 0);
  const oferta = precosOferta(v);
  return [
    nomeDoCarro(v),
    ano ? `Ano: ${ano}` : "",
    km > 0 ? `Km: ${km.toLocaleString("pt-BR")}` : "",
    oferta ? `Preço: de ${reais(oferta.de)} por ${reais(oferta.por)}` : preco > 0 ? `Preço: ${reais(preco)}` : "",
    vitrine ? `Mais fotos: ${vitrine}/${v.id}` : "",
  ].filter(Boolean).join("\n");
}
