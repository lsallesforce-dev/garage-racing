// Web Push de mensagem nova do cliente (servidor). Sem as envs VAPID, ou sem a
// migration 079, não faz nada. Nunca lança nem atrasa o atendimento.

import { after } from "next/server";
import webpush from "web-push";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getClient } from "@/lib/redis";
import { destinatarioPush, endpointDePushValido, nomeCurto, urlDaConversa, type LeadDoPush } from "@/lib/chat-avisos";

/** No máximo 1 push por conversa nesta janela. */
const INTERVALO_S = 5 * 60;

export function configVapid() {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: process.env.VAPID_SUBJECT?.trim() || "https://www.autozap.digital" };
}

type LeadDaMensagem = LeadDoPush & { id: string; wa_id: string; nome?: string | null };

/** Gancho de quem grava mensagem do cliente: agenda e volta na hora. */
export function avisarMensagemDoCliente(lead: LeadDaMensagem): void {
  // Conversa com a IA (a maioria) sai aqui, sem consulta nenhuma.
  if (lead.em_atendimento_humano !== true || !configVapid()) return;
  const tarefa = () => enviar(lead).catch((e) => console.warn("⚠️ [Push] falhou:", e?.message ?? e));
  try {
    after(tarefa);
  } catch {
    void tarefa(); // fora de uma request do Next (worker)
  }
}

async function enviar(lead: LeadDaMensagem): Promise<void> {
  const vapid = configVapid();
  if (!vapid) return;

  let vendedor = null;
  if (lead.vendedor_id) {
    const { data } = await supabaseAdmin
      .from("vendedores").select("id, user_id, auth_user_id")
      .eq("id", lead.vendedor_id).eq("user_id", lead.user_id).limit(1);
    vendedor = data?.[0] ?? null;
  }
  const destino = destinatarioPush(lead, vendedor);
  if (!destino) return;

  const { data: inscricoes, error } = await supabaseAdmin
    .from("push_inscricoes").select("endpoint, p256dh, auth")
    .eq("tenant_user_id", lead.user_id).eq("auth_user_id", destino).limit(10);
  if (error || !inscricoes?.length) return;

  // Redis fora do ar: não manda — sem a trava, rajada viraria enxurrada.
  const livre = await getClient().set(`push:lead:${lead.id}`, 1, { nx: true, ex: INTERVALO_S });
  if (livre === null) return;

  // Sem conteúdo da mensagem e sem telefone no texto.
  const payload = JSON.stringify({
    titulo: nomeCurto(lead.nome),
    corpo: "nova mensagem",
    tag: `lead-${lead.id}`,
    url: urlDaConversa(lead.wa_id),
  });

  await Promise.all(inscricoes.map(async (i) => {
    if (!endpointDePushValido(i.endpoint)) return;
    try {
      await webpush.sendNotification(
        { endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } },
        payload,
        { vapidDetails: vapid, TTL: 3600, urgency: "high", timeout: 10_000 },
      );
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      // Inscrição morta (app desinstalado, permissão retirada).
      if (status === 404 || status === 410) {
        await supabaseAdmin.from("push_inscricoes").delete().eq("endpoint", i.endpoint);
      } else {
        console.warn(`⚠️ [Push] envio recusado (${status ?? "sem status"})`);
      }
    }
  }));
}

/**
 * Aviso ao vendedor que recebeu a conversa (transferência feita pelo dono).
 * Sem o conteúdo da mensagem; mesmas regras de push acima. Nunca lança.
 */
export async function avisarTransferencia(
  tenantUserId: string,
  vendedorAuthId: string | null | undefined,
  lead: { id: string; wa_id: string; nome?: string | null },
): Promise<void> {
  try {
    const vapid = configVapid();
    if (!vapid || !vendedorAuthId) return;
    const { data: inscricoes, error } = await supabaseAdmin
      .from("push_inscricoes").select("endpoint, p256dh, auth")
      .eq("tenant_user_id", tenantUserId).eq("auth_user_id", vendedorAuthId).limit(10);
    if (error || !inscricoes?.length) return;
    const payload = JSON.stringify({
      titulo: "Conversa transferida para você",
      corpo: nomeCurto(lead.nome),
      tag: `transferida-${lead.id}`,
      url: urlDaConversa(lead.wa_id),
    });
    await Promise.all(inscricoes.map(async (i) => {
      if (!endpointDePushValido(i.endpoint)) return;
      try {
        await webpush.sendNotification(
          { endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } },
          payload,
          { vapidDetails: vapid, TTL: 3600, urgency: "high", timeout: 10_000 },
        );
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await supabaseAdmin.from("push_inscricoes").delete().eq("endpoint", i.endpoint);
        }
      }
    }));
  } catch (e) {
    console.warn("⚠️ [Push] aviso de transferência falhou:", (e as Error)?.message ?? e);
  }
}
