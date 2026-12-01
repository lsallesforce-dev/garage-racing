// lib/post-direct.ts
// Post e story no direct: lê o que a Meta manda e monta o MESMO contexto que o
// WhatsApp já usa ([Contexto do link: …]). Sem regra própria no pipeline. Puro (sem banco e sem rede): dá pra testar com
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

/**
 * O mesmo bloco que o webhook do WhatsApp injeta quando o cliente cita um anúncio.
 * Carro da loja: com o código (#XXXXXX), que o passo 6a2 resolve por identidade.
 * Vendido ou não identificado: sem aspas e sem código, então nenhum passo liga a
 * conversa a um carro; a IA lê o texto e segue a regra que já existe.
 */
export function contextoDaRef(rede: "instagram" | "facebook", carro: CarroDaMarca | null, vendido = false): string {
  const onde = `post do ${rede === "facebook" ? "Facebook" : "Instagram"}`;
  if (!carro) return `[Contexto do link: ${onde}]`;
  const nome = limpo([carro.marca, carro.modelo, carro.ano_modelo || carro.ano].filter(Boolean).join(" "));
  return vendido ? `[Contexto do link: ${onde}, ${nome}]` : `[Contexto do link: "#${codigoDoCarro(carro.id)} ${nome}"]`;
}
