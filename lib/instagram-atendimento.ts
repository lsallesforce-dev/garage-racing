// lib/instagram-atendimento.ts
// Entrada do Instagram (direct e comentários) e da Página do Facebook
// (Messenger e comentários). As duas redes usam o mesmo token de Página, o mesmo
// endpoint de envio e as mesmas regras de janela — por isso moram juntas.
//
// Chamado por dois lugares:
//   - app/api/webhook/meta (objeto "instagram"), em tempo real;
//   - app/api/cron/ig-comentarios, que varre os posts recentes. A varredura
//     existe porque a Meta só entrega o webhook `comments` com Advanced Access;
//     depois de aprovado ela continua como rede de segurança.
//
// O direct reusa o pipeline do agente (lib/process-whatsapp.ts) com
// canal="instagram". Aqui fica só o que é próprio do Instagram: achar o tenant
// pela conta, separar eco do lojista de eco do sistema, e os comentários.

import { aplicarStatusSocial } from "@/lib/chat-status";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { processWhatsAppMessage, type GarageConfig, type WhatsAppJobPayload } from "@/lib/process-whatsapp";
import { isDuplicateMessage, rateLimit, debounceClientImages } from "@/lib/redis";
import { logWebhookError } from "@/lib/error-log";
import { CONFIG_GARAGE_SELECT } from "@/lib/config-garage";
import { assinaturaAtiva } from "@/lib/assinatura";
import { cleanModelo } from "@/lib/marketing-kit";
import { geminiFlashSales, geminiFlashFallback, parseGeminiJson, JSON_ESTRITO } from "@/lib/gemini";
import {
  type IgCreds, type IgComentario,
  type RedeSocial, waIdSocial, perfilIg, ehEnvioDoSistema,
  sendIgPrivateReply, replyIgComment, replyFbComment, listarComentarios, legendaDoPost,
  abrirEco, fecharEco, esperarEcos, marcarLojaFalou, lojaFalouMarcado,
  primeiroContato, lerPrimeiroContato, historicoDaPessoa, tenantRemetente, dadosDaMidia, abrirRef, fecharRef, esperarRefs,
} from "@/lib/instagram";
import { refsDaMensagem, contextoDaRef, separarLinks, carroTemLink, type RefMidia } from "@/lib/post-direct";
import { lojaFalouAntes, ehEcoAutomatico, turnosRapidosSeguidos, ROBO_TURNOS } from "@/lib/instagram-regras";
import { capturarFotosDireto, temFotoPraLer, type ImagemDireto } from "@/lib/midia-direto";
import { MARCA_FOTO_CLIENTE, PREFIXO_FOTO_EXTRA } from "@/lib/midia-chat";

interface TenantIg {
  userId: string;
  /** Por qual rede este evento chegou. Decide o prefixo do lead e a resposta pública. */
  rede: RedeSocial;
  creds: IgCreds;
  config: GarageConfig & Record<string, any>;
}

/** Resolve o tenant pela conta do Instagram (o `entry.id` do webhook). */
export async function tenantDoInstagram(igId: string): Promise<TenantIg | null> {
  if (!igId) return null;
  const { data: pags } = await supabaseAdmin
    .from("meta_paginas")
    .select("user_id, page_id, page_access_token")
    .eq("instagram_actor_id", igId)
    .order("created_at", { ascending: false })
    .limit(1);
  const p = pags?.[0];
  if (!p?.user_id || !p.page_access_token) return null;
  return tenantPorUserId(p.user_id, { pageId: p.page_id, pageToken: p.page_access_token, igId }, "instagram");
}

/** Resolve o tenant pela Página do Facebook (o `entry.id` do objeto "page"). */
export async function tenantDaPagina(pageId: string): Promise<TenantIg | null> {
  if (!pageId) return null;
  const { data: pags } = await supabaseAdmin
    .from("meta_paginas")
    .select("user_id, page_id, page_access_token, instagram_actor_id")
    .eq("page_id", pageId)
    .order("created_at", { ascending: false })
    .limit(1);
  const p = pags?.[0];
  if (!p?.user_id || !p.page_access_token) return null;
  return tenantPorUserId(p.user_id, { pageId: p.page_id, pageToken: p.page_access_token, igId: p.instagram_actor_id }, "facebook");
}

async function tenantPorUserId(userId: string, creds: IgCreds, rede: RedeSocial): Promise<TenantIg | null> {
  const { data: cfgs } = await supabaseAdmin
    .from("config_garage")
    .select(CONFIG_GARAGE_SELECT)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  const config = cfgs?.[0] as any;
  if (!config) return null;
  return { userId, rede, creds, config };
}

// ─── Direct ───────────────────────────────────────────────────────────────────

/** Texto que representa a mensagem no histórico quando ela não é só texto. */
export function conteudoDaMensagem(msg: any, rede: RedeSocial): { texto: string; audioUrl?: string; refs?: RefMidia[]; resto?: string } {
  const texto = String(msg?.text ?? "").trim();
  // Post/story antes de foto: a prévia do post não é foto do carro do cliente.
  // Aqui só o contexto genérico; o carro é achado depois (comContextoDoCarro).
  // O post também chega como LINK no texto, sem anexo (teste real, 01/12).
  const { refs: links, resto } = separarLinks(texto);
  const refs = [...refsDaMensagem(msg), ...links];
  if (refs.length) return { texto: [...refs.map(() => contextoDaRef(rede, null)), resto].filter(Boolean).join("\n"), refs, resto };
  const anexos: any[] = Array.isArray(msg?.attachments) ? msg.attachments : [];
  const tipos = anexos.map((a) => String(a?.type ?? ""));

  const audio = anexos.find((a) => a?.type === "audio" && a?.payload?.url);
  if (audio && !texto) return { texto: "", audioUrl: audio.payload.url };

  if (tipos.includes("image")) return { texto: texto ? `[Cliente enviou uma foto]\n${texto}` : "[Cliente enviou uma foto]" };
  if (tipos.includes("video")) return { texto: texto ? `[Cliente enviou um vídeo]\n${texto}` : "[Cliente enviou um vídeo]" };
  if (tipos.includes("story_mention")) return { texto: "[Cliente mencionou a loja num story]" };
  // A Meta avisa que houve mensagem mas não diz o quê (na API, o post
  // compartilhado de 29/11 na APROVE aparece assim). Não pode sumir.
  if (!texto && msg?.is_unsupported) return { texto: contextoDaRef(rede, null) };
  return { texto };
}

