// Inscrição de Web Push do aparelho de quem está logado (dono ou vendedor).
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, getEffectiveUserId } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { configVapid } from "@/lib/push-chat";
import { endpointDePushValido } from "@/lib/chat-avisos";

// Chave pública (null = push não configurado).
export async function GET() {
  const { error } = await requireAuth();
  if (error) return error;
  return NextResponse.json({ publicKey: configVapid()?.publicKey ?? null });
}

export async function POST(req: NextRequest) {
  const { user, error } = await requireAuth();
  if (error) return error;

  const corpo = await req.json().catch(() => null);
  const endpoint = corpo?.endpoint;
  const p256dh = corpo?.keys?.p256dh;
  const auth = corpo?.keys?.auth;
  const chaveOk = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_\-+/=]{10,200}$/.test(v);
  if (!endpointDePushValido(endpoint) || !chaveOk(p256dh) || !chaveOk(auth)) {
    return NextResponse.json({ error: "Inscrição inválida" }, { status: 400 });
  }

  // endpoint é a chave: o mesmo aparelho logado em outra conta troca de dono.
  const { error: dbError } = await supabaseAdmin.from("push_inscricoes").upsert(
    { endpoint, p256dh, auth, auth_user_id: user!.id, tenant_user_id: getEffectiveUserId(user!) },
    { onConflict: "endpoint" },
  );
  if (dbError) return NextResponse.json({ error: "Push indisponível" }, { status: 503 });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const { user, error } = await requireAuth();
  if (error) return error;
  const { endpoint } = (await req.json().catch(() => ({}))) as { endpoint?: string };
  if (!endpoint) return NextResponse.json({ error: "endpoint obrigatório" }, { status: 400 });
  await supabaseAdmin.from("push_inscricoes").delete().eq("endpoint", endpoint).eq("auth_user_id", user!.id);
  return NextResponse.json({ ok: true });
}
