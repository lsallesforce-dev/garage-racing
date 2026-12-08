// app/api/webhook/avisa/route.ts
//
// THIN WEBHOOK — Arquitetura Orientada a Eventos
//
// Responsabilidade única: receber o payload, validar, deduplicar e retornar 200 OK
// imediatamente. Todo o processamento pesado (Gemini, busca, envio) roda via after()
// — isso elimina o "WhatsApp mudo" causado por timeout da Vercel.
//
// Fluxo:
//   Avisa → POST /api/webhook/avisa → 200 OK (< 100ms)
//              └─ after() → processWhatsAppMessage() → sendAvisaMessage() [até 300s]

import { after } from "next/server";
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { processWhatsAppMessage } from "@/lib/process-whatsapp";
import { isDuplicateMessage, debounceClientImages, debounceFirstContact, isAgentEcho, isAgentAudioEcho, rateLimit } from "@/lib/redis";
import { logWebhookError } from "@/lib/error-log";
import { resolveAvisaLid, sendAvisaMessage } from "@/lib/avisa";
import { RE_CODIGO_ANUNCIO } from "@/lib/repasse";
import { CONFIG_GARAGE_SELECT } from "@/lib/config-garage";
import { guardarAudioDaLoja } from "@/lib/audio-loja";
import { baixarAudioWhatsApp } from "@/lib/whatsapp-audio";

// Vercel Pro: 300s | Hobby: 60s
// O after() usa o mesmo budget de tempo — resposta vai em ~50ms, sobra tudo para a IA
export const maxDuration = 300;

// ─── Deduplicação via Redis ─────────────────────────────────────────────────
// Fase 2: Upstash Redis com SET NX EX — atômico e seguro em multi-instância.
// Política fail-open: se o Redis estiver offline, a mensagem é processada normalmente.

// Texto de uma mensagem CITADA (reply). O anúncio de repasse vai como imagem
// com legenda, então o caso principal é imageMessage.caption.
function textoDeQuoted(quoted: any): string {
  if (!quoted) return "";
  return (
    quoted.conversation ||
    quoted.extendedTextMessage?.text ||
    quoted.imageMessage?.caption ||
    quoted.videoMessage?.caption ||
    ""
  );
}

// Extrai "MARCA MODELO ANO" de um texto de anúncio de repasse. Formato gerado
// por gerarTextoRepasse: linha "🚘 FIAT MOBI LIKE 1.0 FIRE FLEX 5P. MANUAL" e
// linha "🗓️ 2025/2025". Devolve null se não for um anúncio nosso — melhor não
// injetar contexto nenhum do que injetar lixo (ver guard do linkContext abaixo).
function descritorDoAnuncio(texto: string): string | null {
  if (!texto) return null;
  const linhas = texto.split("\n");
  const linhaCarro = linhas.find((l) => /^\s*🚘/.test(l));
  if (!linhaCarro) return null;
  const carro = linhaCarro.replace(/^\s*🚘\s*/, "").trim();
  if (!carro) return null;
  const ano = linhas.find((l) => /^\s*🗓/.test(l))?.match(/(\d{4})/)?.[1] ?? "";
  // Código do anúncio (🔖 Cód.: XXXXXX) vai NA FRENTE do descritor: é o único
  // sinal que distingue dois carros com marca/modelo/ano idênticos. O passo 6a
  // do pipeline resolve por ele antes de tentar casar texto.
  const cod = texto.match(RE_CODIGO_ANUNCIO)?.[1];
  const desc = [carro, ano].filter(Boolean).join(" ").slice(0, 120);
  return cod ? `#${cod.toUpperCase()} ${desc}` : desc;
}