/**
 * Lojista respondeu pelo app do Instagram → vira histórico e a IA sai da conversa.
 * Sem lead ainda (a loja puxou conversa): guarda a marca, e o lead nasce em
 * atendimento humano quando a pessoa responder. Não cria lead aqui: a loja
 * falando com um amigo que nunca responde não pode aparecer no Chat.
 */
async function tratarEco(t: TenantIg, ev: any, pendentes: Promise<void>[]): Promise<void> {
  const mid: string | null = ev?.message?.mid ?? null;
  const cliente = String(ev?.recipient?.id ?? "");
  if (!cliente) return;
  const waId = waIdSocial(t.rede, cliente);

  const marca = mid ?? `sem-mid-${Date.now()}`;
  await abrirEco(t.userId, waId, marca);
  try {
    // O eco pode chegar antes de o envio terminar de anotar o id no Redis.
    for (let i = 0; i <= 10; i++) {
      if (await ehEnvioDoSistema(mid)) return;
      if (i < 10) await new Promise((r) => setTimeout(r, 250));
    }
    if (mid && await isDuplicateMessage(t.userId, mid)) return;

    if (ehEcoAutomatico(Number(ev?.timestamp), await lerPrimeiroContato(t.userId, waId))) {
      console.log(`🤖 [${t.rede}] saudação automática da loja no 1º contato — não é alguém assumindo`);
      return;
    }

    const acharLead = async () => (await supabaseAdmin
      .from("leads").select("id")
      .eq("user_id", t.userId).eq("wa_id", waId).limit(1)).data?.[0]?.id ?? null;
    let leadId = await acharLead();
    if (!leadId) {
      await marcarLojaFalou(t.userId, waId);
      // A pessoa pode ter respondido (e virado lead) enquanto o eco era analisado.
      leadId = await acharLead();
      if (!leadId) {
        console.log(`🙋 [${t.rede}] loja falou primeiro, sem lead ainda — a resposta entra em atendimento humano`);
        return;
      }
    }

    const texto = String(ev?.message?.text ?? "").trim();
    const [{ data: gravada }] = await Promise.all([
      supabaseAdmin.from("mensagens").insert({
        lead_id: leadId,
        content: texto || `[mídia enviada pelo ${t.rede === "facebook" ? "Messenger" : "Instagram"}]`,
        remetente: "agente",
        enviado_por_humano: true,
      }).select("id").limit(1),
      supabaseAdmin.from("leads")
        .update({ em_atendimento_humano: true, updated_at: new Date().toISOString() })
        .eq("id", leadId),
    ]);
    // Foto que a loja mandou pelo app. Não é esperada aqui: o eco aberto segura a
    // mensagem seguinte do cliente.
    const fotos = gravada?.[0]?.id ? capturarFotosDireto(t.userId, ev?.message) : null;
    if (fotos) {
      fotos.vincular(gravada![0].id, leadId);
      pendentes.push(fotos.fim());
    }
    console.log(`🙋 [${t.rede}] lojista respondeu pelo app — lead ${leadId} em atendimento humano`);
  } finally {
    await fecharEco(t.userId, waId, marca);
  }
}

/** Textos que o sistema mandou pra esta pessoa como resposta privada a comentário. */
async function respostasPrivadasPara(t: TenantIg, igsid: string, username: string | null): Promise<string[]> {
  const filtros = [`autor_id.eq.${igsid}`];
  if (username && /^[\w.]+$/.test(username)) filtros.push(`autor_username.eq.${username}`);
  const { data } = await supabaseAdmin
    .from("ig_comentarios").select("detalhe")
    .eq("user_id", t.userId).eq("canal", t.rede).in("acao", ["respondido", "respondido_b2b"])
    .or(filtros.join(",")).limit(20);
  return (data ?? []).map((c: any) => String(c.detalhe ?? "")).filter(Boolean);
}

/**
 * Quem comentou num post e recebeu a resposta privada ainda não é lead: ele só
 * vira quando responde no direct. Aqui a conversa nasce já sabendo de qual carro
 * se trata e com a mensagem que a loja mandou no histórico.
 *
 * Lead que JÁ existe também passa por aqui: se o comentário respondido é mais
 * novo que a última mensagem da conversa, o carro do post vira o carro em foco
 * e a resposta privada entra no histórico. Sem isso a IA seguia no carro da
 * conversa antiga (teste de 12/11: comentou no Corolla, IA respondeu do HB20).
 * A própria mensagem inserida fica mais nova que o comentário, então o mesmo
 * comentário não é aplicado duas vezes.
 */
async function semearLeadDoComentario(
  t: TenantIg, igsid: string, username: string | null, leadIdExistente: string | null = null,
): Promise<void> {
  const desde = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const filtros = [`autor_id.eq.${igsid}`];
  if (username && /^[\w.]+$/.test(username)) filtros.push(`autor_username.eq.${username}`);
  const { data: coms } = await supabaseAdmin
    .from("ig_comentarios")
    .select("veiculo_id, texto, detalhe, created_at")
    .eq("user_id", t.userId).eq("canal", t.rede).eq("acao", "respondido")
    .gte("created_at", desde)
    .or(filtros.join(","))
    .order("created_at", { ascending: false })
    .limit(1);
  const c = coms?.[0];
  if (!c) return;

  if (leadIdExistente) {
    const { data: ultimas } = await supabaseAdmin
      .from("mensagens").select("created_at")
      .eq("lead_id", leadIdExistente)
      .order("created_at", { ascending: false }).limit(1);
    const ultima = ultimas?.[0]?.created_at;
    if (ultima && new Date(ultima).getTime() >= new Date(c.created_at).getTime()) return;
    await supabaseAdmin.from("leads").update({
      ...(c.veiculo_id ? { veiculo_id: c.veiculo_id } : {}),
      origem_mensagem: `Comentou no post: "${String(c.texto ?? "").slice(0, 120)}"`,
      updated_at: new Date().toISOString(),
    }).eq("id", leadIdExistente);
    if (c.detalhe) {
      await supabaseAdmin.from("mensagens").insert({ lead_id: leadIdExistente, content: c.detalhe, remetente: "agente" });
    }
    console.log(`🔁 [${t.rede}] lead ${leadIdExistente} comentou de novo — carro em foco ${c.veiculo_id ?? "—"}`);
    return;
  }

  const { data: novo } = await supabaseAdmin
    .from("leads")
    .upsert({
      user_id: t.userId,
      wa_id: waIdSocial(t.rede, igsid),
      canal: t.rede,
      origem: t.rede,
      origem_mensagem: `Comentou no post: "${String(c.texto ?? "").slice(0, 120)}"`,
      ...(c.veiculo_id ? { veiculo_id: c.veiculo_id } : {}),
      ...(username ? { ig_username: username } : {}),
    }, { onConflict: "user_id, wa_id" })
    .select("id").limit(1);
  const leadId = novo?.[0]?.id;
  if (leadId && c.detalhe) {
    await supabaseAdmin.from("mensagens").insert({ lead_id: leadId, content: c.detalhe, remetente: "agente" });
  }
}

