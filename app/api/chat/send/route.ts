// Envio pelo painel do Chat. Uma requisição = uma mensagem no canal = uma linha
// em `mensagens`. Falha no canal NÃO grava nada: o Chat mantém a mensagem com
// "falhou" e o botão de tentar de novo (gravar poria no histórico da IA algo que
// o cliente nunca recebeu).

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireLeadOwner, getEffectiveUserId } from "@/lib/api-auth";
import {
  contextoDeEnvio, prazoDiretoEncerrado, enviarTextoCanal, enviarMidiaCanal,
  enviarModeloCanal, templatesDaLoja, type ContextoEnvio, type ResultadoEnvio,
} from "@/lib/chat-canal";
import {
  regraAnexo, rotuloDoAnexo, modelosDeRetomada, fotosDoCarro, nomeDoCarro, textoDoCarro, COLUNAS_CARRO_CHAT,
} from "@/lib/chat-envio";
import { urlVitrine } from "@/lib/repasse";
import { aplicarStatusPendente } from "@/lib/chat-status";

export const maxDuration = 60;

type Saida = { resultado: ResultadoEnvio; content: string; media_url?: string; media_tipo?: string };

class Recusa extends Error {}

async function despachar(c: ContextoEnvio, corpo: any, leadId: string, userId: string): Promise<Saida> {
  const tipo = corpo.tipo ?? "texto";

  if (tipo === "texto") {
    const texto = String(corpo.message ?? "").trim();
    if (!texto) throw new Recusa("Mensagem vazia.");
    return { resultado: await enviarTextoCanal(c, texto), content: texto };
  }

  if (tipo === "anexo") {
    const ref = String(corpo.anexo?.ref ?? "");
    const nome = String(corpo.anexo?.nome ?? "").replace(/[\r\n\\/]+/g, " ").slice(0, 120);
    const legenda = String(corpo.message ?? "").trim();
    // Só vale arquivo dentro da pasta deste tenant e deste lead.
    const video = new RegExp(`^chat/${userId}/${leadId}/[\\w-]+\\.mp4$`).test(ref);
    const arquivo = new RegExp(`^${userId}/${leadId}/painel-[\\w-]+\\.\\w+$`).test(ref);
    if (!video && !arquivo) throw new Recusa("Anexo inválido.");
    const regra = regraAnexo(c.canal, String(corpo.anexo?.mime ?? ""), Number(corpo.anexo?.tamanho));
    if (!regra.ok) throw new Recusa(regra.erro);

    let url: string;
    let guardada: string;
    if (video) {
      url = guardada = `${process.env.R2_PUBLIC_URL}/${ref}`;
    } else {
      const { data } = await supabaseAdmin.storage.from("fotos-clientes").createSignedUrl(ref, 3600);
      if (!data?.signedUrl) throw new Recusa("O arquivo não chegou ao armazenamento. Anexe de novo.");
      url = data.signedUrl;
      guardada = `/api/chat-media/${ref}`;
    }
    return {
      resultado: await enviarMidiaCanal(c, { tipo: regra.tipo, url, mime: regra.mime, nome: nome || `arquivo.${regra.ext}`, legenda }),
      content: legenda || rotuloDoAnexo(regra.tipo, nome),
      media_url: guardada,
      media_tipo: regra.tipo,
    };
  }

  if (tipo === "carro_foto" || tipo === "carro_texto") {
    const { data } = await supabaseAdmin.from("veiculos").select(COLUNAS_CARRO_CHAT)
      .eq("id", String(corpo.veiculo_id ?? "")).eq("user_id", userId).eq("status_venda", "DISPONIVEL").limit(1);
    const v: any = data?.[0];
    if (!v) throw new Recusa("Esse carro não está mais disponível no estoque.");
    if (tipo === "carro_texto") {
      const texto = textoDoCarro(v, urlVitrine(c.cfg));
      return { resultado: await enviarTextoCanal(c, texto), content: texto };
    }
    const url = fotosDoCarro(v)[Number(corpo.indice ?? 0)];
    if (!url) throw new Recusa("Foto não encontrada no cadastro.");
    const mime = /\.png(\?|$)/i.test(url) ? "image/png" : "image/jpeg";
    return {
      resultado: await enviarMidiaCanal(c, { tipo: "foto", url, mime, nome: "foto.jpg" }),
      content: `📷 ${nomeDoCarro(v)}`,
      media_url: url,
      media_tipo: "foto",
    };
  }

  if (tipo === "modelo") {
    if (c.canal !== "whatsapp_meta") throw new Recusa("Modelo de mensagem só existe no WhatsApp da Meta.");
    const modelo = modelosDeRetomada((await templatesDaLoja(c)) ?? [], c.nomeCliente, c.nomeLoja)
      .find((m) => m.nome === corpo.modelo);
    if (!modelo) throw new Recusa("Esse modelo não está aprovado na conta da loja.");
    return { resultado: await enviarModeloCanal(c, modelo), content: modelo.texto };
  }

  throw new Recusa("Tipo de envio desconhecido.");
}

// Sem a migration 080 as colunas de status não existem; e um `media_tipo` novo
// pode ser recusado pelo banco. A mensagem já saiu: grava com o que der.
async function gravar(linha: Record<string, unknown>) {
  const { canal_msg_id, status_envio: _s, ...semStatus } = linha;
  const { media_tipo: _t, ...minima } = semStatus;
  let ultimoErro = "";
  for (const tentativa of [linha, semStatus, minima]) {
    const { data, error } = await supabaseAdmin.from("mensagens").insert(tentativa).select("*").single();
    if (!error) {
      if (canal_msg_id && tentativa === linha) await aplicarStatusPendente(String(canal_msg_id));
      return data;
    }
    ultimoErro = error.message;
  }
  console.error(`🚨 [chat/send] enviado mas não gravado (lead ${linha.lead_id}): ${ultimoErro}`);
  return null;
}

export async function POST(req: NextRequest) {
  try {
    const corpo = await req.json();
    const leadId = corpo?.lead_id;
    if (!leadId) return NextResponse.json({ success: false, error: "Missing required fields" }, { status: 400 });

    // Verifica que o lead pertence ao tenant autenticado
    const { user, error: authError } = await requireLeadOwner(leadId);
    if (authError) return authError;
    const userId = getEffectiveUserId(user!);

    const c = await contextoDeEnvio(leadId, userId);
    if ("erro" in c) return NextResponse.json({ success: false, error: c.erro }, { status: 400 });
    const prazo = prazoDiretoEncerrado(c);
    if (prazo) return NextResponse.json({ success: false, error: prazo }, { status: 400 });

    const { resultado, content, media_url, media_tipo } = await despachar(c, corpo, leadId, userId);
    if (!resultado.ok) {
      return NextResponse.json({ success: false, error: resultado.erro ?? "O envio falhou." }, { status: 502 });
    }

    const [mensagem] = await Promise.all([
      gravar({
        lead_id: leadId,
        content,
        remetente: "agente",
        enviado_por_humano: true, // enviado pelo vendedor via painel (não é a IA)
        ...(media_url ? { media_url, media_tipo } : {}),
        status_envio: "enviada",
        canal_msg_id: resultado.id ?? null,
      }),
      supabaseAdmin
        .from("leads")
        .update({ em_atendimento_humano: true, updated_at: new Date().toISOString() })
        .eq("id", leadId),
    ]);

    return NextResponse.json({ success: true, mensagem, aviso: resultado.aviso });
  } catch (error: unknown) {
    if (error instanceof Recusa) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
