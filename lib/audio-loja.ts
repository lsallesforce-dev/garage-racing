// lib/audio-loja.ts
// Áudio que a LOJA manda pelo próprio celular (eco da Avisa e da coexistência da
// Meta): guarda no bucket privado "fotos-clientes" e liga na mensagem já gravada,
// pro Chat mostrar o player. O texto da mensagem não muda.
//
// Roda depois da resposta do webhook. Nada daqui lança: falhou = a mensagem fica
// só com o texto, como antes.

import { randomUUID } from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";

const BUCKET = "fotos-clientes";

/** Prefixo do arquivo: /api/chat-media entrega por link assinado (dá pra avançar o áudio). */
export const PREFIXO_AUDIO_LOJA = "audio-";

/** Tipo pelos primeiros bytes. null = não é áudio (ex.: arquivo ainda criptografado). */
export function tipoDoAudio(b: Buffer): { ext: string; mime: string } | null {
  if (b.length < 12) return null;
  if (b.toString("latin1", 0, 4) === "OggS") return { ext: "ogg", mime: "audio/ogg" };
  if (b.toString("latin1", 4, 8) === "ftyp") return { ext: "m4a", mime: "audio/mp4" };
  if (b.toString("latin1", 0, 3) === "ID3") return { ext: "mp3", mime: "audio/mpeg" };
  if (b.toString("latin1", 0, 5) === "#!AMR") return { ext: "amr", mime: "audio/amr" };
  return null;
}

/** Cloud API: o eco traz só o id da mídia; o endereço sai da Graph com o token. */
export async function baixarAudioMeta(mediaId: string, token: string): Promise<Buffer | null> {
  const headers = { Authorization: `Bearer ${token}` };
  const info = await fetch(`https://graph.facebook.com/v19.0/${mediaId}`, { headers });
  if (!info.ok) return null;
  const { url } = (await info.json()) as { url?: string };
  if (!url) return null;
  const arquivo = await fetch(url, { headers });
  return arquivo.ok ? Buffer.from(await arquivo.arrayBuffer()) : null;
}

export async function guardarAudioDaLoja(p: {
  tenantUserId: string;
  leadId: string;
  mensagemId: string;
  baixar: () => Promise<Buffer | null>;
}): Promise<void> {
  try {
    const dados = await p.baixar();
    const tipo = dados && tipoDoAudio(dados);
    if (!dados || !tipo) {
      console.warn(`⚠️ [Áudio da loja] mensagem ${p.mensagemId}: não baixou um áudio válido`);
      return;
    }
    const caminho = `${p.tenantUserId}/${p.leadId}/${PREFIXO_AUDIO_LOJA}${randomUUID()}.${tipo.ext}`;
    const { error: erroUpload } = await supabaseAdmin.storage.from(BUCKET).upload(caminho, dados, { contentType: tipo.mime });
    if (erroUpload) throw new Error(`storage: ${erroUpload.message}`);
    const { error } = await supabaseAdmin
      .from("mensagens")
      .update({ media_url: `/api/chat-media/${caminho}`, media_tipo: "audio" })
      .eq("id", p.mensagemId)
      .eq("lead_id", p.leadId);
    if (error) throw new Error(`banco: ${error.message}`);
    console.log(`🔊 [Áudio da loja] guardado na mensagem ${p.mensagemId} (${(dados.length / 1024).toFixed(0)}KB)`);
  } catch (e: any) {
    console.warn(`⚠️ [Áudio da loja] mensagem ${p.mensagemId}: ${e?.message ?? e}`);
  }
}