const CAMPOS_CARRO = "id, marca, modelo, ano, ano_modelo, preco_sugerido, quilometragem_estimada, status_venda";

/**
 * Carro de um post/story que o CLIENTE mandou. Diferente do comentário
 * (carroDoPost): aqui carro vendido também volta, porque a IA precisa dizer que
 * foi vendido, e o post pode não ser da loja.
 */
export async function carroDaRef(t: TenantIg, ref: RefMidia): Promise<{ carro: any | null; terceiro: boolean }> {
  const nada = { carro: null, terceiro: false };
  // Link no texto: só o endereço exato de um post que o AutoZap publicou. Se não
  // casar, não dá pra saber se é da loja — não vira "outro perfil".
  if (ref.chave) {
    const { data: todos } = await supabaseAdmin
      .from("veiculos").select(`${CAMPOS_CARRO}, marketing_posts`).eq("user_id", t.userId).limit(1000);
    const casam = (todos ?? []).filter((v: any) => carroTemLink(v.marketing_posts, ref.chave!));
    return casam.length === 1 ? { carro: casam[0], terceiro: false } : nada;
  }
  if (!ref.id) return nada;
  // 1. O id é de um post que o AutoZap publicou nesta loja (vale mesmo com o
  //    post já apagado ou o story expirado). Filtro em STRING de JSON, ver carroDoPost.
  const { data: porId } = await supabaseAdmin
    .from("veiculos").select(CAMPOS_CARRO).eq("user_id", t.userId)
    .contains("marketing_posts", JSON.stringify([{ post_id: ref.id }])).limit(2);
  if (porId?.length === 1) return { carro: porId[0], terceiro: false };

  // 2. Pergunta à Meta de quem é. Só segue se for da própria loja.
  const m = await dadosDaMidia(ref.id, t.creds);
  if (!m) return nada;
  if (!m.dono || m.dono !== String(t.creds.igId ?? "")) return { carro: null, terceiro: !!m.dono };

  // 3. Mesmo post com outro id: compara o endereço.
  const curto = m.permalink?.match(/\/(?:p|reel|tv)\/([\w-]+)/)?.[1];
  const { data: todos } = await supabaseAdmin
    .from("veiculos").select(`${CAMPOS_CARRO}, marketing_posts`).eq("user_id", t.userId).limit(1000);
  if (curto) {
    const casam = (todos ?? []).filter((v: any) => carroTemLink(v.marketing_posts, `ig:${curto}`));
    if (casam.length === 1) return { carro: casam[0], terceiro: false };
  }

  // 4. Legenda, só como apoio: exige o modelo E o ano ou o preço, e um carro só
  //    na frente (vendido também concorre, senão o parecido ganharia).
  const p = pontuarPelaLegenda(m.legenda, todos ?? []);
  if (p[0] && p[0].score >= 150 && (!p[1] || p[1].score < p[0].score)) return { carro: p[0].v, terceiro: false };
  return nada;
}

async function comContextoDoCarro(t: TenantIg, refs: RefMidia[], textoCliente: string): Promise<{ texto: string; focoId: string | null }> {
  const blocos: string[] = [];
  let focoId: string | null = null;
  for (const r of refs) {
    const { carro, terceiro } = await carroDaRef(t, r).catch(() => ({ carro: null, terceiro: false }));
    const vendido = carro?.status_venda === "VENDIDO";
    blocos.push(contextoDaRef(t.rede, carro, vendido));
    focoId = carro && !vendido ? carro.id : null;
    console.log(`📎 [${t.rede}] ${r.tipo} ${r.id ?? r.chave ?? "sem id"} → ${carro ? `${carro.id} (${carro.status_venda})` : terceiro ? "outro perfil" : "carro não identificado"}`);
  }
  return { texto: [...blocos, textoCliente].filter(Boolean).join("\n"), focoId };
}

/** Quanto a mensagem espera a foto baixar antes de seguir sem leitura. */
const TETO_DOWNLOAD_MS = 8_000;

/**
 * 2ª foto em diante da mesma leva (janela do debounce do WhatsApp). Entra no Chat
 * e não vira turno: sem leitura, sem resposta, sem alerta. false = não deu pra
 * guardar (a mensagem segue o caminho normal).
 */
async function guardarFotoExtra(t: TenantIg, phone: string, imagem: ImagemDireto): Promise<boolean> {
  // Lead novo: quem cria é o job da 1ª foto, que pode ainda estar a caminho.
  let leadId: string | null = null;
  for (let i = 0; i < 20 && !leadId; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000));
    const { data } = await supabaseAdmin
      .from("leads").select("id").eq("user_id", t.userId).eq("wa_id", phone).limit(1);
    leadId = data?.[0]?.id ?? null;
  }
  if (!leadId) return false;
  const url = await imagem.guardar(leadId, PREFIXO_FOTO_EXTRA);
  if (!url) return false;
  const { error } = await supabaseAdmin.from("mensagens").insert({
    lead_id: leadId, content: MARCA_FOTO_CLIENTE, remetente: "usuario", media_url: url, media_tipo: "foto",
  });
  // Com o arquivo já enviado, não volta pro caminho normal: o endereço "extra"
  // na linha de um turno tiraria a mensagem da rajada.
  if (error) {
    console.warn(`⚠️ [${t.rede}] foto adicional não gravada no lead ${leadId}: ${error.message}`);
    return true;
  }
  await supabaseAdmin.from("leads").update({ updated_at: new Date().toISOString() }).eq("id", leadId);
  console.log(`📸 [${t.rede}] foto adicional guardada no lead ${leadId} — sem nova leitura`);
  return true;
}

