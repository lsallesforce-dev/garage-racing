import { NextRequest, NextResponse } from "next/server";
import { requireAuth, getEffectiveUserId, isVendedor } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { ehEtapaSistema } from "@/lib/funil";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, error: authError } = await requireAuth();
  if (authError) return authError;
  const userId = getEffectiveUserId(user!);

  const { id } = await params;
  const { etapa } = await req.json();

  const doSistema = ehEtapaSistema(etapa);
  if (!doSistema && !(typeof etapa === "string" && UUID.test(etapa))) {
    return NextResponse.json({ error: "Etapa inválida" }, { status: 400 });
  }

  // Verifica posse
  const { data: lead } = await supabaseAdmin
    .from("leads")
    .select("user_id, vendedor_id")
    .eq("id", id)
    .single();

  if (!lead || lead.user_id !== userId) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 403 });
  }

  // Vendedor só move lead atribuído a ele.
  if (isVendedor(user!)) {
    const { data: meus } = await supabaseAdmin
      .from("vendedores")
      .select("id")
      .eq("user_id", userId)
      .eq("auth_user_id", user!.id);
    if (!meus?.some((v) => v.id === lead.vendedor_id)) {
      return NextResponse.json({ error: "Não autorizado" }, { status: 403 });
    }
  }

  if (!doSistema) {
    // Etapa da loja: etapa_funil fica como está (IA e relatórios continuam nela).
    const { data: linha } = await supabaseAdmin
      .from("funil_etapas")
      .select("id")
      .eq("id", etapa)
      .eq("user_id", userId)
      .is("chave", null)
      .maybeSingle();
    if (!linha) return NextResponse.json({ error: "Etapa inválida" }, { status: 400 });

    const { error } = await supabaseAdmin.from("leads").update({ etapa_custom_id: etapa }).eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  let { error } = await supabaseAdmin
    .from("leads")
    .update({ etapa_funil: etapa, etapa_custom_id: null })
    .eq("id", id);

  // Sem a migration 082 a coluna etapa_custom_id não existe.
  if (error && /etapa_custom_id/.test(error.message)) {
    ({ error } = await supabaseAdmin.from("leads").update({ etapa_funil: etapa }).eq("id", id));
  }

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
