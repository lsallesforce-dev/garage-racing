// Prepara o upload de um anexo do Chat: o navegador envia direto pro Storage
// (foto/áudio/PDF, bucket privado) ou pro R2 (vídeo), sem passar pelo corpo da
// função. O envio ao cliente é em /api/chat/send.

import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireLeadOwner, getEffectiveUserId } from "@/lib/api-auth";
import { contextoDeEnvio, prazoDiretoEncerrado } from "@/lib/chat-canal";
import { regraAnexo } from "@/lib/chat-envio";
import { urlDeUploadR2 } from "@/lib/r2-presign";

export async function POST(req: NextRequest) {
  const { lead_id, mime, tamanho } = await req.json().catch(() => ({}));
  if (!lead_id) return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  const { user, error } = await requireLeadOwner(lead_id);
  if (error) return error;
  const userId = getEffectiveUserId(user!);

  const c = await contextoDeEnvio(lead_id, userId);
  if ("erro" in c) return NextResponse.json({ error: c.erro }, { status: 400 });
  const prazo = prazoDiretoEncerrado(c);
  if (prazo) return NextResponse.json({ error: prazo }, { status: 400 });
  const regra = regraAnexo(c.canal, String(mime ?? ""), Number(tamanho));
  if (!regra.ok) return NextResponse.json({ error: regra.erro }, { status: 400 });

  if (regra.tipo === "video") {
    const ref = `chat/${userId}/${lead_id}/${randomUUID()}.mp4`;
    const signedUrl = await urlDeUploadR2(ref, regra.mime);
    return NextResponse.json({ destino: "r2", ref, signedUrl, mime: regra.mime });
  }
  const ref = `${userId}/${lead_id}/painel-${randomUUID()}.${regra.ext}`;
  const { data, error: upErr } = await supabaseAdmin.storage.from("fotos-clientes").createSignedUploadUrl(ref);
  if (upErr || !data) return NextResponse.json({ error: "Não consegui preparar o upload." }, { status: 500 });
  return NextResponse.json({ destino: "supabase", ref, token: data.token, mime: regra.mime });
}