async function tratarMensagem(t: TenantIg, ev: any, pendentes: Promise<void>[]): Promise<void> {
  const msg = ev?.message;
  if (!msg || msg.is_deleted) return;          // leitura, reação, postback, apagada
  if (msg.is_echo) return tratarEco(t, ev, pendentes);

  const igsid = String(ev?.sender?.id ?? "");
  if (!igsid || igsid === t.creds.igId || igsid === t.creds.pageId) return;
  const mid: string | null = msg.mid ?? null;
  if (mid && await isDuplicateMessage(t.userId, mid)) return;

  if (!assinaturaAtiva(t.config as any)) {
    console.warn(`⏸️ [${t.rede}] tenant ${t.userId} com acesso expirado — mensagem ignorada`);
    return;
  }

  const { texto: textoBase, audioUrl, refs, resto } = conteudoDaMensagem(msg, t.rede);
  if (!textoBase && !audioUrl) return;

  // Só a forma do que chegou, sem texto nem endereço: pra conhecer o ig_post real.
  if (msg.attachments?.length || msg.reply_to || msg.is_unsupported) {
    const forma = (msg.attachments ?? []).map((a: any) => `${a?.type}{${Object.keys(a?.payload ?? {}).join(",")}}`).join(" ");
    console.log(`🧩 [${t.rede}] campos=${Object.keys(msg).join(",")} anexos=${forma || "-"} reply_to=${Object.keys(msg.reply_to ?? {}).join(",") || "-"}`);
  }

  const phone = waIdSocial(t.rede, igsid);
  const marcaRef = mid ?? `sem-mid-${Date.now()}`;
  if (refs?.length) await abrirRef(t.userId, phone, marcaRef);
  const { data: leads } = await supabaseAdmin
    .from("leads").select("id, nome, ig_username")
    .eq("user_id", t.userId).eq("wa_id", phone).limit(1);
  const leadExistente = leads?.[0] ?? null;

  // Anota já o horário do 1º contato: a saudação automática da loja ecoa em
  // segundos e é por ele que o eco sabe que não é alguém digitando.
  const antesDe = leadExistente ? 0 : await primeiroContato(t.userId, phone, Number(ev?.timestamp) || Date.now());

  // Perfil só quando falta: é uma chamada à Meta por mensagem.
  const igPerfil = !leadExistente?.nome || !leadExistente?.ig_username
    ? await perfilIg(igsid, t.creds, t.rede)
    : { nome: leadExistente.nome, username: leadExistente.ig_username };

  // IA contra IA: quem escreve é a conta de outra loja do AutoZap. A mensagem
  // fica no Chat e mais nada acontece: sem resposta, sem alerta, sem pipeline
  // (01/12: a Júlia da APROVE e a IA do AutoZap conversaram 1 minuto sozinhas).
  let historico: Awaited<ReturnType<typeof historicoDaPessoa>> = null;
  if (!leadExistente) historico = await historicoDaPessoa(igsid, t.creds, t.rede);
  const arroba = igPerfil.username ?? leadExistente?.ig_username ?? historico?.username ?? null;
  const outroTenant = await tenantRemetente(t.userId, igsid, arroba);
  if (outroTenant) {
    let leadId: string | null = leadExistente?.id ?? null;
    if (!leadId) {
      const { data: novo } = await supabaseAdmin.from("leads").upsert({
        user_id: t.userId, wa_id: phone, canal: t.rede, origem: t.rede, em_atendimento_humano: true,
        ...(igPerfil.nome ? { nome: igPerfil.nome } : {}), ...(arroba ? { ig_username: arroba } : {}),
      }, { onConflict: "user_id, wa_id" }).select("id").limit(1);
      leadId = novo?.[0]?.id ?? null;
    }
    if (leadId) await supabaseAdmin.from("mensagens").insert({ lead_id: leadId, content: textoBase || "[áudio]", remetente: "usuario" });
    console.log(`🔒 [${t.rede}] remetente é a conta do tenant ${outroTenant} — IA não responde outra IA`);
    return;
  }

  // IA desligada (interruptor do direct, que vale pro Messenger também, ou agente pausado): a mensagem entra
  // no Chat pro vendedor responder, e o agente não gera resposta.
  const iaLigada = t.config.ig_direct_ia === true && t.config.agente_pausado !== true;
  const idadeMs = ev?.timestamp ? Date.now() - Number(ev.timestamp) : 0;
  const atrasada = Number.isFinite(idadeMs) && idadeMs > 15 * 60 * 1000;

  // Foto anexada pelo cliente vai pro mesmo leitor de imagem do WhatsApp. Prévia
  // de post/story tem carro próprio e não é lida; sem resposta da IA, também não
  // (a pré-avaliação responderia mesmo assim).
  const fotos = capturarFotosDireto(t.userId, msg);
  let imagem: ImagemDireto | null = null;
  if (fotos && iaLigada && !atrasada && !refs?.length && temFotoPraLer(msg)) {
    imagem = await fotos.aguardar(TETO_DOWNLOAD_MS);
    // Mesma regra do WhatsApp pra leva de fotos: uma leitura e uma resposta.
    if (imagem && !String(msg.text ?? "").trim() && !(await debounceClientImages(t.userId, phone))) {
      if (await guardarFotoExtra(t, phone, imagem)) return;
      imagem = null;
    }
  }

  let texto = textoBase;
  let foco: { id: string | null } | null = null;
  if (refs?.length) {
    const lido = await comContextoDoCarro(t, refs, resto ?? "");
    texto = lido.texto;
    foco = { id: lido.focoId };
    await fecharRef(t.userId, phone, marcaRef);
  } else await esperarRefs(t.userId, phone);

  // A loja falou primeiro (ou já atende esta pessoa à mão): o lead nasce em
  // atendimento humano e o pipeline só guarda a mensagem. Sem conseguir ler o
  // histórico, não responde.
  if (!leadExistente) {
    await esperarEcos(t.userId, phone);
    const motivo =
      (await lojaFalouMarcado(t.userId, phone)) ? "a loja escreveu pelo app"
      : !historico ? "histórico da Meta indisponível"
      : lojaFalouAntes(historico.msgs, antesDe, await respostasPrivadasPara(t, igsid, arroba)) ? "a loja já falava com esta pessoa"
      : null;
    if (motivo) {
      await supabaseAdmin.from("leads").upsert({
        user_id: t.userId, wa_id: phone, canal: t.rede, origem: t.rede, em_atendimento_humano: true,
        ...(arroba ? { ig_username: arroba } : {}),
      }, { onConflict: "user_id, wa_id" });
      console.log(`🙋 [${t.rede}] lead novo em atendimento humano — ${motivo}`);
      if (!historico) await logWebhookError({ tenantUserId: t.userId, phone, messageId: mid, etapa: `historico_${t.rede}`, erro: "sem histórico da Meta: lead entrou em atendimento humano" }).catch(() => {});
    }
  } else {
    // Robô de fora: muitos turnos seguidos respondendo o agente em segundos.
    const { data: ult } = await supabaseAdmin
      .from("mensagens").select("remetente, enviado_por_humano, created_at")
      .eq("lead_id", leadExistente.id).order("created_at", { ascending: false }).limit(60);
    const turnos = (ult ?? []).reverse().map((m: any) => ({ remetente: m.remetente, humano: m.enviado_por_humano, em: new Date(m.created_at).getTime() }));
    const rapidos = turnosRapidosSeguidos([...turnos, { remetente: "usuario", em: Date.now() }]);
    if (rapidos >= ROBO_TURNOS) {
      await supabaseAdmin.from("leads").update({ em_atendimento_humano: true }).eq("id", leadExistente.id);
      console.warn(`🤖 [${t.rede}] lead ${leadExistente.id}: ${rapidos} turnos seguidos em segundos — parece robô, atendimento humano`);
    }
  }

  await semearLeadDoComentario(t, igsid, igPerfil.username, leadExistente?.id ?? null);

  // Carro do post já vai no lead antes do pipeline, como no comentário: é ele que
  // diz "lead com carro definido". Post sem carro disponível tira o foco antigo,
  // senão "Valor" responderia o preço do carro da conversa passada.
  if (foco && (foco.id || leadExistente)) {
    await supabaseAdmin.from("leads").upsert({
      user_id: t.userId, wa_id: phone, canal: t.rede, origem: t.rede, veiculo_id: foco.id,
    }, { onConflict: "user_id, wa_id" });
  }

  const { allowed } = await rateLimit(`msg:${t.userId}`, t.config.plano_ativo ? 1000 : 200, 86400);
  // Com a foto entregue, o texto é o do WhatsApp (legenda ou marca de foto). Sem
  // ela, segue o texto de sempre e a foto entra na linha quando terminar de baixar.
  const ler = allowed ? imagem : null;
  if (ler) texto = String(msg.text ?? "").trim() || MARCA_FOTO_CLIENTE;

  const job: WhatsAppJobPayload = {
    phone,
    rawMessage: texto,
    ...(audioUrl ? { audioUrl } : {}),
    messageId: mid,
    tenantUserId: t.userId,
    garageConfig: t.config,
    canal: t.rede,
    igCreds: t.creds,
    igPerfil,
    ...(!iaLigada || !allowed || atrasada ? { skipSend: true } : {}),
    ...(ler ? { imagemDireto: ler } : fotos ? { aoGravarMensagem: fotos.vincular } : {}),
  };

  const ESPERAS = [0, 3_000, 15_000];
  let ultimoErro: unknown;
  for (let i = 0; i < ESPERAS.length; i++) {
    if (ESPERAS[i] > 0) await new Promise((r) => setTimeout(r, ESPERAS[i]));
    try {
      await processWhatsAppMessage(job);
      if (fotos) pendentes.push(fotos.fim());
      return;
    } catch (e) {
      ultimoErro = e;
    }
  }
  if (fotos) pendentes.push(fotos.fim());
  await logWebhookError({ tenantUserId: t.userId, phone, messageId: mid, etapa: `processamento_${t.rede}`, erro: ultimoErro });
}