// ─── Extração de Campos do Payload ───────────────────────────────────────────
function extractFields(payload: any): {
  phone: string;
  isLid?: boolean;
  lidPhone?: string;
  chatPhone?: string;  // número do CLIENTE (info.Chat) — necessário em mensagens fromMe
  groupJid?: string;   // JID do grupo ("...@g.us") — IA nunca responde em grupo; só o comando !grupo é tratado
  userMessage: string;
  fromMe: boolean;
  audioUrl?: string;
  audioMediaKey?: string;
  imageThumbnail?: string;  // base64 JPEG thumbnail da foto enviada pelo cliente
  imageUrl?: string;         // URL criptografada da foto original (p/ decriptar em lib/whatsapp-image.ts)
  imageMediaKey?: string;    // chave de decriptação da foto original
  messageId?: string | null;
  msgTimestamp?: string | null;  // carimbo do WhatsApp — detecta reentrega após reconexão
  adReferral?: { headline: string | null; body: string | null; source_type: string | null; ad_id: string | null; thumbnail?: string | null; image_url?: string | null } | null;
} {
  console.log("📨 AVISA WEBHOOK PAYLOAD:", JSON.stringify(payload, null, 2));

  let parsedData: any = payload;
  if (payload?.jsonData) {
    try {
      parsedData =
        typeof payload.jsonData === "string"
          ? JSON.parse(payload.jsonData)
          : payload.jsonData;
    } catch {}
  }

  if (!parsedData) return { phone: "", userMessage: "", fromMe: true };

  let phone = "";
  let isLid = false;
  let lidPhone: string | undefined;
  let chatPhone: string | undefined;
  let userMessage = "";
  let fromMe = false;
  let audioUrl: string | undefined;
  let audioMediaKey: string | undefined;
  let imageThumbnail: string | undefined;
  let imageUrl: string | undefined;
  let imageMediaKey: string | undefined;
  let messageId: string | null = null;
  // Horário que o WhatsApp carimbou na mensagem. Serve pra detectar RESSINCRONIZAÇÃO:
  // quando a instância da Avisa reconecta, ela reentrega stanzas antigas e o
  // webhook processava tudo como se fosse agora (20/09: ~20 clientes receberam
  // resposta da IA de madrugada, pra mensagem de um ou dois dias antes).
  let msgTimestamp: string | null = null;
  let adReferral: { headline: string | null; body: string | null; source_type: string | null; ad_id: string | null; thumbnail?: string | null; image_url?: string | null } | null = null;

  // ── Detecção de ligação perdida (todos os formatos) ──────────────────────────
  // Baileys: type="Call" com event.from ou event.Info.Sender
  // Z-API: type="call" com phone/number
  // Evolution: event="CALL" com data.from
  {
    const isBaileysCall = parsedData?.type === "Call" || parsedData?.type === "call";
    const isZApiCall    = (parsedData?.number || parsedData?.phone) && parsedData?.type === "call";
    const isEvolutionCall = parsedData?.event === "CALL" || parsedData?.data?.event === "CALL";

    if (isBaileysCall || isZApiCall || isEvolutionCall) {
      // Extrai o número do chamador dependendo do formato
      let callPhone = "";
      if (parsedData?.event?.from) {
        callPhone = String(parsedData.event.from).replace(/@.*$/, "");
      } else if (parsedData?.event?.Info?.Sender) {
        callPhone = String(parsedData.event.Info.Sender).replace(/@.*$/, "");
      } else if (parsedData?.number || parsedData?.phone) {
        callPhone = String(parsedData.number || parsedData.phone).replace(/@.*$/, "");
      } else if (parsedData?.data?.from) {
        callPhone = String(parsedData.data.from).replace(/@.*$/, "");
      }

      if (callPhone && callPhone !== "status") {
        console.log(`📞 [Ligação] Chamada recebida de ${callPhone} — disparando resposta automática`);
        return { phone: callPhone, isLid: false, userMessage: "__MISSED_CALL__", fromMe: false };
      }
      return { phone: "", userMessage: "", fromMe: true };
    }
  }

  // Formato Baileys/Antigo
  if (parsedData?.event?.Info) {
    const info = parsedData.event.Info;
    const msg = parsedData.event.Message;
    msgTimestamp = info.Timestamp ?? null;
    if (parsedData.type !== "Message") return { phone: "", userMessage: "", fromMe: true };
    // Ignorar mensagens de Status/Story do WhatsApp
    if (info.Chat === "status@broadcast") return { phone: "", userMessage: "", fromMe: true };
    // Mensagem de GRUPO/comunidade: captura ANTES da lógica de contraparte (que
    // pegaria o número do remetente e perderia o JID do grupo). O handler só trata
    // o comando !grupo; todo o resto de grupo é ignorado.
    if ((info.Chat || "").endsWith("@g.us")) {
      // Participante de grupo pode vir como LID em Sender e número real em SenderAlt
      // (ou vice-versa), com sufixo de device (":12"). Limpa e entrega os dois
      // candidatos para o handler comparar com o número do gerente.
      const cleanJid = (j: string) => (j || "").replace(/@.*$/, "").split(":")[0];
      return {
        phone: cleanJid(info.SenderAlt || info.Sender),
        chatPhone: cleanJid(info.Sender),
        isLid: false,
        groupJid: info.Chat,
        userMessage: (msg?.conversation || msg?.extendedTextMessage?.text || "").trim(),
        fromMe: info.IsFromMe ?? false,
      };
    }
    fromMe = info.IsFromMe ?? false;
    // Número REAL do CLIENTE (contraparte). O Chat pode ser um LID que NÃO casa com o
    // wa_id do lead (migrado p/ número real). O número real do cliente vem em:
    //   • RecipientAlt → em mensagens fromMe (agente/gerente → cliente)
    //   • SenderAlt    → em mensagens recebidas (cliente → agente)
    // Preferimos o @s.whatsapp.net quando disponível; senão caímos no Chat.
    const realCounterpart = [info.RecipientAlt, info.SenderAlt].find((j: string) => (j || "").endsWith("@s.whatsapp.net"));
    chatPhone = ((realCounterpart || info.Chat || "").replace(/@.*$/, "")) || undefined;

    // Sender e SenderAlt podem ter o número real ou LID em qualquer ordem
    // Prioriza quem tiver @s.whatsapp.net (número real)
    const candidates = [info.Sender || "", info.SenderAlt || ""];
    const realJid = candidates.find(j => j.endsWith("@s.whatsapp.net"));
    const lidJid  = candidates.find(j => j.endsWith("@lid"));
    if (realJid) {
      phone = realJid.replace(/@.*$/, "");
      isLid = false;
      // Se também há um LID no mesmo payload, guardamos para migrar o lead
      if (lidJid) lidPhone = lidJid.replace(/@.*$/, "");
    } else if (lidJid) {
      phone = lidJid.replace(/@.*$/, "");
      isLid = true;
    } else {
      phone = (info.Sender || "").replace(/@.*$/, "");
      isLid = false;
    }
    userMessage = msg?.conversation || msg?.extendedTextMessage?.text || "";
    audioUrl = msg?.audioMessage?.URL ?? msg?.audioMessage?.url;
    audioMediaKey = msg?.audioMessage?.mediaKey ?? msg?.audioMessage?.MediaKey;
    messageId = info.ID;
    if (!userMessage && !audioUrl && msg?.imageMessage) {
      // A LEGENDA da imagem era jogada fora. Cliente que manda o print do
      // anuncio escrevendo "esse ainda ta disponivel?" tinha a pergunta
      // apagada e virava so "[Cliente enviou foto(s)...]" (APROVE 23/09).
      const legendaImg = (msg.imageMessage.caption ?? msg.imageMessage.Caption ?? "").trim();
      userMessage = legendaImg || "[Cliente enviou foto(s) do veículo]";
      // Thumbnail base64 pro fallback (se a decriptação da foto original falhar)
      const thumb = msg.imageMessage.JPEGThumbnail ?? msg.imageMessage.jpegThumbnail;
      if (thumb) imageThumbnail = thumb;
      // Foto original (criptografada) — mesmo par URL+mediaKey do áudio, decriptado
      // em lib/process-whatsapp.ts via lib/whatsapp-image.ts
      imageUrl = msg.imageMessage.URL ?? msg.imageMessage.url;
      imageMediaKey = msg.imageMessage.mediaKey ?? msg.imageMessage.MediaKey;
    }

    // Cliente RESPONDENDO (citando) o anúncio do grupo no privado. O texto citado
    // vem em contextInfo.quotedMessage e era simplesmente descartado — só
    // externalAdReply era lido. Resultado: "Tá bom esse carro?" chegava sem carro
    // nenhum e o agente caía no handoff ("já conectei você à nossa equipe").
    // Virou crítico com o CTA wa.me desligado: o prefill do link era o que
    // identificava o carro; agora a citação é o único sinal.
    const quotedTexto = textoDeQuoted(msg?.extendedTextMessage?.contextInfo?.quotedMessage);
    const descQuote = descritorDoAnuncio(quotedTexto);
    if (quotedTexto) {
      console.log(`🔁 [Quote] citação de ${quotedTexto.length} chars → descritor: ${descQuote ?? "(não é anúncio nosso)"}`);
    }
    if (descQuote && !userMessage.includes(descQuote)) {
      userMessage = `[Contexto do link: "${descQuote}"]\n${userMessage}`;
    }

    // Link preview context (Instagram, Facebook, etc.)
    // Click-to-WhatsApp ads: título está em contextInfo.externalAdReply.title/.body
    // Posts orgânicos: título está em extendedTextMessage.title/.description
    const adReply = msg?.extendedTextMessage?.contextInfo?.externalAdReply;
    const extTitle = adReply?.title ?? msg?.extendedTextMessage?.title;
    const extDesc  = adReply?.body  ?? msg?.extendedTextMessage?.description;
    const linkContext = [extTitle, extDesc].filter(Boolean).join(" — ");
    // Só injeta o preview se NÃO houver citação. Encaminhar o anúncio trazia
    // "[Contexto do link: "Marcos — Conta comercial"]" (nome do perfil de quem
    // mandou), e o passo 6b do pipeline corta no " — " e busca o carro por
    // "Marcos" — contexto errado atrapalha mais do que contexto nenhum.
    if (linkContext && !descQuote && !userMessage.includes(linkContext)) {
      userMessage = `[Contexto do link: "${linkContext}"]\n${userMessage}`;
      console.log(`🔗 [Link preview Baileys] Contexto extraído: ${linkContext}`);
    }
    // Extrai adReferral para que process-whatsapp possa resolver veiculo_id via meta_campanhas
    if (adReply?.sourceType === "ad" && (adReply.sourceID || adReply.title)) {
      adReferral = {
        headline:    adReply.title    ?? null,
        body:        adReply.body     ?? null,
        source_type: adReply.sourceType ?? null,
        ad_id:       adReply.sourceID ?? null,
        thumbnail:   adReply.thumbnail ?? null,
        // Imagem do anúncio em ALTA RESOLUÇÃO (originalImageURL) — muito mais legível
        // que o thumbnail base64 (~306px) para o Gemini Vision ler o texto sobreposto.
        // thumbnailURL como meio-termo; ambos são URLs públicas do Facebook/CDN.
        image_url:   adReply.originalImageURL ?? adReply.thumbnailURL ?? null,
      };
      console.log(`📢 [Ad referral Baileys] ad_id=${adReferral.ad_id} headline="${adReferral.headline?.slice(0, 60)}" thumbnail=${adReferral.thumbnail ? "sim" : "não"} image_url=${adReferral.image_url ? "sim" : "não"}`);
    }
  }
  // Formato Avisa/Z-API simplificado
  else if (parsedData?.number || parsedData?.phone) {
    // Status/Story: o guard existia só no formato Baileys. No celular pessoal do
    // dono chega status o dia todo — cada um viraria um "lead" chamado status.
    if (String(parsedData.number || parsedData.phone).startsWith("status@")) {
      return { phone: "", userMessage: "", fromMe: true };
    }
    phone = (parsedData.number || parsedData.phone || "").replace(/@.*$/, "");
    userMessage =
      parsedData.message || parsedData.text?.message || parsedData.body || "";
    fromMe = parsedData.isGroup || parsedData.fromMe || false;
    // Extrai messageId nos campos comuns do Z-API / Avisa
    messageId = parsedData.messageId || parsedData.id || parsedData.text?.messageId || null;
    if (!userMessage && parsedData.type === "image") {
      userMessage = "[Cliente enviou foto(s) do veículo]";
    } else if (!userMessage && !parsedData.text && parsedData.type !== "text") {
      return { phone: "", userMessage: "", fromMe: true };
    }

    // Link preview context (Z-API format)
    const linkTitle = parsedData.linkPreview?.title || parsedData.text?.title;
    const linkDesc  = parsedData.linkPreview?.description || parsedData.text?.description;
    const linkContext = [linkTitle, linkDesc].filter(Boolean).join(" — ");
    if (linkContext && !userMessage.includes(linkContext)) {
      userMessage = `[Contexto do link: "${linkContext}"]\n${userMessage}`;
      console.log(`🔗 [Link preview Z-API] Contexto extraído: ${linkContext}`);
    }
  }
  // Formato Evolution API
  else if (parsedData?.data?.key?.remoteJid) {
    const key = parsedData.data.key;
    const msg = parsedData.data.message;
    // Status/Story — mesmo motivo do guard no formato Baileys/Z-API acima
    if ((key.remoteJid || "").startsWith("status@")) {
      return { phone: "", userMessage: "", fromMe: true };
    }
    if ((key.remoteJid || "").endsWith("@g.us")) {
      return {
        phone: (key.participant || "").replace(/@.*$/, ""),
        isLid: false,
        groupJid: key.remoteJid,
        userMessage: (msg?.conversation || msg?.extendedTextMessage?.text || "").trim(),
        fromMe: key.fromMe || false,
      };
    }
    fromMe = key.fromMe || false;
    phone = (key.remoteJid || "").replace(/@.*$/, "");
    userMessage = msg?.conversation || msg?.extendedTextMessage?.text || "";
    messageId = key.id;
    if (!userMessage && msg?.imageMessage) {
      const legendaImgEvo = (msg.imageMessage.caption ?? msg.imageMessage.Caption ?? "").trim();
      userMessage = legendaImgEvo || "[Cliente enviou foto(s) do veículo]";
      const thumb = msg.imageMessage.JPEGThumbnail ?? msg.imageMessage.jpegThumbnail;
      if (thumb) imageThumbnail = thumb;
      imageUrl = msg.imageMessage.URL ?? msg.imageMessage.url;
      imageMediaKey = msg.imageMessage.mediaKey ?? msg.imageMessage.MediaKey;
    }

    // Citação do anúncio — mesma lógica do formato Baileys acima
    const quotedTextoEvo = textoDeQuoted(msg?.extendedTextMessage?.contextInfo?.quotedMessage);
    const descQuoteEvo = descritorDoAnuncio(quotedTextoEvo);
    if (descQuoteEvo && !userMessage.includes(descQuoteEvo)) {
      userMessage = `[Contexto do link: "${descQuoteEvo}"]\n${userMessage}`;
      console.log(`🔁 [Quote Evolution] descritor: ${descQuoteEvo}`);
    }

    // Link preview context (Evolution API format)
    const extTitle = msg?.extendedTextMessage?.title;
    const extDesc  = msg?.extendedTextMessage?.description;
    const linkContext = [extTitle, extDesc].filter(Boolean).join(" — ");
    if (linkContext && !descQuoteEvo && !userMessage.includes(linkContext)) {
      userMessage = `[Contexto do link: "${linkContext}"]\n${userMessage}`;
      console.log(`🔗 [Link preview Evolution] Contexto extraído: ${linkContext}`);
    }
  }
  // Formato desconhecido — modo debug
  else {
    return {
      phone: "debug",
      userMessage: JSON.stringify(payload).slice(0, 1000),
      fromMe: false,
    };
  }

  // Remove sufixo de device do WhatsApp multi-aparelho (":9", ":35", etc) de TODOS
  // os números extraídos. Sem isso, "5517988351514:9" vira wa_id de um lead FANTASMA
  // duplicado — o cliente fica dividido em duas conversas e a IA trata como desconhecido.
  const stripDevice = (p?: string) => (p ? p.split(":")[0] : p);
  return {
    phone: stripDevice(phone) || "",
    isLid,
    lidPhone: stripDevice(lidPhone),
    chatPhone: stripDevice(chatPhone),
    userMessage: userMessage?.trim() || "",
    fromMe, audioUrl, audioMediaKey, imageThumbnail, imageUrl, imageMediaKey, messageId, adReferral, msgTimestamp,
  };
}

