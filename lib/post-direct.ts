// lib/post-direct.ts
// Post e story no direct: o que a Meta manda, a marca que vai pro histórico e a
// leitura dela no pipeline. Puro (sem banco e sem rede): dá pra testar com
// payload montado.

export interface RefMidia {
  tipo: "post" | "story";
  /** Id da mídia. null = a Meta mandou o anexo sem id nenhum. */
  id: string | null;
  /** Veio como LINK no texto (teste real de 01/12, APROVE): chave do endereço. */
  chave?: string;
}

// ─── Link de post no texto ────────────────────────────────────────────────────
// instagram.com/p|reel|reels|tv/<código>, com ou sem usuário no caminho, e
// instagram.com/stories/<usuário>/<id>; posts, vídeos, reels e fotos do Facebook.
const URL_REDE = /(?<![\w./@-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.watch)\/[^\s<>"'\])]*/gi;

/** Chave do post: "ig:<código>", "igs:<id do story>" ou "fb:<id>". null = não é link de post. */
export function chaveDoLink(url: string): string | null {
  const u = String(url ?? "").trim().replace(/[.,;!?]+$/, "");
  const m = u.match(/^(?:https?:\/\/)?((?:[\w-]+\.)*)(instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.watch)\/([^?#]*)(?:\?([^#]*))?/i);
  if (!m) return null;
  const host = m[2].toLowerCase(), caminho = m[3], query = m[4] ?? "";
  if (host.startsWith("instagr")) {
    const story = caminho.match(/^stories\/[^/]+\/(\d{6,})/i)?.[1];
    if (story) return `igs:${story}`;
    const cod = caminho.match(/^(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]{5,})\/?/i)?.[1];
    return cod ? `ig:${cod}` : null;                // o código diferencia maiúscula
  }
  const par = (k: string) => query.match(new RegExp(`(?:^|&)${k}=([\\w-]+)`))?.[1] ?? null;
  const id =
    caminho.match(/^\d+_(\d{6,})/)?.[1] ??         // formato que o AutoZap grava
    caminho.match(/\/posts\/(?:[^/]+\/)?(\w{6,})/)?.[1] ??
    caminho.match(/^(?:reel|videos?)\/(\d{6,})/)?.[1] ??
    caminho.match(/\/videos\/(?:[^/]+\/)?(\d{6,})/)?.[1] ??
    caminho.match(/^share\/(?:[pvr]\/)?(\w{6,})/)?.[1] ??
    (host === "fb.watch" ? caminho.match(/^([\w-]{5,})/)?.[1] : null) ??
    (/^(permalink|story)\.php/.test(caminho) ? par("story_fbid") : null) ??
    (/^photo(\.php)?\/?$/.test(caminho) ? par("fbid") : null) ??
    (/^watch\/?$/.test(caminho) ? par("v") : null);
  return id ? `fb:${id}` : null;
}

/** Links de post do texto e o texto sem eles. Outros links (vitrine, ML) ficam. */
export function separarLinks(texto: string): { refs: RefMidia[]; resto: string } {
  const refs: RefMidia[] = [];
  const resto = String(texto ?? "").replace(URL_REDE, (url) => {
    const chave = chaveDoLink(url);
    if (!chave) return url;
    if (!refs.some((r) => r.chave === chave)) refs.push({ tipo: chave.startsWith("igs:") ? "story" : "post", id: null, chave });
    return " ";
  });
  return { refs, resto: refs.length ? resto.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim() : String(texto ?? "") };
}

/** Endereço de Instagram/Facebook (perfil inclusive) não é nome de carro. */
export const semUrlDeRede = (texto: string): string =>
  String(texto ?? "").replace(URL_REDE, " ").replace(/\s+/g, " ").trim();

/** Um dos posts gravados no carro é exatamente este link? */
export const carroTemLink = (posts: any, chave: string): boolean =>
  Array.isArray(posts) && posts.some((p: any) => !!p?.permalink && chaveDoLink(String(p.permalink)) === chave);

// `share` é o formato antigo (a Meta parou em 01/02/2026), `ig_post` o atual.
const TIPOS_POST = new Set(["ig_post", "share", "ig_reel", "reel"]);
const TIPOS_STORY = new Set(["ig_story", "story"]);

const idDoPayload = (p: any): string | null => {
  const direto = p?.ig_post_media_id ?? p?.reel_video_id ?? p?.ig_story_media_id ?? p?.story_media_id ?? p?.media_id ?? p?.id;
  if (direto && /^\d{6,}$/.test(String(direto))) return String(direto);
  // O payload documentado repete o id no endereço da prévia (asset_id=…).
  const daUrl = String(p?.url ?? "").match(/[?&]asset_id=(\d{6,})/)?.[1];
  return daUrl ?? null;
};

/** Posts e stories citados numa mensagem, na ordem, sem repetir (share + ig_post do mesmo post). */
export function refsDaMensagem(msg: any): RefMidia[] {
  const out: RefMidia[] = [];
  const storyId = msg?.reply_to?.story?.id;
  if (msg?.reply_to?.story) out.push({ tipo: "story", id: /^\d{6,}$/.test(String(storyId ?? "")) ? String(storyId) : null });
  for (const a of Array.isArray(msg?.attachments) ? msg.attachments : []) {
    const t = String(a?.type ?? "");
    const tipo = TIPOS_POST.has(t) ? "post" : TIPOS_STORY.has(t) ? "story" : null;
    if (!tipo) continue;
    out.push({ tipo, id: idDoPayload(a?.payload) });
  }
  const comId = out.filter((r, i) => r.id && out.findIndex((x) => x.id === r.id) === i);
  // Anexo sem id só conta quando não há outro do mesmo tipo identificado.
  const semId = out.filter((r) => !r.id && !comId.some((x) => x.tipo === r.tipo));
  return [...comId, ...semId.filter((r, i) => semId.findIndex((x) => x.tipo === r.tipo) === i)];
}

export interface CarroDaMarca { id: string; marca?: string | null; modelo?: string | null; ano?: any; ano_modelo?: any }

export const codigoDoCarro = (id: string): string => String(id).replace(/-/g, "").slice(0, 6).toUpperCase();

const limpo = (s: unknown) => String(s ?? "").replace(/["\[\]#\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/** Texto que entra no Chat e no histórico da IA. */
export function marcaDaRef(tipo: "post" | "story", carro: CarroDaMarca | null, terceiro = false): string {
  const acao = tipo === "story" ? "respondeu ao story" : "compartilhou o post";
  if (carro) {
    const nome = limpo([carro.marca, carro.modelo, carro.ano_modelo || carro.ano].filter(Boolean).join(" "));
    return `[Cliente ${acao} do carro "${nome}" #${codigoDoCarro(carro.id)}]`;
  }
  return terceiro
    ? `[Cliente ${acao} de outro perfil, que não é da loja]`
    : `[Cliente ${acao}, carro não identificado]`;
}

const MARCA = /\[Cliente (compartilhou o post|respondeu ao story)(?: do carro "([^"]*)" #([0-9A-Fa-f]{6})|( de outro perfil)[^\]]*|, carro não identificado)\]/g;

export interface BlocoMidia { tipo: "post" | "story"; nome: string | null; codigo: string | null; terceiro: boolean }

/** Blocos de post/story dentro do texto do turno, na ordem em que o cliente mandou. */
export function lerBlocosMidia(texto: string): BlocoMidia[] {
  return [...String(texto ?? "").matchAll(MARCA)].map((m) => ({
    tipo: m[1] === "respondeu ao story" ? "story" : "post",
    nome: m[2] ?? null,
    codigo: m[3] ? m[3].toLowerCase() : null,
    terceiro: !!m[4],
  }));
}

export interface BlocoResolvido extends BlocoMidia { situacao: "disponivel" | "vendido" | "sem_carro" }

/** Nota pro Gemini: de qual carro é cada post, na ordem, e o que ele pode dizer. */
export function notaDosBlocos(blocos: BlocoResolvido[]): string {
  if (!blocos.length) return "";
  const linhas = blocos.map((b, i) => {
    const oque = b.tipo === "story" ? "story" : "post";
    const n = blocos.length > 1 ? `${i + 1}º: ` : "";
    if (b.situacao === "disponivel") return `${n}${oque} do ${b.nome} — DISPONÍVEL, use os dados dele no contexto.`;
    if (b.situacao === "vendido")
      return `${n}${oque} do ${b.nome} — JÁ FOI VENDIDO (confirmado no cadastro da loja). Aqui vale uma exceção: DIGA que foi vendido. ` +
        `Não passe preço, km nem foto dele. Ofereça no máximo 2 opções parecidas que estejam no ÍNDICE DO ESTOQUE; se não houver parecida, pergunte o que ele procura.`;
    return b.terceiro
      ? `${n}${oque} de OUTRO perfil, não é da loja. Não confirme preço nem carro a partir dele: pergunte qual carro da loja interessa.`
      : `${n}${oque} sem carro identificado. NÃO adivinhe o carro. Não comente que recebeu link ou post: pergunte com naturalidade qual carro ele quer ver.`;
  });
  const fecho = blocos.length > 1
    ? " As palavras do cliente logo depois de cada um se referem àquele. Não troque um carro pelo outro."
    : " A mensagem do cliente se refere a ele.";
  return `\n[SISTEMA: o cliente mandou pelo direct: ${linhas.join(" ")}${fecho}]`;
}

/**
 * Sem carro identificado, tira o "vi que você mandou um link/post" da resposta
 * e garante a pergunta de qual carro é.
 */
export function semCitarLink(resposta: string): string {
  const limpa = resposta
    .replace(/(^|[.!?\n]\s*)[^.!?,\n]*\b(?:vi|recebi|notei|percebi|vejo)\b[^.!?,\n]*\b(?:links?|posts?|postage(?:m|ns)|publica[çc](?:ão|ao|ões|oes))\b[^.!?,\n]*[,.!]?\s*/gi, "$1")
    .trim();
  if (limpa === resposta.trim()) return resposta;
  const cap = limpa.replace(/(^|[.!?]\s+)([a-zà-ú])/g, (_m, a, b) => a + b.toUpperCase());
  return cap.includes("?") ? cap : `${cap} Qual carro você quer ver?`.trim();
}

/**
 * Resposta sobre carro vendido: garante que o cliente ouve que foi vendido e que
 * o preço do vendido não sai como oferta.
 */
export function garantirVendido(resposta: string, vendidos: { nome: string; preco: number | null }[], precosDoEstoque: number[]): string {
  if (!vendidos.length) return resposta;
  const cita = (p: number) => {
    const br = p.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    return resposta.includes(br) || new RegExp(`(^|\\D)${p}(\\D|$)`).test(resposta);
  };
  const precoVazou = vendidos.some((v) => v.preco && v.preco > 1000 && !precosDoEstoque.includes(v.preco) && cita(v.preco));
  const nomes = vendidos.map((v) => v.nome).join(" e ");
  const aviso = vendidos.length > 1
    ? `Os carros ${nomes} já foram vendidos.`
    : `O carro que você viu (${nomes}) já foi vendido.`;
  if (precoVazou) return `${aviso} Quer que eu te mostre opções parecidas que estão na loja?`;
  return /vendid[oa]/i.test(resposta) ? resposta : `${aviso} ${resposta}`.trim();
}