// ─── Comentários ──────────────────────────────────────────────────────────────

const PROMPT_COMENTARIO = `Você lê um comentário feito no post de um carro à venda no Instagram ou no Facebook de uma revenda.
Responda se quem comentou parece INTERESSADO EM COMPRAR ou quer INFORMAÇÃO sobre o carro.

É interessado (true): pergunta preço, valor, km, ano, parcela, entrada, financiamento, troca, cidade, "ainda tem?",
"disponível?", "quero", "interessado", "me chama", "valor?", "manda no direct".

NÃO é (false): elogio solto ("lindo", "top", só emoji), marcação de amigo sem pergunta, piada, crítica, spam,
propaganda, outro lojista oferecendo serviço, comentário do próprio dono.

Na dúvida, false.

Responda APENAS JSON: {"interessado": true|false, "confianca": 0.0-1.0}

COMENTÁRIO: `;

// Página da própria AutoZap: os posts de carro (Corolla DEMO) são o ensaio do
// App Review e seguem o fluxo normal. Os posts do PRODUTO (reels do sistema)
// não têm carro: quem comenta ali é lojista, não comprador — vai pra Mari.
const TENANT_AUTOZAP = "9e80d6e1-7ad9-4578-a848-1dd61fc36c9a";

const PROMPT_COMENTARIO_B2B = `Você lê um comentário feito num post do AutoZap, um sistema de marketing e vendas para revendas de carros.
Responda se quem comentou parece INTERESSADO no sistema ou quer INFORMAÇÃO sobre ele.

É interessado (true): pergunta preço, valor, plano, mensalidade, como funciona, se serve pra loja dele, pede teste,
demonstração ou contato, "quero", "tenho interesse", "tenho uma revenda/loja", "me chama", "manda no direct".

NÃO é (false): elogio solto ("top", "show", só emoji), marcação de amigo sem pergunta, piada, crítica, spam,
propaganda, comentário do próprio dono.

Na dúvida, false.

Responda APENAS JSON: {"interessado": true|false, "confianca": 0.0-1.0}

COMENTÁRIO: `;

async function comentarioDeComprador(texto: string, prompt = PROMPT_COMENTARIO): Promise<boolean> {
  const t = texto.trim().slice(0, 400);
  if (!t) return false;
  const chamar = async (model: typeof geminiFlashSales) => {
    const r = await model.generateContent({
      contents: [{ role: "user", parts: [{ text: prompt + JSON.stringify(t) }] }],
      systemInstruction: JSON_ESTRITO,
      generationConfig: { responseMimeType: "application/json" },
    });
    const parsed = parseGeminiJson(r.response.text().replace(/```json|```/g, "").trim());
    return parsed?.interessado === true && (Number(parsed?.confianca) || 0) >= 0.7;
  };
  try {
    return await chamar(geminiFlashSales);
  } catch {
    try { return await chamar(geminiFlashFallback); } catch { return false; }
  }
}

const brl = (v: unknown) =>
  Number(v) > 0 ? Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 }) : null;