// ─── Webhook Principal ────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    // ── Parse do Payload ──────────────────────────────────────────────────────
    const contentType = req.headers.get("content-type") || "";
    let payload: any = {};

    if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const formData = await req.formData();
      payload = Object.fromEntries(formData.entries());
    } else {
      const textBody = await req.text();
      try {
        payload = textBody ? JSON.parse(textBody) : {};
      } catch {
        if (textBody.includes("jsonData=")) {
          const params = new URLSearchParams(textBody);
          payload = Object.fromEntries(params.entries());
        } else {
          console.warn("Payload não é JSON rastreável:", textBody);
          payload = { rawText: textBody };
        }
      }
    }

    console.log("---------------------------------");

    // ── Identificação do Tenant ───────────────────────────────────────────────
    const bearerToken =
      req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || null;
    const token =
      req.nextUrl.searchParams.get("token") ||
      payload.token ||
      bearerToken ||
      null;

    const FIELDS = CONFIG_GARAGE_SELECT;
    let tenantUserId: string | null = null;
    let garageConfig: any = null;

    if (token) {

      // Tenta pelo webhook_token primeiro, depois pelo avisa_token (URL configurada com token da Avisa API)
      let { data, error: lookupError } = await supabaseAdmin
        .from("config_garage")
        .select(FIELDS)
        .eq("webhook_token", token)
        .maybeSingle();

      if (!data && !lookupError) {
        // Usa limit(1) em vez de maybeSingle() para não quebrar se houver tokens duplicados
        const { data: rows, error: avisaLookupError } = await supabaseAdmin
          .from("config_garage")
          .select(FIELDS)
          .eq("avisa_token", token)
          .not("nome_empresa", "is", null)
          .limit(1);
        data = rows?.[0] ?? null;
        lookupError = avisaLookupError;
      }

      // Erro de BANCO (ex: coluna do FIELDS que a migration ainda não criou) não é
      // "token não encontrado". Engolir isso deixou o agente do Carmatti mudo por
      // 21h em 29/07: o select falhava, caía no fallback mono-tenant e o webhook
      // respondia 200 sem gravar nada. Falha ruidosa e 503 — a Avisa reentrega.
      if (lookupError) {
        await logWebhookError({
          tenantUserId: null,
          etapa: "config_lookup",
          erro: lookupError,
        });
        return NextResponse.json(
          { status: "config_lookup_failed", detail: lookupError.message },
          { status: 503 }
        );
      }

      if (data) {
        tenantUserId = data.user_id;
        garageConfig = data;
      } else {
        console.warn(`⚠️ Token '${token}' não encontrado, tentando fallback mono-tenant...`);
      }
    }

    if (!tenantUserId) {
      // Fallback mono-tenant via env var (instalações legadas com WEBHOOK_USER_ID)
      tenantUserId = process.env.WEBHOOK_USER_ID || null;
      if (tenantUserId) {
        // Usa limit(1) em vez de maybeSingle() para não quebrar se houver múltiplas linhas por user_id
        const { data: rows } = await supabaseAdmin
          .from("config_garage")
          .select(FIELDS)
          .eq("user_id", tenantUserId)
          .order("created_at", { ascending: false })
          .limit(1);
        garageConfig = rows?.[0] ?? null;
      }
    }

    if (!tenantUserId) {
      // Token inválido e sem WEBHOOK_USER_ID — rejeitar explicitamente
      // (nunca usar primeira linha do banco como fallback — risco de cross-tenant)
      console.warn(`⛔ Webhook recebido sem token válido — rejeitado.`);
      return NextResponse.json({ status: "invalid_token" }, { status: 400 });
    }

    // ── Teto por tenant ───────────────────────────────────────────────────────
    // O webhook_token é a única credencial aqui, e ele circula como URL (painel,
    // suporte, links antigos da vitrine). Quem tiver o token não consegue mais do
    // que 300 eventos/min — o suficiente pro pico real de um tenant, longe do que
    // um flood forjado precisaria pra queimar cota do Gemini. Fail-open se o Redis
    // cair (o rateLimit já trata) — melhor processar do que ficar mudo.
    const rl = await rateLimit(`webhook:avisa:${tenantUserId}`, 300, 60);
    if (!rl.allowed) {
      console.warn(`⛔ Rate limit do webhook estourado para tenant ${tenantUserId}`);
      return NextResponse.json({ status: "rate_limited" }, { status: 429 });
    }

    // ── Gate de Assinatura ────────────────────────────────────────────────────
    // Fail-open: se as colunas ainda não existem (null), deixa passar.
    // Só bloqueia se trial_ends_at existir E já tiver vencido, sem plano ativo válido.
    if (garageConfig) {
      const agora = new Date();
      const trialConfigurado = garageConfig.trial_ends_at != null;
      const trialValido = trialConfigurado && new Date(garageConfig.trial_ends_at) > agora;
      const planoValido = garageConfig.plano_ativo === true && garageConfig.plano_vence_em && new Date(garageConfig.plano_vence_em) > agora;
      if (trialConfigurado && !trialValido && !planoValido) {
        console.warn(`⏸️ Tenant ${tenantUserId} com acesso expirado — mensagem ignorada.`);
        return NextResponse.json({ status: "subscription_expired" });
      }

      if (garageConfig.agente_pausado === true) {
        console.log(`🔇 Tenant ${tenantUserId} com agente pausado — mensagem ignorada.`);
        return NextResponse.json({ status: "agent_paused" });
      }
    }

    // ── Validação Básica ──────────────────────────────────────────────────────
    let { phone, isLid, lidPhone, chatPhone, groupJid, userMessage: rawMessage, fromMe, audioUrl, audioMediaKey, imageThumbnail, imageUrl, imageMediaKey, messageId, adReferral, msgTimestamp } =
      extractFields(payload);

    // ── Grupos/Comunidades: a IA NUNCA responde em grupo ──────────────────────
    // Única exceção: o comando "!grupo" enviado pelo gerente (fromMe, ou do número
    // configurado em config_garage.whatsapp) vincula o grupo como destino dos
    // anúncios de repasse (config_garage.repasse_grupo_jid).
    if (groupJid) {
      const cmd = (rawMessage || "").trim().toLowerCase();
      // Log de diagnóstico — sem ele, mensagens de grupo somem sem rastro
      console.log(`👥 [Grupo] ${groupJid} ← ${phone}${fromMe ? " (fromMe)" : ""}: "${(rawMessage || "").slice(0, 60)}"`);
      if (cmd.startsWith("!grupo")) {
        const gerente = (garageConfig?.whatsapp || "").replace(/\D/g, "");
        // phone e chatPhone trazem os dois candidatos (Sender/SenderAlt) — em grupo
        // o remetente pode vir como LID num campo e número real no outro.
        const candidatos = [phone, chatPhone]
          .map((s) => (s || "").replace(/\D/g, ""))
          .filter((s) => s.length >= 8);
        const ehGerente = fromMe || (!!gerente && candidatos.some((s) => s.endsWith(gerente) || gerente.endsWith(s)));
        console.log(`👥 [Grupo] comando !grupo detectado | fromMe=${fromMe} candidatos=${candidatos.join(",")} gerente=${gerente} → ehGerente=${ehGerente}`);
        if (ehGerente && garageConfig?.avisa_base_url && garageConfig?.avisa_token) {
          // Desde a migration 021 os destinos são MÚLTIPLOS (repasse_grupos jsonb):
          // o !grupo ADICIONA à lista (não sobrescreve) e mantém o legado espelhando
          // o primeiro item — mesmo contrato da rota /api/repasse/grupos.
          const { gruposDoConfig } = await import("@/lib/repasse");
          const { data: cfgGruposRows } = await supabaseAdmin
            .from("config_garage")
            .select("repasse_grupos, repasse_grupo_jid, repasse_grupo_nome")
            .eq("user_id", tenantUserId)
            .order("created_at", { ascending: false })
            .limit(1);
          const gruposAtuais = gruposDoConfig(cfgGruposRows?.[0] ?? null);
          const gruposNovos = gruposAtuais.some((g) => g.jid === groupJid)
            ? gruposAtuais
            : [...gruposAtuais, { jid: groupJid, nome: null }];
          await supabaseAdmin
            .from("config_garage")
            .update({
              repasse_grupos: gruposNovos,
              repasse_grupo_jid: gruposNovos[0]?.jid ?? null,
              repasse_grupo_nome: gruposNovos[0]?.nome ?? null,
            })
            .eq("user_id", tenantUserId);
          await sendAvisaMessage(
            groupJid,
            "✅ Grupo vinculado! Os anúncios de repasse serão enviados aqui.",
            { baseUrl: garageConfig.avisa_base_url, token: garageConfig.avisa_token },
            { typing: false }
          );
          console.log(`👥 [Repasse] Grupo ${groupJid} vinculado ao tenant ${tenantUserId}`);
          return NextResponse.json({ status: "group_linked" });
        }
      }
      return NextResponse.json({ status: "ignored_group" });
    }

    // Migração de lead LID → número real (roda antes do fromMe para capturar receipts)
    // Quando Baileys entrega SenderAlt com número real junto ao LID, migramos o wa_id
    // do lead para que mensagens futuras pelo número real encontrem o mesmo lead.
    if (lidPhone && !isLid && tenantUserId) {
      supabaseAdmin
        .from("leads")
        .update({ wa_id: phone })
        .eq("wa_id", lidPhone)
        .eq("user_id", tenantUserId)
        .then(({ error }) => {
          if (error) {
            console.warn(`⚠️ [LID migrate] Erro ao migrar lead ${lidPhone} → ${phone}:`, error.message);
          } else {
            console.log(`✅ [LID migrate] Lead migrado: ${lidPhone} → ${phone}`);
          }
        });
    }

    // ── Takeover do gerente pelo mesmo WhatsApp ───────────────────────────────
    // Gerente e IA compartilham o número. Toda mensagem da IA volta como fromMe (eco).
    // Se chega um fromMe — de TEXTO ou de ÁUDIO — que NÃO bate com um eco recente da
    // IA, foi o gerente que respondeu direto pelo celular → salva no chat + trava o
    // agente. (Antes da voz do agente, áudio fromMe era SEMPRE gerente; hoje a IA
    // também manda áudio, então áudio precisa da mesma checagem de eco que o texto.)
    if (fromMe) {
      const txtFromMe = (rawMessage || "").trim();
      const ehAudio = !!audioUrl;

      // Conversa do dono com ELE MESMO ("Mensagens para mim"): com o agente
      // pareado no celular pessoal, anotação pessoal dele viraria um lead com o
      // próprio número. Descarta antes de qualquer coisa — menos os comandos,
      // que justamente podem ser digitados nesse chat (tratados logo abaixo).
      const numAgente = String(garageConfig?.whatsapp_agente ?? "").replace(/\D/g, "");
      const numChat = (chatPhone || "").replace(/\D/g, "");
      const ehChatConsigo = !!numAgente && !!numChat && numAgente.endsWith(numChat.slice(-11));

      // ── Comandos do dono pelo próprio celular (modo lead-only) ───────────────
      // Com o agente rodando no celular PESSOAL dele, tudo que ele digita chega
      // como fromMe — então os comandos têm que ser tratados AQUI e ANTES do
      // takeover, senão o próprio "!ia" travaria o lead em atendimento humano.
      //   !ia  → libera a IA nessa conversa
      //   !off → marca como contato pessoal (a IA nunca mais tenta)
      // Duas formas: "!ia" na conversa do contato (rápido, mas o contato vê o
      // comando) ou "!ia 5517999998888" de qualquer chat — inclusive o
      // "Mensagens para mim" — pra não sujar a conversa do cliente.
      const cmdMatch = txtFromMe.toLowerCase().match(/^!(ia|off|nao|não)(?:\s+(\+?[\d\s()-]{8,}))?$/);
      if (tenantUserId && cmdMatch) {
        const liberar = cmdMatch[1] === "ia";
        const alvoExplicito = (cmdMatch[2] || "").replace(/\D/g, "");
        const alvo = alvoExplicito
          ? alvoExplicito.replace(/^(?!55)/, "55")
          : (chatPhone || "").replace(/\D/g, "");
        if (alvo && alvo.length >= 12) {
          await supabaseAdmin
            .from("leads")
            .upsert(
              {
                user_id: tenantUserId,
                wa_id: alvo,
                ia_liberada: liberar,
                ...(liberar ? { em_atendimento_humano: false, instrucao_pendente: null } : {}),
                updated_at: new Date().toISOString(),
              },
              { onConflict: "user_id, wa_id" },
            );
          console.log(`🎚️ [Lead gate] "${txtFromMe}" → ${alvo} ia_liberada=${liberar}`);
          // Confirmação só quando o alvo foi explícito — aí o chat atual é dele
          // (ou de outra conversa dele), nunca a do cliente. Sem isso o cliente
          // receberia um "✅ Agente ativado" do nada.
          if (alvoExplicito && garageConfig?.avisa_base_url && garageConfig?.avisa_token && chatPhone) {
            await sendAvisaMessage(
              chatPhone.replace(/\D/g, ""),
              liberar ? `✅ Agente ativado para +${alvo}` : `🔕 +${alvo} marcado como contato pessoal`,
              { baseUrl: garageConfig.avisa_base_url, token: garageConfig.avisa_token },
              { typing: false },
            ).catch(() => {});
          }
        } else {
          console.warn(`⚠️ [Lead gate] comando "${txtFromMe}" sem alvo válido — ignorado`);
        }
        return NextResponse.json({ status: "cmd_ia" });
      }
      // Texto "de verdade" do gerente — ignora o placeholder de foto, que pode ser
      // eco de uma foto que a PRÓPRIA IA enviou (foto/vídeo fromMe não viram takeover).
      const ehTextoGerente = !!txtFromMe && txtFromMe !== "[Cliente enviou foto(s) do veículo]";
      // Aviso que o próprio agente mandou pro número da loja: o chat pode chegar
      // como LID, então confere também pelo eco gravado no envio.
      const cliente = (chatPhone || "").replace(/\D/g, "");
      if (ehChatConsigo || (!!numAgente && !!txtFromMe && await isAgentEcho(numAgente, txtFromMe))) {
        console.log(`📝 [Auto-chat] Anotação do dono no próprio número — ignorada.`);
        return NextResponse.json({ status: "ignored_self_chat" });
      }

      if ((ehTextoGerente || ehAudio) && cliente && tenantUserId) {
        // Áudio: eco marcado só por telefone (voz não tem texto pra hashear). Texto: hash do conteúdo.
        const ehEco = ehAudio ? await isAgentAudioEcho(cliente) : await isAgentEcho(cliente, txtFromMe);
        if (!ehEco) {
          // Áudio: liga o arquivo na mensagem depois do 200, pro Chat tocar.
          const guardarAudio = (leadId: string, mensagemId?: string) => {
            if (!audioUrl || !mensagemId) return;
            after(() => guardarAudioDaLoja({
              tenantUserId, leadId, mensagemId,
              baixar: () => baixarAudioWhatsApp(audioUrl, audioMediaKey),
            }));
          };
          // É o gerente respondendo pelo celular (texto ou áudio) — busca o lead p/ salvar + travar
          const { data: lead } = await supabaseAdmin
            .from("leads")
            .select("id, em_atendimento_humano")
            .eq("user_id", tenantUserId)
            .eq("wa_id", cliente)
            .maybeSingle();
          if (lead) {
            // Salva a mensagem para aparecer no chat da plataforma
            const { data: msg } = await supabaseAdmin.from("mensagens").insert({
              lead_id: lead.id,
              content: ehAudio ? "🎤 Áudio enviado pelo gerente" : txtFromMe,
              remetente: "agente",
              enviado_por_humano: true,
            }).select("id").single();
            guardarAudio(lead.id, msg?.id);
            // Pausa a IA se ainda não estava em atendimento humano
            if (!lead.em_atendimento_humano) {
              await supabaseAdmin
                .from("leads")
                .update({ em_atendimento_humano: true, instrucao_pendente: "Gerente assumiu a conversa respondendo pelo WhatsApp." })
                .eq("id", lead.id);
              console.log(`🙋 [Takeover WhatsApp] Gerente ${ehAudio ? "enviou áudio para" : "respondeu"} ${cliente} pelo número do agente → IA travada nesse lead`);
            }
          } else {
            // Gerente INICIOU a conversa pelo celular: ainda NÃO existe lead. Se não criar
            // agora já travado, a 1ª resposta do cliente cria um lead com
            // em_atendimento_humano=false e a IA entra no meio. Cria o lead travado.
            // upsert (onConflict) cobre corrida com webhooks concorrentes sem estourar unique.
            const { data: novoLead } = await supabaseAdmin
              .from("leads")
              .upsert(
                {
                  user_id: tenantUserId,
                  wa_id: cliente,
                  em_atendimento_humano: true,
                  instrucao_pendente: "Gerente iniciou a conversa pelo WhatsApp.",
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "user_id, wa_id" },
              )
              .select("id")
              .single();
            if (novoLead?.id) {
              const { data: msg } = await supabaseAdmin.from("mensagens").insert({
                lead_id: novoLead.id,
                content: ehAudio ? "🎤 Áudio enviado pelo gerente" : txtFromMe,
                remetente: "agente",
                enviado_por_humano: true,
              }).select("id").single();
              guardarAudio(novoLead.id, msg?.id);
              console.log(`🙋 [Takeover WhatsApp] Gerente INICIOU conversa com ${cliente} → lead criado já travado (IA não entra)`);
            }
          }
        }
      }
      return NextResponse.json({ status: "ignored_from_me" });
    }

    // Tenta resolver LID para número real (mensagens vindas de anúncios CTWA)
    if (isLid && garageConfig?.avisa_base_url && garageConfig?.avisa_token) {
      const lidOriginal = phone;
      const realPhone = await resolveAvisaLid(phone, {
        baseUrl: garageConfig.avisa_base_url,
        token: garageConfig.avisa_token,
      });
      if (realPhone) {
        // Migra o lead que ficou salvo com o LID como wa_id para o número real,
        // pra não dividir o cliente em duas conversas quando ele voltar. Await
        // (não fire-and-forget) porque o processamento em after() vai dar upsert
        // pelo número real logo em seguida. Best-effort: se já existe lead com o
        // número real, o update falha por unique (user_id, wa_id) e seguimos — o
        // upsert seguinte usa o lead correto e o lead-LID fica órfão (inofensivo).
        await supabaseAdmin
          .from("leads")
          .update({ wa_id: realPhone })
          .eq("wa_id", lidOriginal)
          .eq("user_id", tenantUserId)
          .then(({ error }) => {
            if (error) console.warn(`⚠️ [LID migrate] ${lidOriginal} → ${realPhone}: ${error.message}`);
            else console.log(`✅ [LID migrate] ${lidOriginal} → ${realPhone}`);
          });
        phone = realPhone;
        isLid = false;
      }
    }

    // LID não resolvido: tentar enviar para "{lid}@lid" é SILENCIOSAMENTE FALHO —
    // o Baileys aceita a chamada mas perde o mapeamento LID→telefone após restart de
    // sessão, então a mensagem some no vácuo sem erro visível. Solução: salvar o lead
    // e a mensagem no DB (para aparecer no chat) mas NÃO gerar resposta da IA nem
    // enviar. Quando o cliente mandar outra mensagem com o número real no SenderAlt,
    // a migração LID→número religa o lead e a IA responde normalmente.
    if (isLid) {
      console.warn(`📍 [LID] ${phone} sem número real — lead salvo no DB, skipSend ativo`);
    }

    // ── Deduplicação Redis (SET NX EX — atômico, cross-instância) ──────────────
    // Fallback: se messageId não veio no payload (comum no formato Z-API/Avisa),
    // gera pseudo-ID por phone + janela de 10s — bloqueia bursts do mesmo webhook.
    if (!messageId && phone) {
      const win10s = Math.floor(Date.now() / 10_000);
      messageId = `pseudo:${phone}:${win10s}`;
    }
    if (messageId) {
      if (await isDuplicateMessage(tenantUserId!, messageId)) {
        console.log(`🔁 [Dedup] messageId ${messageId} já processado — ignorando.`);
        return NextResponse.json({ status: "duplicate" });
      }
    }

    // Debounce de primeiro contato (CTWA/LID): em Click-to-WhatsApp, a Avisa pode entregar
    // o mesmo lead duas vezes com messageIds diferentes (LID + número real).
    // Janela de 60s garante que só o primeiro dispara processamento.
    if (adReferral?.ad_id || adReferral?.headline) {
      const isFirst = await debounceFirstContact(tenantUserId!, phone);
      if (!isFirst) {
        console.log(`📢 [CTWA Debounce] Re-entrega de primeiro contato de ${phone} — ignorando`);
        return NextResponse.json({ status: "first_contact_debounced" });
      }
    }

    // Debounce de imagens: quando o cliente envia múltiplas fotos de uma vez
    // (ex: 3 fotos do carro para avaliação), Avisa dispara 3 webhooks separados.
    // Só a PRIMEIRA é processada; as demais são ignoradas dentro da janela de 10s.
    const isClientImage = rawMessage === "[Cliente enviou foto(s) do veículo]";
    if (isClientImage) {
      const isFirst = await debounceClientImages(tenantUserId!, phone);
      if (!isFirst) {
        console.log(`📸 [Debounce] Foto adicional de ${phone} — já processando a primeira`);
        return NextResponse.json({ status: "image_debounced" });
      }
    }

    if (!rawMessage && !audioUrl) {
      return NextResponse.json({ status: "empty_content" });
    }

    // ── Enfileira Processamento em Background ─────────────────────────────────
    // after() retorna imediatamente — o 200 OK vai para a Avisa em < 100ms
    // O processamento pesado (Gemini + busca + envio) roda após a resposta HTTP
    // Mensagem reentregue pela Avisa depois de reconectar: grava no painel, mas
    // NÃO responde. Sem isso a IA responde dias depois, fora de contexto — e para
    // quem já foi atendido, responde duas vezes (APROVE, 20/09 12:19).
    const idadeMs = msgTimestamp ? Date.now() - Date.parse(msgTimestamp) : 0;
    const atrasada = Number.isFinite(idadeMs) && idadeMs > 15 * 60 * 1000;
    if (atrasada) {
      console.warn(`⏰ [Reentrega] Mensagem de ${phone} carimbada em ${msgTimestamp} (${Math.round(idadeMs / 60000)} min atrás) — salva sem resposta da IA.`);
    }

    after(async () => {
      const job = {
        phone,
        rawMessage,
        audioUrl,
        audioMediaKey,
        imageThumbnail,
        imageUrl,
        imageMediaKey,
        messageId,
        tenantUserId: tenantUserId!,
        garageConfig,
        ...(isLid || atrasada ? { skipSend: true } : {}),
        ...(adReferral ? { adReferral } : {}),
      };

      try {
        await processWhatsAppMessage(job);
      } catch (firstError) {
        // Retry único após 3s — cobre falhas transitórias de Gemini/Avisa
        console.warn("⚠️ Processamento falhou, tentando novamente em 3s...");
        await new Promise(r => setTimeout(r, 3000));
        try {
          await processWhatsAppMessage(job);
        } catch (finalError) {
          await logWebhookError({
            tenantUserId: tenantUserId,
            phone,
            messageId,
            etapa: "processamento",
            erro: finalError,
          });
        }
      }
    });

    // ── Resposta Imediata (< 100ms) ───────────────────────────────────────────
    return NextResponse.json({ status: "queued" });
  } catch (error: unknown) {
    console.error("Webhook Error:", error);
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
