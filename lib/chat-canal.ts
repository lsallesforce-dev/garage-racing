// Por onde o painel responde um lead. Canal e destino vêm do BANCO, nunca do
// corpo da requisição.

import { supabaseAdmin } from "@/lib/supabase-admin";
import { sendMetaMessage, sendMetaImage, sendMetaVideo, sendMetaArquivo, sendMetaAudio, sendMetaTemplate } from "@/lib/meta";
import { sendAvisaMessage, sendAvisaImage, sendAvisaVideo, sendAvisaAudio, sendAvisaArquivo } from "@/lib/avisa";
import { getIgCreds, getPageCreds, sendIgMessage, sendIgAnexoDoPainel, idSocialDoLead, type IgCreds } from "@/lib/instagram";
import { markAgentEcho } from "@/lib/redis";
import { NOME_DO_CANAL, textoCitado, type CanalEnvio, type TipoAnexo, type ModeloRetomada } from "@/lib/chat-envio";

export type ContextoEnvio = {
  canal: CanalEnvio;
  destino: string;
  nomeCliente: string | null;
  nomeLoja: string;
  cfg: any;
  ig?: IgCreds;
  /** Última mensagem DO CLIENTE (janela de resposta da Meta). */
  ultimaDoCliente: string | null;
};

export async function contextoDeEnvio(leadId: string, userId: string): Promise<ContextoEnvio | { erro: string }> {
  const [{ data: leads }, { data: cfgs }, { data: ult }] = await Promise.all([
    supabaseAdmin.from("leads").select("wa_id, canal, nome").eq("id", leadId).eq("user_id", userId).limit(1),
    supabaseAdmin.from("config_garage")
      .select("nome_empresa, avisa_base_url, avisa_token, meta_phone_id, meta_access_token, meta_waba_id, vitrine_slug, dominio_custom")
      .eq("user_id", userId).order("created_at", { ascending: false }).limit(1),
    supabaseAdmin.from("mensagens").select("created_at")
      .eq("lead_id", leadId).eq("remetente", "usuario")
      .order("created_at", { ascending: false }).limit(1),
  ]);
  const lead = leads?.[0];
  if (!lead) return { erro: "Lead não encontrado" };
  const cfg: any = cfgs?.[0] ?? {};
  const base = {
    nomeCliente: lead.nome ?? null,
    nomeLoja: cfg.nome_empresa ?? "",
    cfg,
    ultimaDoCliente: ult?.[0]?.created_at ?? null,
  };

  if (lead.canal === "instagram" || lead.canal === "facebook") {
    const canal = lead.canal as "instagram" | "facebook";
    const ig = canal === "facebook" ? await getPageCreds(userId) : await getIgCreds(userId);
    if (!ig) return { erro: `${NOME_DO_CANAL[canal]} não conectado. Reconecte o Facebook em Configurações.` };
    return { ...base, canal, ig, destino: idSocialDoLead(lead.wa_id) };
  }
  // Avisa tem prioridade sobre Meta.
  if (cfg.avisa_base_url && cfg.avisa_token) return { ...base, canal: "whatsapp_avisa", destino: lead.wa_id };
  if (cfg.meta_phone_id && cfg.meta_access_token) return { ...base, canal: "whatsapp_meta", destino: lead.wa_id };
  console.warn(`⚠️ [chat/send] Nenhum canal configurado para tenant ${userId}`);
  return { erro: "Nenhum canal de envio configurado (Avisa ou Meta)" };
}

export type ResultadoEnvio = { ok: boolean; id?: string; erro?: string; aviso?: string };

const horasDesde = (iso: string | null) => iso ? (Date.now() - new Date(iso).getTime()) / 3_600_000 : Infinity;

/** O Instagram/Messenger não deixa responder depois de 7 dias. */
export function prazoDiretoEncerrado(c: ContextoEnvio): string | null {
  if (c.canal !== "instagram" && c.canal !== "facebook") return null;
  return horasDesde(c.ultimaDoCliente) > 24 * 7
    ? `O ${NOME_DO_CANAL[c.canal]} só deixa responder até 7 dias depois da última mensagem do cliente. Essa conversa passou do prazo.`
    : null;
}

const credsMeta = (c: ContextoEnvio) => ({
  phoneNumberId: c.cfg.meta_phone_id ?? "",
  accessToken: c.cfg.meta_access_token ?? "",
});
const credsAvisa = (c: ContextoEnvio) => ({ baseUrl: c.cfg.avisa_base_url, token: c.cfg.avisa_token });
const foraDas24h = (c: ContextoEnvio) => ({ humanAgent: horasDesde(c.ultimaDoCliente) > 24 });

const erroAvisa = (m?: string) => `A Avisa não confirmou o envio${m ? `: ${m}` : "."}`;
const erroTexto = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 250);

/**
 * Resposta citada: na Meta usa o balão nativo quando temos o id da mensagem
 * original; nos outros canais (e sem id) o trecho vai no próprio texto.
 */
