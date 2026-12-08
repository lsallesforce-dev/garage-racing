// app/api/chat-media/[...path]/route.ts
//
// Proxy autenticado pro bucket PRIVADO "fotos-clientes" (fotos que o cliente
// manda pelo WhatsApp — antes só o preview minúsculo do JPEGThumbnail do
// WhatsApp era exibido; agora a foto real fica aqui, decriptada, e o painel
// pede via esta rota em vez de bater direto no Storage).
//
// Mesmo motivo do proxy de vídeo do R2 (lib/r2-url.ts): bucket privado não
// pode virar URL pública gravada pra sempre em `mensagens.media_url` (signed
// URL expira; URL pública vazaria foto de cliente pra qualquer um com o link).
// Path: {tenantUserId}/{leadId}/{arquivo} — a posse do lead já garante a posse
// do tenant, então valida só o lead (mesmo padrão de requireLeadOwner).

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireLeadOwner } from "@/lib/api-auth";
import { PREFIXO_AUDIO_LOJA } from "@/lib/audio-loja";

const BUCKET = "fotos-clientes";

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  // Exatamente tenant/lead/arquivo, sem "..", barra codificada etc.: o lead
  // conferido abaixo tem que ser o da pasta que será lida.
  if (path.length !== 3 || !path.every((p) => /^[\w-]+(\.\w+)?$/.test(p))) {
    return NextResponse.json({ error: "Caminho inválido" }, { status: 400 });
  }
  const [, leadId] = path; // [tenantUserId, leadId, arquivo]

  const { error } = await requireLeadOwner(leadId);
  if (error) return error;

  const fullPath = path.join("/");
  // Anexo do painel (áudio, PDF, foto) e áudio da loja pelo celular: pode passar do limite de resposta da
  // função, então redireciona pra um link assinado e curto do mesmo bucket.
  if (path[2].startsWith("painel-") || path[2].startsWith(PREFIXO_AUDIO_LOJA)) {
    const { data: assinado } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(fullPath, 600);
    if (!assinado?.signedUrl) return NextResponse.json({ error: "Arquivo não encontrado" }, { status: 404 });
    return NextResponse.redirect(assinado.signedUrl, { status: 302, headers: { "Cache-Control": "private, max-age=300" } });
  }
  const { data, error: dlError } = await supabaseAdmin.storage.from(BUCKET).download(fullPath);
  if (dlError || !data) {
    return NextResponse.json({ error: "Foto não encontrada" }, { status: 404 });
  }

  return new NextResponse(await data.arrayBuffer(), {
    headers: {
      "Content-Type": data.type || "image/jpeg",
      "Cache-Control": "private, max-age=86400",
    },
  });
}