// Até a Meta aprovar `instagram_manage_messages` (App Review), ela só entrega
// direct de quem tem cargo no app: o cliente comum responde a mensagem e a
// resposta nunca chega aqui (APROVE, 11/10 — erro 2534084 ao ler as conversas).
// Enquanto for assim, a resposta ao comentário leva o cliente pro WhatsApp da
// loja, onde o agente atende de verdade. Trocar pra `true` no dia da aprovação.
const DIRECT_LIBERADO_PELA_META = false;
// Tenant de teste (autozap@autozap.digital): quem comenta lá tem cargo no app,
// então o direct chega. É onde se ensaia e grava o vídeo do App Review, e o
// revisor da Meta precisa ver o convite pra responder no direct, não o WhatsApp.
// Loja real fica de fora: o cliente responderia no direct e ninguém receberia.
// APROVE liberada em 01/12/2026: instagram_manage_messages aprovada e direct real
// recebido e respondido. Carmatti fica fora ate reconectar o Facebook.
const TENANTS_COM_DIRECT_LIBERADO = new Set([
  "9e80d6e1-7ad9-4578-a848-1dd61fc36c9a", // AutoZap (teste)
  "223ad043-59a1-416f-aa78-83c74187f9f7", // APROVE
]);

/**
 * WhatsApp do agente escrito como telefone: "(17) 99188-8631". Era um wa.me com
 * a mensagem pronta, mas o Instagram não deixa link clicável na resposta privada
 * e o cliente via um texto enorme de %20 (APROVE, 05/11).
 */