export async function enviarTextoCanal(c: ContextoEnvio, texto: string, citada?: { id?: string; trecho: string }): Promise<ResultadoEnvio> {
  const ref: { message?: string; id?: string } = {};
  const nativa = c.canal === "whatsapp_meta" && !c.ig && !!citada?.id;
  const corpo = citada && !nativa ? textoCitado(citada.trecho, texto) : texto;
  try {
    if (c.ig) {
      const ok = await sendIgMessage(c.destino, corpo, c.ig, foraDas24h(c), ref);
      return ok ? { ok, id: ref.id } : { ok, erro: `O ${NOME_DO_CANAL[c.canal]} recusou o envio: ${ref.message ?? "erro desconhecido"}` };
    }
    if (c.canal === "whatsapp_avisa") {
      const ok = await sendAvisaMessage(c.destino, corpo, credsAvisa(c), undefined, ref);
      return ok ? { ok } : { ok, erro: erroAvisa(ref.message) };
    }
    // Sem quebrar em partes: uma mensagem do vendedor, um status.
    const r = await sendMetaMessage(c.destino, corpo, credsMeta(c), { split: false, replyToId: nativa ? citada!.id : undefined });
    return { ok: true, id: r?.messages?.[0]?.id };
  } catch (e) {
    return { ok: false, erro: erroTexto(e) };
  }
}

/** Texto que acompanha mídia sem legenda nativa (direct, nota de voz). */
async function comTextoSeparado(c: ContextoEnvio, id: string | undefined, texto?: string): Promise<ResultadoEnvio> {
  if (!texto) return { ok: true, id };
  const r = await enviarTextoCanal(c, texto);
  return r.ok ? { ok: true, id } : { ok: true, id, aviso: "O arquivo foi enviado, mas o texto não. Mande o texto de novo." };
}

export async function enviarMidiaCanal(
  c: ContextoEnvio,
  m: { tipo: TipoAnexo; url: string; mime: string; nome: string; legenda?: string },
): Promise<ResultadoEnvio> {
  const ref: { message?: string; id?: string } = {};
  const legenda = m.legenda?.trim() || undefined;
  try {
    if (c.ig) {
      const tipo = m.tipo === "foto" ? "image" : m.tipo === "documento" ? "file" : m.tipo;
      const ok = await sendIgAnexoDoPainel(tipo, c.destino, m.url, c.ig, foraDas24h(c), ref);
      if (!ok) return { ok, erro: `O ${NOME_DO_CANAL[c.canal]} recusou o arquivo: ${ref.message ?? "erro desconhecido"}` };
      return comTextoSeparado(c, ref.id, legenda);
    }

    if (c.canal === "whatsapp_avisa") {
      const creds = credsAvisa(c);
      if (m.tipo === "audio" && m.mime === "audio/ogg") {
        const baixado = await fetch(m.url);
        if (!baixado.ok) return { ok: false, erro: "Não consegui ler o arquivo de áudio." };
        const ok = await sendAvisaAudio(c.destino, Buffer.from(await baixado.arrayBuffer()), creds, ref);
        return ok ? comTextoSeparado(c, undefined, legenda) : { ok, erro: erroAvisa(ref.message) };
      }
      // A foto com legenda volta no webhook como fromMe: sem a marca, vira uma
      // segunda mensagem na conversa.
      if (legenda) await markAgentEcho(c.destino, legenda);
      const r =
        m.tipo === "foto" ? await sendAvisaImage(c.destino, m.url, legenda, creds, ref)
        : m.tipo === "video" ? await sendAvisaVideo(c.destino, m.url, legenda, creds, ref)
        : await sendAvisaArquivo(c.destino, m.url, m.nome, legenda, creds, ref);
      return r == null ? { ok: false, erro: erroAvisa(ref.message) } : { ok: true };
    }

    const creds = credsMeta(c);
    // OGG/Opus sobe como mídia (media_id): é assim que chega como nota de voz.
    if (m.tipo === "audio" && m.mime === "audio/ogg") {
      const baixado = await fetch(m.url);
      if (!baixado.ok) return { ok: false, erro: "Não consegui ler o arquivo de áudio." };
      const ok = await sendMetaAudio(c.destino, Buffer.from(await baixado.arrayBuffer()), creds, ref);
      return ok ? comTextoSeparado(c, ref.id, legenda) : { ok, erro: ref.message ?? "A Meta recusou o áudio." };
    }
    const r =
      m.tipo === "foto" ? await sendMetaImage(c.destino, m.url, legenda, creds)
      : m.tipo === "video" ? await sendMetaVideo(c.destino, m.url, legenda, creds)
      : await sendMetaArquivo(c.destino, m.tipo === "audio" ? "audio" : "document", m.url, creds, { nome: m.nome, legenda });
    const id = r?.messages?.[0]?.id;
    return m.tipo === "audio" ? comTextoSeparado(c, id, legenda) : { ok: true, id };
  } catch (e) {
    return { ok: false, erro: erroTexto(e) };
  }
}

/** Modelos de mensagem da conta do WhatsApp da loja. null = a consulta falhou. */
export async function templatesDaLoja(c: ContextoEnvio): Promise<any[] | null> {
  if (c.canal !== "whatsapp_meta" || !c.cfg.meta_waba_id) return [];
  try {
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${c.cfg.meta_waba_id}/message_templates?fields=name,status,language,components&limit=200`,
      { headers: { Authorization: `Bearer ${c.cfg.meta_access_token}` } },
    );
    if (!res.ok) return null;
    return (await res.json())?.data ?? [];
  } catch {
    return null;
  }
}

export async function enviarModeloCanal(c: ContextoEnvio, m: ModeloRetomada): Promise<ResultadoEnvio> {
  const ref: { message?: string; id?: string } = {};
  const ok = await sendMetaTemplate(c.destino, m.nome, m.params, credsMeta(c), ref);
  return ok ? { ok, id: ref.id } : { ok, erro: ref.message ?? "A Meta recusou o modelo." };
}
