// Status de entrega das mensagens enviadas pelo painel (migration 080).
// Sem a migration, as consultas falham e são ignoradas: nada muda.
// NUNCA mexe em `delivered`: o cron reprocessar-pendentes reenvia delivered=false.

import { supabaseAdmin } from "@/lib/supabase-admin";
import { getClient } from "@/lib/redis";
import { statusAnteriores, motivoMeta, type StatusEnvio } from "@/lib/chat-envio";

const chave = (id: string) => `chat_status:${id}`;

/** Linhas atualizadas, ou -1 se o banco recusou (sem a migration 080). */
async function marcar(id: string, status: StatusEnvio, erro: string | null): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("mensagens")
    .update({ status_envio: status, erro_envio: erro })
    .eq("canal_msg_id", id)
    .in("status_envio", statusAnteriores(status))
    .select("id");
  if (error) return -1;
  return data?.length ?? 0;
}

const TRADUCAO: Record<string, StatusEnvio> = { delivered: "entregue", read: "lida", failed: "falhou" };

/** `value.statuses` do webhook da Cloud API. Nunca lança. */
export async function aplicarStatusMeta(statuses: any[]): Promise<void> {
  for (const s of statuses ?? []) {
    try {
      const status = TRADUCAO[s?.status];
      const id = String(s?.id ?? "");
      if (!status || !id) continue;
      const err = s?.errors?.[0];
      const erro = status === "falhou" ? motivoMeta(err?.code, err?.error_data?.details ?? err?.title) : null;
      // A falha pode chegar antes de a mensagem ser gravada: guarda por 10 min.
      // Só a falha, pra não encher o Redis com o status de cada resposta da IA.
      if (await marcar(id, status, erro) === 0 && status === "falhou") {
        await getClient().set(chave(id), erro ?? "", { ex: 600 });
      }
    } catch (e) {
      console.warn("⚠️ [Chat status] Meta:", String(e).slice(0, 160));
    }
  }
}

/** Aplica a falha que chegou antes de a linha existir. Chamar depois do insert. */
export async function aplicarStatusPendente(id: string): Promise<void> {
  try {
    const erro = await getClient().get(chave(id));
    if (erro !== null && erro !== undefined) await marcar(id, "falhou", String(erro));
  } catch { /* melhor esforço */ }
}

/**
 * Eventos `read` / `delivery` do Instagram e do Messenger. O "visto" vale para
 * tudo até a mensagem citada (Instagram: mid) ou até o horário (watermark).
 */
export async function aplicarStatusSocial(userId: string, waId: string, ev: any): Promise<void> {
  try {
    const status: StatusEnvio = ev?.read ? "lida" : "entregue";
    const dado = ev?.read ?? ev?.delivery;
    const { data: leads } = await supabaseAdmin
      .from("leads").select("id").eq("user_id", userId).eq("wa_id", waId).limit(1);
    const leadId = leads?.[0]?.id;
    if (!leadId) return;
    const mids: string[] = [dado?.mid, ...(dado?.mids ?? [])].filter(Boolean);
    let ate: string | null = Number(dado?.watermark) ? new Date(Number(dado.watermark)).toISOString() : null;
    if (!ate && mids.length) {
      const { data } = await supabaseAdmin
        .from("mensagens").select("created_at").eq("lead_id", leadId).in("canal_msg_id", mids)
        .order("created_at", { ascending: false }).limit(1);
      ate = data?.[0]?.created_at ?? null;
    }
    if (!ate) return;
    await supabaseAdmin
      .from("mensagens")
      .update({ status_envio: status })
      .eq("lead_id", leadId)
      .lte("created_at", ate)
      .in("status_envio", statusAnteriores(status));
  } catch (e) {
    console.warn("⚠️ [Chat status] direct:", String(e).slice(0, 160));
  }
}