function telefoneWhatsApp(config: any): string | null {
  const num = String(config?.whatsapp_agente || config?.whatsapp || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  if (num.length === 11) return `(${num.slice(0, 2)}) ${num.slice(2, 7)}-${num.slice(7)}`;
  if (num.length === 10) return `(${num.slice(0, 2)}) ${num.slice(2, 6)}-${num.slice(6)}`;
  return null;
}

/** Modelo sem a versão abreviada que sobra do cleanModelo ("T-Cross Comfor." → "T-Cross"). */
function nomeCurto(modelo: string): string {
  const limpo = cleanModelo(modelo) || modelo;
  return limpo.split(/\s+/).filter((w) => !w.endsWith(".")).join(" ") || limpo;
}

/**
 * Texto da resposta privada. Montado com dado do banco, sem IA: é UMA mensagem
 * só e não pode sair com preço inventado.
 */
function textoDaRespostaPrivada(config: any, v: any | null, userId: string): string {
  const loja = config?.nome_fantasia || config?.nome_empresa || "nossa loja";
  // cleanModelo: o cadastro traz a versão inteira ("COMPASS SPORT 2.0 4x2 Flex
  // 16V Aut."); na mensagem vai só o nome do carro, como na capa do kit.
  const nome = v
    ? [v.marca, nomeCurto(String(v.modelo ?? "")), v.ano_modelo || v.ano].filter(Boolean).join(" ")
    : null;
  const directLiberado = DIRECT_LIBERADO_PELA_META || TENANTS_COM_DIRECT_LIBERADO.has(userId);
  const wa = directLiberado && config?.ig_direct_ia === true ? null : telefoneWhatsApp(config);

  if (!v) {
    return `Oi! Aqui é da ${loja} 😊 Vi seu comentário no nosso post. ` +
      (wa
        ? `Me chama no WhatsApp ${wa} e conta qual carro te interessou, que já te passo valor, fotos e detalhes.`
        : `Qual carro te interessou? Me conta aqui que já te passo os detalhes.`);
  }
  const preco = brl(v.preco_sugerido);
  const km = Number(v.quilometragem_estimada) > 0 ? `${Number(v.quilometragem_estimada).toLocaleString("pt-BR")} km` : null;
  const dados = [preco, km].filter(Boolean).join(", ");
  return `Oi! Aqui é da ${loja} 😊 Vi seu comentário no post do ${nome}.` +
    (dados ? ` Ele está disponível: ${dados}.` : " Ele está disponível.") +
    (wa
      ? ` Quer mais fotos ou uma simulação de financiamento? Me chama no WhatsApp ${wa}.`
      : ` Quer mais fotos ou uma simulação de financiamento? É só responder aqui.`);
}

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Carro do estoque citado na legenda do post. Pontua como o seletor de foto do
 * agente: preço igual ao da legenda vale mais que tudo, depois ano, modelo e
 * marca. Sem o nome do modelo na legenda, não arrisca: devolve null e
 * a resposta sai genérica (APROVE, 06/11: reel do Civic postado pelo app do
 * Instagram respondia "conta qual carro te interessou").
 */
async function carroPelaLegenda(t: TenantIg, mediaId: string): Promise<any | null> {
  const legenda = await legendaDoPost(mediaId, t.creds, t.rede);
  if (!legenda) return null;
  const { data: estoque } = await supabaseAdmin
    .from("veiculos")
    .select("id, marca, modelo, ano, ano_modelo, preco_sugerido, quilometragem_estimada, status_venda")
    .eq("user_id", t.userId)
    .eq("status_venda", "DISPONIVEL")
    .limit(300);

  const pontuados = pontuarPelaLegenda(legenda, estoque ?? []);

  // Empate no topo = legenda ambígua (dois Civic 2019 sem preço): melhor genérico que errado.
  if (!pontuados.length || (pontuados[1] && pontuados[1].score === pontuados[0].score)) return null;
  console.log(`🔎 [${t.rede}] post ${mediaId} → carro ${pontuados[0].v.id} pela legenda (score ${pontuados[0].score})`);
  return pontuados[0].v;
}

function pontuarPelaLegenda(legenda: string, estoque: any[]): { v: any; score: number }[] {
  const txt = semAcento(legenda);
  const precosNaLegenda = new Set(
    [...legenda.matchAll(/R\$\s*([\d.]+)(?:,\d{2})?/g)].map((m) => Number(m[1].replace(/\./g, ""))).filter((n) => n > 1000),
  );
  return estoque.map((v: any) => {
    const palavras = (s: string) => semAcento(s).split(/[^a-z0-9-]+/).filter((w) => w.length >= 3);
    const modelo = palavras(cleanModelo(String(v.modelo ?? "")) || String(v.modelo ?? ""));
    // O nome do carro ("civic", "onix") tem que estar na legenda. Versão sozinha
    // ("sport", "flex") casa com metade do estoque.
    if (!modelo[0] || !txt.includes(modelo[0])) return { v, score: 0 };
    const acertosModelo = modelo.filter((w) => txt.includes(w)).length;
    let score = acertosModelo * 50;
    if (palavras(String(v.marca ?? "")).some((w) => txt.includes(w))) score += 30;
    if ([v.ano, v.ano_modelo].some((a) => a && txt.includes(String(a)))) score += 100;
    if (precosNaLegenda.has(Math.round(Number(v.preco_sugerido)))) score += 200;
    return { v, score };
  }).filter((p) => p.score > 0).sort((a, b) => b.score - a.score);
}

/** Carro do post: marketing_posts (postado pelo AutoZap) ou, se não achar, pela legenda. */
async function carroDoPost(t: TenantIg, mediaId: string): Promise<any | null> {
  // A postagem orgânica grava o id da mídia em marketing_posts.
  // ⚠️ O filtro vai como STRING de JSON. Passando o array direto, o supabase-js
  // monta um literal de array do Postgres ("{[object Object]}"), a consulta
  // falha calada e a resposta saía genérica mesmo com o post cadastrado
  // (APROVE, 11/10: "Qual a quilometragem?" no post do Compass).
  const { data: vs, error: erroVeiculo } = await supabaseAdmin
    .from("veiculos")
    .select("id, marca, modelo, ano, ano_modelo, preco_sugerido, quilometragem_estimada, status_venda")
    .eq("user_id", t.userId)
    .contains("marketing_posts", JSON.stringify([{ post_id: mediaId }]))
    .limit(1);
  if (erroVeiculo) console.error(`❌ [${t.rede}] carro do post ${mediaId}: ${erroVeiculo.message}`);
  // Post feito fora do AutoZap (reel postado pelo app do Instagram, por
  // exemplo) não está em marketing_posts: acha o carro pela legenda.
  return (vs?.[0] && vs[0].status_venda !== "VENDIDO" ? vs[0] : null)
    ?? await carroPelaLegenda(t, mediaId);
}

/** Processa UM comentário. Idempotente: a chave primária de ig_comentarios barra a repetição. */
export async function tratarComentario(t: TenantIg, c: IgComentario & { parentId?: string | null }): Promise<string> {
  if (t.config.ig_comentarios_ia !== true) return "desligado";
  if (!c.id || !c.texto.trim()) return "vazio";
  if (c.parentId) return "resposta";                         // resposta a outro comentário (inclui as nossas)
  if (c.autorId && (c.autorId === t.creds.igId || c.autorId === t.creds.pageId)) return "proprio";
  if (!assinaturaAtiva(t.config as any)) return "expirado";

  // Reserva o comentário ANTES de qualquer trabalho. Se já existe, outro
  // processo (webhook ou cron) chegou primeiro.
  const { error: jaExiste } = await supabaseAdmin.from("ig_comentarios").insert({
    comment_id: c.id,
    user_id: t.userId,
    canal: t.rede,
    media_id: c.mediaId,
    autor_id: c.autorId,
    autor_username: c.autorUsername,
    texto: c.texto.slice(0, 1000),
    acao: "ignorado",
  });
  if (jaExiste) return "duplicado";

  const fechar = async (acao: string, extra: Record<string, any> = {}) => {
    await supabaseAdmin.from("ig_comentarios").update({ acao, ...extra }).eq("comment_id", c.id);
    return acao;
  };

  // Resposta privada só vale até 7 dias do comentário.
  if (c.criadoEm && Date.now() - new Date(c.criadoEm).getTime() > 6.5 * 86_400_000) return fechar("ignorado", { detalhe: "comentário antigo" });

  // Página da AutoZap: post sem carro é post do produto → resposta de venda do
  // sistema, mandando pro WhatsApp da Mari (whatsapp_agente do tenant). Não
  // convida pro direct: lá quem responde é o agente de carro da loja de teste.
  const ehAutozap = t.userId === TENANT_AUTOZAP;
  const carroAutozap = ehAutozap ? await carroDoPost(t, c.mediaId) : null;
  if (ehAutozap && !carroAutozap) {
    if (!(await comentarioDeComprador(c.texto, PROMPT_COMENTARIO_B2B))) return fechar("ignorado", { detalhe: "post do produto" });
    const wa = telefoneWhatsApp(t.config);
    const textoB2b = `Oi! Aqui é a Mari, do AutoZap 😊 Vi seu comentário. ` +
      (wa
        ? `Me chama no WhatsApp ${wa} que eu te mostro o sistema funcionando com o estoque da sua revenda.`
        : `Dá uma olhada em autozap.digital que lá tem o nosso WhatsApp.`) +
      ` Dá pra testar 15 dias grátis.`;
    const erroB2b: { message?: string } = {};
    if (!(await sendIgPrivateReply(c.id, textoB2b, t.creds, erroB2b))) {
      return fechar("falhou", { detalhe: erroB2b.message ?? "Meta recusou a resposta privada" });
    }
    if (t.rede === "facebook") await replyFbComment(c.id, "Te mandei uma mensagem 😉", t.creds);
    else await replyIgComment(c.id, "Te mandei no direct 😉", t.creds);
    console.log(`💬 [${t.rede}] comentário ${c.id} no post do produto → Mari (B2B)`);
    // Ação própria: semearLeadDoComentario só lê "respondido" (carro).
    return fechar("respondido_b2b", { detalhe: textoB2b });
  }

  if (!(await comentarioDeComprador(c.texto))) return fechar("ignorado");

  const v = ehAutozap ? carroAutozap : await carroDoPost(t, c.mediaId);

  const texto = textoDaRespostaPrivada(t.config, v, t.userId);
  const erro: { message?: string } = {};
  if (!(await sendIgPrivateReply(c.id, texto, t.creds, erro))) {
    return fechar("falhou", { detalhe: erro.message ?? "Meta recusou a resposta privada", veiculo_id: v?.id ?? null });
  }
  // A pública é cortesia: se falhar, o cliente já recebeu o que importa.
  if (t.rede === "facebook") await replyFbComment(c.id, "Te chamei no Messenger 😉", t.creds);
  else await replyIgComment(c.id, "Te chamei no direct 😉", t.creds);
  console.log(`💬 [${t.rede}] comentário ${c.id} respondido (tenant ${t.userId}, veículo ${v?.id ?? "—"})`);
  // `detalhe` guarda o texto enviado: vira a 1ª mensagem do histórico quando o
  // cliente responder no direct (semearLeadDoComentario).
  return fechar("respondido", { detalhe: texto, veiculo_id: v?.id ?? null });
}

// ─── Webhook ──────────────────────────────────────────────────────────────────

/** Processa um payload do objeto "instagram". Nunca lança. */
export async function processarWebhookInstagram(payload: any): Promise<void> {
  const pendentes: Promise<void>[] = [];
  for (const entry of payload?.entry ?? []) {
    try {
      // Uma linha por entrega: sem isto não dá pra separar "a Meta não mandou"
      // de "chegou e foi descartado" — o caminho feliz do direct não loga nada.
      const evs: any[] = entry?.messaging ?? [];
      console.log(
        `📥 [Instagram] conta ${entry?.id}: ${evs.length} msg(s), ${(entry?.changes ?? []).length} mudança(s)` +
        evs.map((e) => ` | de=${e?.sender?.id} eco=${e?.message?.is_echo === true} texto=${!!e?.message?.text} anexos=${(e?.message?.attachments ?? []).length} tipo=${e?.message ? "message" : Object.keys(e ?? {}).filter((k) => !["sender", "recipient", "timestamp"].includes(k)).join(",")}`).join(""),
      );
      const t = await tenantDoInstagram(String(entry?.id ?? ""));
      if (!t) {
        console.warn(`⚠️ [Instagram] nenhum tenant para a conta ${entry?.id}`);
        continue;
      }
      for (const ev of entry?.messaging ?? []) {
        if (ev?.read || ev?.delivery) await aplicarStatusSocial(t.userId, waIdSocial(t.rede, String(ev?.sender?.id ?? "")), ev);
        else await tratarMensagem(t, ev, pendentes);
      }
      for (const ch of entry?.changes ?? []) {
        if (ch?.field !== "comments") continue;
        const val = ch.value ?? {};
        await tratarComentario(t, {
          id: String(val.id ?? ""),
          texto: String(val.text ?? ""),
          autorId: val.from?.id ? String(val.from.id) : null,
          autorUsername: val.from?.username ?? null,
          mediaId: String(val.media?.id ?? ""),
          criadoEm: null,
          parentId: val.parent_id ?? null,
        });
      }
    } catch (e) {
      console.error("❌ [Instagram] webhook:", e);
      await logWebhookError({ tenantUserId: null, etapa: "webhook_instagram", erro: e }).catch(() => {});
    }
  }
  await Promise.allSettled(pendentes);
}

/**
 * Processa um payload do objeto "page" (Página do Facebook): Messenger em
 * `entry.messaging` e comentários em `changes[field=feed]`. Nunca lança.
 * O leadgen também chega como "page" — a rota trata esse antes de chamar aqui.
 */
export async function processarWebhookFacebook(payload: any): Promise<void> {
  const pendentes: Promise<void>[] = [];
  for (const entry of payload?.entry ?? []) {
    try {
      const evs: any[] = entry?.messaging ?? [];
      const feed = (entry?.changes ?? []).filter((ch: any) => ch?.field === "feed");
      if (!evs.length && !feed.length) continue;
      console.log(`📥 [Facebook] página ${entry?.id}: ${evs.length} msg(s), ${feed.length} feed`);
      const t = await tenantDaPagina(String(entry?.id ?? ""));
      if (!t) {
        console.warn(`⚠️ [Facebook] nenhum tenant para a página ${entry?.id}`);
        continue;
      }
      for (const ev of evs) {
        if (ev?.read || ev?.delivery) await aplicarStatusSocial(t.userId, waIdSocial(t.rede, String(ev?.sender?.id ?? "")), ev);
        else await tratarMensagem(t, ev, pendentes);
      }
      for (const ch of feed) {
        const val = ch.value ?? {};
        // `feed` traz post, curtida, edição... Só interessa comentário novo.
        if (val.item !== "comment" || val.verb !== "add") continue;
        // Comentário de 1º nível vem com parent_id = id do post; resposta a outro
        // comentário vem com o id do comentário pai.
        const parentId = val.parent_id && val.parent_id !== val.post_id ? String(val.parent_id) : null;
        const criado = Number(val.created_time);
        await tratarComentario(t, {
          id: String(val.comment_id ?? ""),
          texto: String(val.message ?? ""),
          autorId: val.from?.id ? String(val.from.id) : null,
          autorUsername: val.from?.name ?? null,
          mediaId: String(val.post_id ?? ""),
          criadoEm: Number.isFinite(criado) && criado > 0 ? new Date(criado * 1000).toISOString() : null,
          parentId,
        });
      }
    } catch (e) {
      console.error("❌ [Facebook] webhook:", e);
      await logWebhookError({ tenantUserId: null, etapa: "webhook_facebook", erro: e }).catch(() => {});
    }
  }
  await Promise.allSettled(pendentes);
}

// ─── Varredura (cron) ─────────────────────────────────────────────────────────

/** Varre os posts recentes dos tenants com a IA de comentários ligada. */
export async function varrerComentarios(): Promise<{ tenants: number; posts: number; respondidos: number }> {
  const out = { tenants: 0, posts: 0, respondidos: 0 };
  const { data: cfgs } = await supabaseAdmin
    .from("config_garage").select("user_id").eq("ig_comentarios_ia", true);
  const userIds = [...new Set((cfgs ?? []).map((c) => c.user_id).filter(Boolean))];

  for (const userId of userIds) {
    const { data: pags } = await supabaseAdmin
      .from("meta_paginas").select("page_id, page_access_token, instagram_actor_id")
      .eq("user_id", userId).not("instagram_actor_id", "is", null)
      .order("created_at", { ascending: false }).limit(1);
    const p = pags?.[0];
    if (!p?.page_access_token) continue;
    const t = await tenantPorUserId(userId, { pageId: p.page_id, pageToken: p.page_access_token, igId: p.instagram_actor_id }, "instagram");
    if (!t || t.config.ig_comentarios_ia !== true) continue;
    out.tenants++;

    const { data: vs } = await supabaseAdmin
      .from("veiculos").select("marketing_posts")
      .eq("user_id", userId).not("marketing_posts", "is", null);
    const limite = Date.now() - 14 * 86_400_000;
    const midias = (vs ?? [])
      .flatMap((v: any) => (Array.isArray(v.marketing_posts) ? v.marketing_posts : []))
      // Story (arte ou vídeo) NÃO entra: expira em 24h e não tem comentários pra ler.
      // Antes cada varredura (a cada 5 min) tentava os stories dos últimos 14 dias e
      // gerava ~66 erros "Object does not exist" por rodada nos logs (19/11/2026).
      .filter((m: any) => m?.destino === "instagram" && m?.post_id && !m.removido_em
        && m.formato !== "story" && m.formato !== "story_video"
        && new Date(m.em ?? 0).getTime() > limite)
      .map((m: any) => String(m.post_id))
      .slice(0, 40);

    for (const mediaId of midias) {
      out.posts++;
      try {
        for (const c of await listarComentarios(mediaId, t.creds)) {
          if ((await tratarComentario(t, c)) === "respondido") out.respondidos++;
        }
      } catch (e: any) {
        console.warn(`⚠️ [Instagram] varredura do post ${mediaId}: ${String(e?.message ?? e).slice(0, 140)}`);
      }
    }
  }
  return out;
}
