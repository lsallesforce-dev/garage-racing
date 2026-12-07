// lib/instagram.ts
// Instagram como canal de atendimento: direct e comentários.
//
// Caminho: Facebook Login (o mesmo token de Página que já serve pra postar),
// Messenger Platform for Instagram. Tudo sai com o token da PÁGINA ligada à
// conta do Instagram — não existe token "do Instagram" nesse caminho.
//
// Permissões (App Review):
//   instagram_manage_messages → ler e responder direct
//   instagram_manage_comments → ler comentário, responder em público
//   pages_messaging           → resposta privada a comentário
//   pages_manage_metadata     → inscrever a Página no webhook
//
// Regras da Meta que este arquivo NÃO contorna:
//   - só dá pra escrever pra quem escreveu primeiro, até 24h depois da última
//     mensagem da pessoa (HUMAN_AGENT estica pra 7 dias, só atendimento humano);
//   - resposta privada a comentário: UMA mensagem, até 7 dias do comentário.
//
// O lead do Instagram não tem telefone. Em `leads.wa_id` ele é "ig:<IGSID>".

import { supabaseAdmin } from "@/lib/supabase-admin";
import { getClient } from "@/lib/redis";

const GRAPH_URL = "https://graph.facebook.com/v23.0";

/** Limite da Meta é 1000 bytes por mensagem; acento conta 2. */
const MAX_CHARS = 900;

export const IG_PREFIXO = "ig:";
/** Messenger (Página do Facebook): `leads.wa_id` = "fb:<PSID>". */
export const FB_PREFIXO = "fb:";

export type RedeSocial = "instagram" | "facebook";

export interface IgCreds {
  pageId: string;
  pageToken: string;
  /** ID da conta profissional do Instagram (o `entry.id` do webhook). */
  igId?: string | null;
}

export const ehLeadInstagram = (waId: string | null | undefined): boolean =>
  String(waId ?? "").startsWith(IG_PREFIXO);

export const igsidDoLead = (waId: string): string =>
  String(waId ?? "").slice(IG_PREFIXO.length);

export const waIdDoIgsid = (igsid: string): string => `${IG_PREFIXO}${igsid}`;

export const ehLeadFacebook = (waId: string | null | undefined): boolean =>
  String(waId ?? "").startsWith(FB_PREFIXO);

/** Lead do Instagram OU do Messenger: não tem telefone, a conversa é pela Página. */
export const ehLeadSocial = (waId: string | null | undefined): boolean =>
  ehLeadInstagram(waId) || ehLeadFacebook(waId);

/** Id do cliente na rede (IGSID ou PSID), sem o prefixo. */
export const idSocialDoLead = (waId: string): string =>
  String(waId ?? "").replace(/^(ig|fb):/, "");

export const waIdSocial = (rede: RedeSocial, id: string): string =>
  `${rede === "facebook" ? FB_PREFIXO : IG_PREFIXO}${id}`;

