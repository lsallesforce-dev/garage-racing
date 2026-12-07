// Transferência de conversa para um vendedor da loja. Só o dono transfere.
// Muda leads.vendedor_id, grava a nota automática (só a equipe vê) e avisa o
// vendedor por push. Nada disso vai para `mensagens`.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireLeadOwner, getEffectiveUserId, isVendedor } from "@/lib/api-auth";
import { avisarTransferencia } from "@/lib/push-chat";

export async function POST(req: NextRequest) {
  try {
    const corpo = await req.json().catch(() => null);
    const leadId = String(corpo?.lead_id ?? "");
    const vendedorId = String(corpo?.vendedor_id ?? "");
    if (!leadId || !vendedorId) {
      return NextResponse.json({ success: false, error: "Missing required fields" }, { status: 400 });
    }

    const { user, error: authError } = await requireLeadOwner(leadId);
    if (authError) return authError;
    if (isVendedor(user!)) {
      return NextResponse.json({ success: false, error: "Só o dono da loja transfere conversas." }, { status: 403 });
    }
    const userId = getEffectiveUserId(user!);

    const [{ data: leads }, { data: destinos }] = await Promise.all([
      supabaseAdmin.from("leads").select("id, nome, wa_id, vendedor_id").eq("id", leadId).eq("user_id", userId).limit(1),
      supabaseAdmin.from("vendedores").select("id, nome, auth_user_id").eq("id", vendedorId).eq("user_id", userId).limit(1),
    ]);
    const lead = leads?.[0];
    const destino = destinos?.[0];
    if (!lead) return NextResponse.json({ success: false, error: "Lead não encontrado" }, { status: 404 });
    if (!destino) return NextResponse.json({ success: false, error: "Vendedor não encontrado nesta loja." }, { status: 400 });
    if (lead.vendedor_id === destino.id) {
      return NextResponse.json({ success: false, error: "A conversa já está com esse vendedor." }, { status: 400 });
    }

    const { error: updErr } = await supabaseAdmin
      .from("leads")
      .update({ vendedor_id: destino.id, updated_at: new Date().toISOString() })
      .eq("id", leadId);
    if (updErr) return NextResponse.json({ success: false, error: updErr.message }, { status: 500 });

    const autor = String(user!.user_metadata?.nome ?? "").trim() || "o dono da loja";
    const { data: nota, error: notaErr } = await supabaseAdmin.from("mensagens_internas").insert({
      user_id: userId,
      lead_id: leadId,
      autor_nome: autor,
      tipo: "transferencia",
      content: `transferido por ${autor} para ${destino.nome ?? "vendedor"}`,
    }).select("*").single();
    if (notaErr) console.warn("⚠️ [chat/transferir] nota não gravada:", notaErr.message);

    // Sem o aviso, a transferência já valeu: o vendedor vê na lista.
    await avisarTransferencia(userId, destino.auth_user_id, lead);

    return NextResponse.json({ success: true, nota: nota ?? null, vendedor: { id: destino.id, nome: destino.nome } });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