async function graph(
  path: string,
  token: string,
  init?: { method?: "GET" | "POST"; body?: object; query?: Record<string, string> },
): Promise<any> {
  const url = new URL(`${GRAPH_URL}${path}`);
  for (const [k, v] of Object.entries(init?.query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok || data?.error) {
    const msg = data?.error?.message ?? String(text).slice(0, 200);
    console.error(`❌ Instagram API ${path} → HTTP ${res.status}: ${String(msg).slice(0, 300)}`);
    throw new Error(`Instagram API ${res.status}: ${String(msg).slice(0, 200)}`);
  }
  return data;
}

// ─── Eco das próprias mensagens ───────────────────────────────────────────────
// O Instagram devolve pelo webhook (is_echo) TUDO que a conta envia: o que o
// lojista digita no app E o que este arquivo manda pela API. Só o primeiro é
// um humano assumindo a conversa. Cada envio daqui anota o id da mensagem; o
// webhook consulta antes de tratar o eco como takeover.

async function anotarEnvio(resposta: any): Promise<void> {
  const mid = resposta?.message_id;
  if (!mid) return;
  try { await getClient().set(`igsent:${mid}`, "1", { ex: 900 }); } catch { /* cache, não é caminho crítico */ }
}

/** true = a mensagem saiu deste sistema (IA ou painel), não do app do Instagram. */
export async function ehEnvioDoSistema(mid: string | null | undefined): Promise<boolean> {
  if (!mid) return false;
  try { return (await getClient().get(`igsent:${mid}`)) != null; } catch { return false; }
}

// ─── Eco ainda sem dono ───────────────────────────────────────────────────────
// Entre o eco chegar e sabermos se foi gente ou o sistema passam até 2,5s. Nesse
// meio a IA não pode mandar nada (01/12: "Para" digitado pela loja às 12:21:26,
// a IA ainda mandou uma mensagem às 12:21:28). Um conjunto por conversa, com o
// id de cada eco em análise.

const chaveEco = (userId: string, waId: string) => `igeco:${userId}:${waId}`;

export async function abrirEco(userId: string, waId: string, mid: string): Promise<void> {
  try {
    const c = getClient();
    await c.zadd(chaveEco(userId, waId), { score: Date.now(), member: mid });
    await c.expire(chaveEco(userId, waId), 30);
  } catch { /* sem Redis volta ao comportamento antigo */ }
}

export async function fecharEco(userId: string, waId: string, mid: string): Promise<void> {
  try { await getClient().zrem(chaveEco(userId, waId), mid); } catch { /* expira sozinho */ }
}

/** Espera os ecos em análise desta conversa terminarem (teto de 4,5s). */
export async function esperarEcos(userId: string, waId: string): Promise<void> {
  const fim = Date.now() + 4_500;
  while (Date.now() < fim) {
    try {
      const n = await getClient().zcount(chaveEco(userId, waId), Date.now() - 6_000, "+inf");
      if (!n) return;
    } catch { return; }
    await new Promise((r) => setTimeout(r, 300));
  }
}

// Post/story em leitura: achar o carro leva 1-2s e o "Valor" que vem junto
// passaria na frente, sem carro. O texto espera o post terminar.
const chaveRef = (userId: string, waId: string) => `igref:${userId}:${waId}`;

export async function abrirRef(userId: string, waId: string, mid: string): Promise<void> {
  try {
    const c = getClient();
    await c.zadd(chaveRef(userId, waId), { score: Date.now(), member: mid });
    await c.expire(chaveRef(userId, waId), 60);
  } catch { /* sem Redis só perde a ordem garantida */ }
}

export async function fecharRef(userId: string, waId: string, mid: string): Promise<void> {
  try { await getClient().zrem(chaveRef(userId, waId), mid); } catch { /* expira sozinho */ }
}

export async function esperarRefs(userId: string, waId: string): Promise<void> {
  const inicio = Date.now();
  let esperou = false;
  while (Date.now() - inicio < 15_000) {
    try {
      if (!(await getClient().zcount(chaveRef(userId, waId), inicio - 20_000, inicio))) break;
    } catch { return; }
    esperou = true;
    await new Promise((r) => setTimeout(r, 400));
  }
  // Tempo do post entrar em `mensagens` antes do texto.
  if (esperou) await new Promise((r) => setTimeout(r, 1_500));
}

// ─── Loja falou primeiro ──────────────────────────────────────────────────────
// A loja puxou conversa pelo app e ainda não existe lead: guarda a marca, pra
// quando a pessoa responder o lead nascer em atendimento humano.

const chaveHumano = (userId: string, waId: string) => `ighumano:${userId}:${waId}`;

export async function marcarLojaFalou(userId: string, waId: string): Promise<void> {
  try { await getClient().set(chaveHumano(userId, waId), Date.now(), { ex: 30 * 86_400 }); } catch { /* a API confirma depois */ }
}

export async function lojaFalouMarcado(userId: string, waId: string): Promise<boolean> {
  try { return (await getClient().get(chaveHumano(userId, waId))) != null; } catch { return false; }
}

/** Horário da 1ª mensagem de quem ainda não é lead (a rajada inteira usa o mesmo). */
export async function primeiroContato(userId: string, waId: string, ts: number): Promise<number> {
  const k = `igprimeira:${userId}:${waId}`;
  try {
    await getClient().set(k, ts, { nx: true, ex: 600 });
    const v = Number(await getClient().get(k));
    return Number.isFinite(v) && v > 0 ? Math.min(v, ts) : ts;
  } catch { return ts; }
}

export async function lerPrimeiroContato(userId: string, waId: string): Promise<number | null> {
  try {
    const v = Number(await getClient().get(`igprimeira:${userId}:${waId}`));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}

/**
 * Últimas mensagens da conversa com UMA pessoa, direto da Meta. null = não deu
 * pra ler (quem chama decide); lista vazia = conversa sem histórico.
 */
export async function historicoDaPessoa(
  idCliente: string, creds: IgCreds, rede: RedeSocial,
): Promise<{ msgs: { deLoja: boolean; texto: string; em: number }[]; username: string | null } | null> {
  const ler = async () => {
    const d: any = await Promise.race([
      graph(`/${creds.pageId}/conversations`, creds.pageToken, {
        query: {
          platform: rede === "facebook" ? "messenger" : "instagram",
          user_id: idCliente,
          fields: "participants,messages.limit(25){from,created_time,message}",
        },
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 10_000)),
    ]);
    const conv = d?.data?.[0];
    const meus = new Set([creds.pageId, creds.igId].filter(Boolean).map(String));
    return {
      msgs: (conv?.messages?.data ?? []).map((m: any) => ({
        deLoja: meus.has(String(m?.from?.id ?? "")),
        texto: String(m?.message ?? ""),
        em: new Date(m?.created_time ?? 0).getTime(),
      })),
      username: (conv?.participants?.data ?? []).find((x: any) => !meus.has(String(x?.id)))?.username ?? null,
    };
  };
  for (let i = 0; i < 2; i++) {
    try { return await ler(); } catch { /* tenta mais uma vez */ }
  }
  return null;
}

// ─── Contas dos próprios tenants ──────────────────────────────────────────────
// O id de quem escreve (IGSID) é próprio de cada conta que recebe, não é o id da
// conta do Instagram: no teste de 01/12 a @autozap.digital_ chegou na APROVE com
// um id que não existe em meta_paginas. Por isso a comparação é pelo @.

let contasCache: { em: number; lista: { userId: string; pageId: string; igId: string | null; username: string | null }[] } | null = null;

async function contasDosTenants() {
  if (contasCache && Date.now() - contasCache.em < 10 * 60_000) return contasCache.lista;
  const { data } = await supabaseAdmin
    .from("meta_paginas").select("user_id, page_id, page_access_token, instagram_actor_id");
  if (!data) return contasCache?.lista ?? [];
  const lista = await Promise.all(data.map(async (p: any) => {
    let username: string | null = null;
    if (p.instagram_actor_id) {
      const k = `igconta:${p.instagram_actor_id}`;
      try { username = (await getClient().get<string>(k)) ?? null; } catch { /* consulta a Meta */ }
      if (!username && p.page_access_token) {
        try {
          const d = await graph(`/${p.instagram_actor_id}`, p.page_access_token, { query: { fields: "username" } });
          username = d?.username ? String(d.username).toLowerCase() : null;
          if (username) await getClient().set(k, username, { ex: 7 * 86_400 }).catch(() => {});
        } catch { /* token sem acesso: essa conta fica sem @ */ }
      }
    }
    return { userId: String(p.user_id), pageId: String(p.page_id), igId: p.instagram_actor_id ? String(p.instagram_actor_id) : null, username };
  }));
  contasCache = { em: Date.now(), lista };
  return lista;
}

/** Quem escreveu é a conta de OUTRA loja do AutoZap? Devolve o tenant dela. */
export async function tenantRemetente(
  userId: string, idRemetente: string, username: string | null | undefined,
): Promise<string | null> {
  const u = username ? username.toLowerCase().replace(/^@/, "") : null;
  const c = (await contasDosTenants().catch(() => [])).find((x) =>
    x.userId !== userId &&
    (x.pageId === idRemetente || (!!x.igId && x.igId === idRemetente) || (!!u && x.username === u)));
  return c?.userId ?? null;
}

/** Página + token do tenant. Devolve null se ele não tem Instagram ligado. */
export async function getIgCreds(userId: string): Promise<IgCreds | null> {
  const { data } = await supabaseAdmin
    .from("meta_paginas")
    .select("page_id, page_access_token, instagram_actor_id")
    .eq("user_id", userId)
    .not("instagram_actor_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const p = data?.[0];
  if (!p?.page_id || !p?.page_access_token) return null;
  return { pageId: p.page_id, pageToken: p.page_access_token, igId: p.instagram_actor_id };
}

/** Página do tenant (com ou sem Instagram ligado): é o que o Messenger usa. */
export async function getPageCreds(userId: string): Promise<IgCreds | null> {
  const { data } = await supabaseAdmin
    .from("meta_paginas")
    .select("page_id, page_access_token, instagram_actor_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  const p = data?.[0];
  if (!p?.page_id || !p?.page_access_token) return null;
  return { pageId: p.page_id, pageToken: p.page_access_token, igId: p.instagram_actor_id };
}

/** Quebra em blocos que cabem no limite, cortando em quebra de linha ou espaço. */
function partes(texto: string): string[] {
  const out: string[] = [];
  let resto = texto.trim();
  while (resto.length > MAX_CHARS) {
    let corte = resto.lastIndexOf("\n", MAX_CHARS);
    if (corte < MAX_CHARS * 0.5) corte = resto.lastIndexOf(" ", MAX_CHARS);
    if (corte <= 0) corte = MAX_CHARS;
    out.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) out.push(resto);
  return out;
}

/** `humanAgent`: resposta do VENDEDOR fora das 24h (até 7 dias). Nunca pra IA. */
const envelope = (opts?: { humanAgent?: boolean }) =>
  opts?.humanAgent ? { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" } : {};

// ─── Direct ───────────────────────────────────────────────────────────────────
// Todas devolvem BOOLEAN e nunca lançam — mesma regra dos wrappers de envio do
// pipeline (lib/process-whatsapp.ts): quem chama precisa saber se entregou pra
// não gravar no painel uma mensagem que o cliente não recebeu.

export async function sendIgMessage(
  igsid: string,
  texto: string,
  creds: IgCreds,
  opts?: { humanAgent?: boolean },
  errorRef?: { message?: string; id?: string },
): Promise<boolean> {
  if (!igsid || !creds?.pageId || !creds?.pageToken) {
    if (errorRef) errorRef.message = "credenciais do Instagram ausentes";
    return false;
  }
  try {
    for (const parte of partes(texto)) {
      const r = await graph(`/${creds.pageId}/messages`, creds.pageToken, {
        method: "POST",
        body: { recipient: { id: igsid }, message: { text: parte }, ...envelope(opts) },
      });
      await anotarEnvio(r);
      if (errorRef) errorRef.id = r?.message_id;
    }
    return true;
  } catch (e: any) {
    if (errorRef) errorRef.message = String(e?.message ?? e).slice(0, 200);
    return false;
  }
}

async function sendIgAnexo(
  tipo: "image" | "video" | "audio" | "file",
  igsid: string,
  url: string,
  legenda: string | undefined,
  creds: IgCreds,
  errorRef?: { message?: string; id?: string },
  opts?: { humanAgent?: boolean },
): Promise<boolean> {
  if (!igsid || !url || !creds?.pageId || !creds?.pageToken) {
    if (errorRef) errorRef.message = "credenciais do Instagram ausentes";
    return false;
  }
  try {
    const r = await graph(`/${creds.pageId}/messages`, creds.pageToken, {
      method: "POST",
      body: { recipient: { id: igsid }, message: { attachment: { type: tipo, payload: { url } } }, ...envelope(opts) },
    });
    await anotarEnvio(r);
    if (errorRef) errorRef.id = r?.message_id;
  } catch (e: any) {
    if (errorRef) errorRef.message = String(e?.message ?? e).slice(0, 200);
    return false;
  }
  // Anexo do Instagram não tem legenda: ela vai como mensagem separada. Se só a
  // legenda falhar, a mídia chegou — conta como entregue.
  if (legenda?.trim()) await sendIgMessage(igsid, legenda, creds);
  return true;
}

export const sendIgImage = (igsid: string, url: string, legenda: string | undefined, creds: IgCreds, errorRef?: { message?: string }) =>
  sendIgAnexo("image", igsid, url, legenda, creds, errorRef);

export const sendIgVideo = (igsid: string, url: string, legenda: string | undefined, creds: IgCreds, errorRef?: { message?: string }) =>
  sendIgAnexo("video", igsid, url, legenda, creds, errorRef);

/** Anexo mandado pelo VENDEDOR no painel (pode estar fora das 24h). */
export const sendIgAnexoDoPainel = (
  tipo: "image" | "video" | "audio" | "file", igsid: string, url: string, creds: IgCreds,
  opts: { humanAgent?: boolean }, errorRef: { message?: string; id?: string },
) => sendIgAnexo(tipo, igsid, url, undefined, creds, errorRef, opts);

/** Nome e @ de quem escreveu. Falha calada: lead sem nome ainda é lead. */
export async function perfilIg(igsid: string, creds: IgCreds, rede: RedeSocial = "instagram"): Promise<{ nome: string | null; username: string | null }> {
  try {
    // Messenger não tem @: pedir `username` num PSID faz a chamada inteira falhar.
    const fields = rede === "facebook" ? "name" : "name,username";
    const d = await graph(`/${igsid}`, creds.pageToken, { query: { fields } });
    return { nome: d?.name ?? null, username: d?.username ?? null };
  } catch {
    return { nome: null, username: null };
  }
}

// ─── Comentários ──────────────────────────────────────────────────────────────

/** Resposta privada: UMA mensagem no direct de quem comentou, até 7 dias. */
export async function sendIgPrivateReply(
  commentId: string,
  texto: string,
  creds: IgCreds,
  errorRef?: { message?: string },
): Promise<boolean> {
  try {
    await anotarEnvio(await graph(`/${creds.pageId}/messages`, creds.pageToken, {
      method: "POST",
      body: { recipient: { comment_id: commentId }, message: { text: partes(texto)[0] ?? "" } },
    }));
    return true;
  } catch (e: any) {
    if (errorRef) errorRef.message = String(e?.message ?? e).slice(0, 200);
    return false;
  }
}

/** Resposta pública, embaixo do comentário. */
export async function replyIgComment(
  commentId: string,
  texto: string,
  creds: IgCreds,
  errorRef?: { message?: string },
): Promise<boolean> {
  try {
    await graph(`/${commentId}/replies`, creds.pageToken, { method: "POST", query: { message: texto.slice(0, 300) } });
    return true;
  } catch (e: any) {
    if (errorRef) errorRef.message = String(e?.message ?? e).slice(0, 200);
    return false;
  }
}

/** Resposta pública a comentário da Página do Facebook (`pages_manage_engagement`). */
export async function replyFbComment(
  commentId: string,
  texto: string,
  creds: IgCreds,
  errorRef?: { message?: string },
): Promise<boolean> {
  try {
    await graph(`/${commentId}/comments`, creds.pageToken, { method: "POST", query: { message: texto.slice(0, 300) } });
    return true;
  } catch (e: any) {
    if (errorRef) errorRef.message = String(e?.message ?? e).slice(0, 200);
    return false;
  }
}

/** Legenda do post comentado (Instagram: `caption`; Página do Facebook: `message`). Falha calada. */
export async function legendaDoPost(mediaId: string, creds: IgCreds, rede: RedeSocial): Promise<string | null> {
  if (!mediaId) return null;
  const campo = rede === "facebook" ? "message" : "caption";
  try {
    const d = await graph(`/${mediaId}`, creds.pageToken, { query: { fields: campo } });
    return typeof d?.[campo] === "string" ? d[campo] : null;
  } catch {
    return null;
  }
}

/**
 * De quem é a mídia e qual a legenda. null = a Meta não mostra (apagada, story
 * expirado, conta de terceiro). O token lê post de outra conta do mesmo
 * administrador, por isso `dono` tem que ser comparado com a conta da loja.
 */
export async function dadosDaMidia(mediaId: string, creds: IgCreds): Promise<{ dono: string | null; legenda: string; permalink: string | null } | null> {
  try {
    const d: any = await Promise.race([
      graph(`/${mediaId}`, creds.pageToken, { query: { fields: "owner,caption,permalink" } }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8_000)),
    ]);
    return { dono: d?.owner?.id ? String(d.owner.id) : null, legenda: String(d?.caption ?? ""), permalink: d?.permalink ?? null };
  } catch { return null; }
}

export interface IgComentario {
  id: string;
  texto: string;
  autorId: string | null;
  autorUsername: string | null;
  mediaId: string;
  criadoEm: string | null;
}

/**
 * Comentários de um post. Existe porque o webhook `comments` só é entregue com
 * Advanced Access: antes da aprovação (e como rede de segurança depois) o cron
 * varre os posts recentes por aqui.
 */
export async function listarComentarios(mediaId: string, creds: IgCreds): Promise<IgComentario[]> {
  const d = await graph(`/${mediaId}/comments`, creds.pageToken, {
    query: { fields: "id,text,username,timestamp,from", limit: "50" },
  });
  return (d?.data ?? []).map((c: any) => ({
    id: String(c.id),
    texto: String(c.text ?? ""),
    autorId: c.from?.id ? String(c.from.id) : null,
    autorUsername: c.from?.username ?? c.username ?? null,
    mediaId,
    criadoEm: c.timestamp ?? null,
  }));
}

// ─── Webhook ──────────────────────────────────────────────────────────────────

/**
 * Inscreve a Página no app. Sem isso a Meta não entrega NADA do Instagram dela,
 * mesmo com o objeto "instagram" assinado no painel. Nunca lança: conectar o
 * Facebook não pode falhar por causa disto (o tenant pode nem usar o direct).
 */
export async function inscreverPaginaNoWebhook(creds: IgCreds): Promise<{ ok: boolean; detalhe: string }> {
  // `messages` exige pages_messaging; quem conectou sem ela ainda consegue se
  // inscrever por `feed`, que basta pra Meta considerar a Página inscrita.
  // `feed` traz os comentários dos posts da Página do Facebook.
  // message_deliveries/message_reads: "entregue" e "lida" no Chat.
  for (const campos of ["messages,messaging_postbacks,message_deliveries,message_reads,feed", "messages,messaging_postbacks,feed", "messages,messaging_postbacks", "feed"]) {
    try {
      await graph(`/${creds.pageId}/subscribed_apps`, creds.pageToken, {
        method: "POST",
        query: { subscribed_fields: campos },
      });
      return { ok: true, detalhe: campos };
    } catch (e: any) {
      console.warn(`⚠️ [Instagram] inscrever página ${creds.pageId} (${campos}): ${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  return { ok: false, detalhe: "Meta recusou a inscrição da Página" };
}
