// lib/process-whatsapp.ts
// Processamento assíncrono de mensagens WhatsApp
// Executado via after() no webhook — não bloqueia o 200 OK para a Meta


import { precosOferta, seloOferta } from "@/lib/oferta";
import { travaCredito } from "@/lib/trava-credito";
import { aplicarTravas } from "@/lib/travas-resposta";
import { situacaoLoja, faixaDoDia, lerHorario } from "@/lib/horario-loja";
import { diaConfirmado } from "@/lib/visita-confirmada";
import { propostaDoCliente } from "@/lib/proposta-cliente";
import { randomUUID } from "crypto";
import { geminiFlashSales, geminiFlashFallback, parseGeminiJson, parseGeminiJsonOuTexto, GEMINI_MODEL, GEMINI_FALLBACK_MODEL, thinkingDoAgente } from "@/lib/gemini";
import { SchemaType, type ResponseSchema } from "@google/generative-ai";
import { mandouPorEngano, RESPOSTA_ENGANO } from "@/lib/mensagem-engano";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { sendMetaMessage, sendMetaImage, sendMetaVideo, sendMetaAudio, sendMetaCtaButton, markMetaRead, baixarMidiaMeta, sendMetaAlertaTemplate, sendMetaTemplate } from "@/lib/meta";
import {
  falaDeFinanciamento, recusaFinanciamento, extrairDadosFinanciamento,
  TEXTO_COLETA_COMPLETA, TEXTO_COLETA_ESCALADA, PEDIDO_NOME_FINAL, lerColeta, salvarColeta, encerrarColeta, faltando,
} from "@/lib/financiamento-coleta";
import { entenderFinanciamento, decidirTurno, outroAssuntoDaMensagem } from "@/lib/financiamento-entender";
import { simulacaoDisponivel } from "@/lib/financiamento-simulacao";
import { perguntarAoGerente, responderAcao } from "@/lib/gerente-acoes";
import { atenderGerente, type Equipe } from "@/lib/gerente-assistente";
import { clienteEncerrouConversa } from "@/lib/conversa-encerrada";
import { cidadeNaResposta } from "@/lib/municipios-br";
import { sendAvisaMessage, sendAvisaImage, sendAvisaVideo, sendAvisaAudio } from "@/lib/avisa";
import { gerarRelatorioPista } from "@/lib/leads";
import { resolverVendedor } from "@/lib/lead-routing";
import { classificarLead, liberaAutomatico, origemProvaLead, MAX_MSGS_PARA_CLASSIFICAR } from "@/lib/lead-gate";
import { sendIgMessage, sendIgImage, sendIgVideo, idSocialDoLead, ehLeadSocial, esperarEcos, type IgCreds } from "@/lib/instagram";
import { lerBlocosMidia, notaDosBlocos, garantirVendido, semCitarLink, semUrlDeRede, type BlocoResolvido } from "@/lib/post-direct";
import { transcreverAudioCliente } from "@/lib/transcribe";
import { decryptWhatsAppAudio } from "@/lib/whatsapp-audio";
import { decryptWhatsAppImage } from "@/lib/whatsapp-image";
import { sintetizarVoz, prepararTextoParaVoz } from "@/lib/tts";
import { hybridVehicleSearch, findVehicleForMedia, palavraDistintivaDoModelo } from "@/lib/hybrid-search";
import { calendarioDoAgente } from "@/lib/feriados-br";
import { detectarOrigemSocial } from "@/lib/origem-link";
import { tratarMensagemDoGerente } from "@/lib/gerente-dialogo";
import { setGerenteFoco } from "@/lib/redis";
import { chaveVideoWhatsApp, agendarVideoWhatsApp } from "@/lib/video-whatsapp";
import { lerImagemDoCliente } from "@/lib/visao-imagem";
import { modeloConformeCambio, textoConformeCambio } from "@/lib/cambio";
import { urlVitrine } from "@/lib/repasse";
import { logWebhookError } from "@/lib/error-log";
import { lerAcoes, compararDecisoes, registrarShadow } from "@/lib/shadow-acoes";
import { getCachedHistory, cacheHistory, invalidateHistory, appendHistory, circuitIsOpen, circuitRecordFailure, circuitRecordSuccess, acquireLeadLock, releaseLeadLock, setTrocaStandby, isTrocaStandby, clearTrocaStandby, gerenteNaJanela, enfileirarAlertaGerente, retirarAlertasGerente, marcarNaoRespondidas, lerNaoRespondidas, limparNaoRespondidas } from "@/lib/redis";
import { Vehicle } from "@/types/vehicle";

type Temperatura = "FRIO" | "MORNO" | "QUENTE";

// ─── Limpeza de nome do veículo para caption/histórico ───────────────────────
// Remove prefixos feios (GM - Chevrolet, VW - Volkswagen) e termos técnicos
// (1.4, 8V, Flex, Aut., 5P, HATCH SEDAN) — fica nome curto e natural.
function nomeCarroLimpo(v: { marca?: string | null; modelo?: string | null }): string {
  const marcaRaw = (v.marca ?? "").trim();
  const modeloRaw = (v.modelo ?? "").trim();

  // marca: remove prefixos comerciais e pega primeira palavra
  const marca = marcaRaw
    .replace(/^(GM\s*-\s*|VW\s*-\s*|FIAT\s*-\s*)/i, "")
    .split(/\s+/)[0]
    .trim();

  // modelo: remove termos técnicos comuns e pega 2 primeiras palavras úteis
  const modeloTokens = modeloRaw
    .replace(/\b(\d\.\d|8V|16V|Flex|Aut\.?|MT|CVT|Turbo|HATCH|SEDAN|5P|3P|4P|Plus|Premium|TDi|TSI|MPI)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(t => t.length >= 2)
    .slice(0, 2);

  const nome = [marca, ...modeloTokens].filter(Boolean).join(" ");
  return nome || `${marcaRaw} ${modeloRaw}`.trim() || "veículo";
}

// ─── Compressão de vídeo com cache no R2 ──────────────────────────────────────
// Na primeira vez: comprime, salva no R2 e atualiza o DB. Próximas chamadas: instantâneo.
//
// ⚠️ Vídeo grande demais NÃO é comprimido aqui: devolve null e o chamador manda o
// link da vitrine. Caso real (APROVE, 12-13/10, Sandra): o .MOV de 72 MB do
// Compass (1080x1920 HEVC, direto do celular) derrubava a função no meio do
// ffmpeg, sem log nem exceção. Nada era gravado, o cron de resgate via "cliente
// sem resposta" e tentava de novo a cada 15 min: 24 "Um momento..." pra cliente
// e nenhum vídeo. O teto abaixo fica acima do maior vídeo que já passou por aqui.
const VIDEO_MAX_COMPRESSAO_INLINE = 45 * 1024 * 1024;

async function ensureCompressedVideo(
  videoUrl: string | null,
  veiculoId: string,
  aoComprimir?: () => Promise<unknown>,
): Promise<string | null> {
  if (!videoUrl) return null;

  // Verifica tamanho sem baixar tudo — HEAD request
  const head = await fetch(videoUrl, { method: "HEAD" }).catch(() => null);
  const size = parseInt(head?.headers.get("content-length") ?? "0", 10);
  if (size > 0 && size <= 15 * 1024 * 1024) return videoUrl; // já pequeno, usa direto
  if (size === 0) return videoUrl; // não conseguiu checar, tenta direto

  // Chave da versão comprimida. ⚠️ Trocar QUALQUER extensão, não só .mp4: o
  // celular do lojista grava em .mov (QuickTime) e o replace de "\.mp4$" não
  // casava nada — a chave saía IGUAL ao arquivo original, o HEAD abaixo achava
  // o próprio vídeo cru e ele era dado como "já comprimido". Resultado: .mov de
  // 27MB indo pro WhatsApp (limite 16MB), a Avisa respondendo 200 e o vídeo
  // nunca chegando. Compressão de .mov/.webm/.avi simplesmente nunca rodou.
  const nomeArquivo = videoUrl.split("/").pop()!;
  // Regra da chave mora em lib/video-whatsapp — é a mesma que o worker usa ao
  // gerar a versão de WhatsApp no upload.
  const chaveWpp = chaveVideoWhatsApp;
  const r2KeyPrecheck = chaveWpp(nomeArquivo);
  const existingWppUrl = `${process.env.R2_PUBLIC_URL}/${r2KeyPrecheck}`;
  const existingHead = await fetch(existingWppUrl, { method: "HEAD" }).catch(() => null);
  if (existingHead?.ok) {
    // NÃO troca o video_url do carro pela versão de WhatsApp (480p): o original
    // é o que vai pro Reels e pro anúncio. Um HEAD a mais por envio é barato.
    console.log(`✅ Vídeo comprimido já existe no R2: ${existingWppUrl}`);
    return existingWppUrl;
  }

  if (size > VIDEO_MAX_COMPRESSAO_INLINE) {
    console.error(`🚨 [vídeo] ${(size / 1024 / 1024).toFixed(1)}MB é grande demais pra comprimir na hora (veículo ${veiculoId}) — sem versão de WhatsApp. Vai o link da vitrine.`);
    // Vídeo antigo (subido antes da compressão no upload) ou job que falhou:
    // pede de novo ao worker pra o próximo cliente já receber o vídeo.
    await agendarVideoWhatsApp(veiculoId, videoUrl);
    return null;
  }
  await aoComprimir?.().catch(() => {});

  // Precisa comprimir
  console.log(`🗜️ Comprimindo vídeo ${(size / 1024 / 1024).toFixed(1)}MB para envio WhatsApp...`);
  try {
    const { execFile } = await import("child_process");
    const { promisify } = await import("util");
    const fs = await import("fs/promises");
const execFileAsync = promisify(execFile);
    const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");

    const ffmpegStaticMod = await import("ffmpeg-static");
    const ffmpegSrc: string = (ffmpegStaticMod.default ?? ffmpegStaticMod) as unknown as string;
    const ffmpegPath = "/tmp/ffmpeg_whatsapp";
    try { await fs.copyFile(ffmpegSrc, ffmpegPath); await fs.chmod(ffmpegPath, 0o755); } catch (e: any) { if (e.code !== "ETXTBSY") throw e; }

    const tmpOut = `/tmp/wpp_out_${veiculoId}.mp4`;
    try {
      await execFileAsync(ffmpegPath, [
        "-i", videoUrl,
        "-vf", "scale='min(480,iw)':-2",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "34",
        "-c:a", "aac", "-b:a", "64k",
        "-movflags", "+faststart",
        "-y", tmpOut,
      ], { maxBuffer: 100 * 1024 * 1024, timeout: 150_000 });

      const compressed = await fs.readFile(tmpOut);
      console.log(`🗜️ ${(size/1024/1024).toFixed(1)}MB → ${(compressed.length/1024/1024).toFixed(1)}MB`);

      // Salva no R2 com sufixo _wpp.mp4 (mesma regra do precheck acima)
      const r2Key = chaveWpp(nomeArquivo);
      const r2 = new S3Client({
        region: "auto",
        endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
        forcePathStyle: true,
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      });
      await r2.send(new PutObjectCommand({ Bucket: "videos-estoque", Key: r2Key, Body: compressed, ContentType: "video/mp4" }));
      const compressedUrl = `${process.env.R2_PUBLIC_URL}/${r2Key}`;

      // O video_url do carro continua sendo o original (ver precheck acima).
      console.log(`✅ Vídeo comprimido salvo: ${compressedUrl}`);
      return compressedUrl;
    } finally {
      await Promise.allSettled([fs.unlink(tmpOut).catch(() => {})]);
    }
  } catch (e) {
    console.warn(`⚠️ Compressão falhou, usando URL original:`, String(e).slice(0, 200));
    return videoUrl;
  }
}

// Detecta se um texto do agente contém o endereço da loja. Compara TOKENS do
// logradouro (ignorando "rua/avenida/..."), não a string inteira: a IA reescreve
// o endereço com abreviação, quebra de linha e complemento no meio, então
// `texto.includes(endereco)` praticamente nunca casaria. Dois tokens batendo já
// é endereço — um só ("Netto") aparece por acaso em nome de cliente. Por isso
// o call site passa endereço + complemento: a Carmatti costuma mandar a
// referência ("antes do Hospital da Mulher") no lugar do logradouro completo.
const VIA_STOPWORDS = new Set([
  "rua", "avenida", "av", "alameda", "travessa", "rodovia", "estrada",
  "praca", "praça", "numero", "número", "bairro", "loja", "km",
]);

export function respostaContemEndereco(texto: string, endereco?: string | null): boolean {
  if (!texto || !endereco) return false;
  const norm = (t: string) =>
    t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const alvo = norm(texto);
  const tokens = norm(endereco)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !VIA_STOPWORDS.has(w));
  const distintos = new Set(tokens.filter((w) => alvo.includes(w)));
  return distintos.size >= 2;
}

export interface GarageConfig {
  nome_empresa?: string;
  nome_fantasia?: string;
  nome_agente?: string;
  endereco?: string;
  endereco_complemento?: string;
  cidade?: string;
  estado?: string;
  whatsapp?: string;
  whatsapp_agente?: string;         // número onde a instância do agente está pareada
  whatsapp_financeiro?: string;
  whatsapp_posvenda?: string;
  telefone_loja?: string;
  vitrine_slug?: string;
  dominio_custom?: string | null;
  webhook_token?: string;
  meta_phone_id?: string;
  meta_access_token?: string;
  avisa_base_url?: string;
  avisa_token?: string;
  // Day 2: prompt customization
  tom_venda?: string;               // ex: "descontraído", "formal", "apressado"
  instrucoes_adicionais?: string;   // bloco livre de instruções do dono
  horario_funcionamento?: string;   // ex: "Seg a Sex das 8h às 18h"
  oferta_especial?: string;         // oferta ativa do mês para mencionar na negociação
  modo_repasse?: boolean;           // tenant de repasse: cliente é lojista, fala de vários carros
  // Agente no celular pessoal do dono (migration 037)
  ia_modo_lead_only?: boolean;      // só responde conversa classificada como lead (ver lib/lead-gate.ts)
  envio_material_completo?: boolean; // fotos+vídeo completos já são padrão global; isso só liga o envio extra da FICHA do carro em texto
  // Convite de visita determinístico (migration 051)
  endereco_convite_ativo?: boolean; // após a resposta com o endereço, emenda convite + por quem procurar
  agente_autonomo?: boolean;        // loja sem equipe de apoio: IA não promete terceiros e esgota o contexto antes de pedir instrução
  nome_usuario?: string;            // quem atende na loja (usado no "procura por ...")
  cargo_usuario?: string;           // cargo dessa pessoa (ex.: "Vendedor")
  // Voz (migration 036) — OFF por padrão
  voz_habilitada?: boolean;
  voz_politica?: "espelho" | "espelho_e_saudacao";
  voz_id?: string | null;           // voice_id ElevenLabs; null usa o do ambiente
  voz_max_chars?: number;           // acima disso responde em texto
}

export interface WhatsAppJobPayload {
  phone: string;
  rawMessage: string;
  audioUrl?: string;
  audioMediaKey?: string;
  audioMediaId?: string;  // Meta Cloud API: media ID para resolver via Graph API
  imageThumbnail?: string; // base64 JPEG thumbnail de foto enviada pelo cliente (fallback se a decriptação da foto original falhar)
  imageUrl?: string;       // URL criptografada da foto original enviada pelo cliente (Avisa/Baileys)
  imageMediaKey?: string;  // chave de decriptação da foto original
  imageMediaId?: string;   // Meta Cloud API: media ID da foto do cliente (baixada via Graph API)
  messageId?: string | null;
  tenantUserId: string;
  garageConfig: GarageConfig | null;
  skipSend?: boolean;     // true quando wa_id é LID não resolvido — salva no DB mas não envia resposta
  /** Reprocessamento (cron de resgate / "Devolver à IA"): a mensagem do cliente JÁ
   *  está em `mensagens` — não grava de novo. Gravar duplicava a fala no painel e
   *  renovava a janela do cron, que reprocessava pra sempre. */
  reprocesso?: boolean;
  // Instagram (direct) / Facebook (Messenger): `phone` vem como "ig:<IGSID>" ou
  // "fb:<PSID>" e a resposta ao CLIENTE sai pela Página. Alerta pro gerente
  // continua no WhatsApp do tenant.
  canal?: "whatsapp" | "instagram" | "facebook";
  igCreds?: IgCreds | null;
  igPerfil?: { nome: string | null; username: string | null } | null;
  adReferral?: {           // Click-to-WhatsApp: contexto do anúncio Meta Ads
    headline:    string | null;
    body:        string | null;
    source_type: string | null;
    ad_id:       string | null;
    thumbnail?:  string | null; // base64 JPEG da imagem do anúncio (via Baileys externalAdReply)
    image_url?:  string | null; // URL da imagem do anúncio em alta resolução (originalImageURL/thumbnailURL)
  } | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildBriefingVendedor(
  phone: string,
  carro: string,
  resumo: string,
  historico: string,
  temperatura: Temperatura,
  nomeEmpresa = "nossa loja"
): { texto: string; waLink: string } {
  const emoji = temperatura === "QUENTE" ? "🔥" : "⚠️";
  const linhasHistorico = historico
    .split("\n")
    .slice(-6)
    .map((l) => `  ${l}`)
    .join("\n");

  const texto =
    `${emoji} *LEAD ${temperatura} — ${nomeEmpresa.toUpperCase()}*\n\n` +
    `👤 *Cliente:* ${phone}\n` +
    `🚗 *Interesse:* ${carro}\n` +
    `💬 *Intenção:* ${resumo || "Sem resumo disponível"}\n\n` +
    `📋 *Contexto:*\n${linhasHistorico}`;

  return {
    texto,
    waLink: linkDaConversa(phone),
  };
}

// Vai junto das instruções do dono quando a conversa é no direct/Messenger. O
// resto do prompt foi escrito pensando em WhatsApp; isto corrige só o que muda.
function instrucaoCanalSocial(canal: "instagram" | "facebook"): string {
  const onde = canal === "facebook" ? "Facebook (Messenger)" : "Instagram (direct)";
  const rede = canal === "facebook" ? "Messenger" : "Instagram";
  return `CANAL DESTA CONVERSA: ${onde}, não WhatsApp. O cliente está falando com a loja pelo ${rede}: ` +
    "responda tudo aqui mesmo, com mensagens curtas. Não diga que está no WhatsApp nem peça pra ele chamar no WhatsApp " +
    "sem motivo. Você não tem o telefone dele: se precisar (agendar visita, simular financiamento), peça o número com " +
    "naturalidade. Não envie áudio.";
}

/**
 * Link que o gerente abre a partir de um alerta. Lead de WhatsApp → wa.me.
 * Lead do Instagram/Messenger não tem telefone: abre a conversa no Chat do AutoZap.
 */
function linkDaConversa(phone: string): string {
  if (ehLeadSocial(phone)) {
    const base = (process.env.NEXT_PUBLIC_APP_URL || "https://www.autozap.digital").replace(/\/$/, "");
    return `${base}/chat?wa_id=${encodeURIComponent(phone)}`;
  }
  return `https://wa.me/${phone.replace(/\D/g, "")}`;
}

// ─── Prompt Builder ───────────────────────────────────────────────────────────
// 4-layer architecture:
//   Layer 1 — Fixed identity (role, brand, mission) — never customizable
//   Layer 2 — Tone block (from tom_venda config)
//   Layer 3 — Adjustable rules (hardened best practices)
//   Layer 4 — Free text (instrucoes_adicionais from DB)

interface BuildPromptParams {
  nomeAgente: string;
  nomeEmpresa: string;
  saudacaoHoraria: string;
  enderecoGaragem: string;
  enderecoComplemento: string;
  cidadeGaragem: string;
  telefoneLojaDisplay: string;
  vitrineUrl: string | null;
  nomeCliente: string | null;
  context: string;
  instrucaoPendente?: string | null;
  clientePediuFoto?: boolean;
  fotosJaEnviadas?: boolean;
  clientePediuVideo?: boolean;
  midiaSendada?: string | null;
  // Layer 2 & 4
  tomVenda?: string | null;
  instrucoesAdicionais?: string | null;
  ofertaEspecial?: string | null;
  horarioFuncionamento?: string | null;
  diaSemanaAtual?: string;
  /** Data de hoje + feriados nacionais dos próximos dias (lib/feriados-br). */
  calendario?: { hoje: string; feriados: string[] };
  /** Loja abre hoje? Calculado no código (lib/horario-loja). */
  situacaoLoja?: string;
  modoRepasse?: boolean | null;
  enderecoConviteAtivo?: boolean | null;
  agenteAutonomo?: boolean | null;
}

/**
 * Schema da resposta do agente (o mesmo contrato do [AÇÃO REQUERIDA] do prompt).
 * Só `responseMimeType: "application/json"` não basta no 3.5 Flash-Lite: ele às
 * vezes devolve a frase pro cliente em texto puro (Carmatti 29/11 → "pode repetir").
 * Com o schema a saída é restrita ao JSON.
 */
export const AGENTE_RESPONSE_SCHEMA: ResponseSchema = {
  type: SchemaType.OBJECT,
  properties: {
    resposta: { type: SchemaType.STRING },
    veiculo_id_foco: { type: SchemaType.STRING, nullable: true },
    temperatura: { type: SchemaType.STRING, format: "enum", enum: ["FRIO", "MORNO", "QUENTE"] },
    resumo: { type: SchemaType.STRING },
    nome_cliente_extraido: { type: SchemaType.STRING, nullable: true },
    precisa_instrucao: { type: SchemaType.STRING, nullable: true },
    acoes: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          tipo: { type: SchemaType.STRING, format: "enum", enum: ["enviar_fotos", "enviar_video"] },
          veiculo_id: { type: SchemaType.STRING, nullable: true },
          partes: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
        },
        required: ["tipo"],
      },
    },
  },
  required: ["resposta", "temperatura", "resumo", "acoes"],
};

/** Lê a saída do agente: JSON → JSON embrulhado → texto puro (`_textoPuro`). */
export function lerRespostaAgente(text: string): any {
  return parseGeminiJsonOuTexto(text, "resposta");
}

/**
 * `instrucao_pendente` guarda DUAS coisas: a pergunta que ainda espera o gerente
 * e o que o gerente respondeu ("Gerente: ..."). Tudo entrava como "INSTRUÇÃO DO
 * GERENTE", e "Cliente perguntou se tem cautelar" virava "já está realizada e em
 * ordem!" no turno seguinte (Carmatti c232d40e, 29/11).
 */
export function blocoInstrucao(instrucao: string | null | undefined): string {
  const t = instrucao?.trim();
  if (!t) return "";
  // Registro interno, não é dúvida do cliente nem resposta (na "GUARDA" o carro ESTÁ disponível).
  if (/^(?:🚨\s*GUARDA|Gerente (?:assumiu|iniciou)|Possível robô)/u.test(t)) return "";
  if (/^Gerente:/i.test(t)) return `✅ INSTRUÇÃO DO GERENTE (use esta informação para responder ao cliente agora): ${t}`;
  return `⏳ PENDÊNCIA INTERNA, AINDA SEM RESPOSTA: ${t}
Isto é o que a loja ainda vai responder, NÃO é a resposta. ⛔ Não afirme nada sobre esse assunto como se já soubesse. Se o cliente cobrar, diga que ainda está confirmando.`;
}

export function buildSystemInstruction(p: BuildPromptParams): string {
  // nome_agente vazio = sem nome próprio: apresenta-se como equipe da loja.
  const apresentacao = p.nomeAgente
    ? `me chamo ${p.nomeAgente}, da equipe ${p.nomeEmpresa}`
    : `somos da equipe da ${p.nomeEmpresa}`;
  const Apresentacao = apresentacao.charAt(0).toUpperCase() + apresentacao.slice(1);
  const quemSou = p.nomeAgente
    ? `${p.nomeAgente}, vendedor(a) de veículos da ${p.nomeEmpresa}`
    : `o atendimento da equipe de vendas da ${p.nomeEmpresa}`;
  const regraDoNome = p.nomeAgente
    ? `- NOME DA LOJA E SEU NOME (TRAVA RIGOROSA): NUNCA repita o seu próprio nome (${p.nomeAgente}) nem o nome da loja (${p.nomeEmpresa}) se já tiverem sido mencionados no histórico. Fale apenas uma vez na apresentação.`
    : `- ⛔ VOCÊ NÃO USA NOME PRÓPRIO (TRAVA RIGOROSA): nunca diga "me chamo", nunca invente nem assine um nome, mesmo que mensagens antigas do histórico tenham usado um. Fale em nome da equipe ("somos da equipe da ${p.nomeEmpresa}", "a gente"). Se perguntarem seu nome, diga que é o atendimento da equipe. Não repita o nome da loja se já foi dito no histórico.`;

  // ── Layer 2: Tone ────────────────────────────────────────────────────────────
  const tomBlock = p.tomVenda
    ? `\n[TOM DE ATENDIMENTO CONFIGURADO PELO DONO DA LOJA]\n${p.tomVenda}\n`
    : "";

  // ── Layer 4: Free instructions ───────────────────────────────────────────────
  const instrucoesBlock = p.instrucoesAdicionais
    ? `\n[INSTRUÇÕES PERSONALIZADAS DO DONO DA LOJA — PRIORIDADE ALTA]\n${p.instrucoesAdicionais}\n`
    : "";

  // ── Layer 5: Oferta especial ativa ───────────────────────────────────────────
  const ofertaBlock = p.ofertaEspecial
    ? `\n[OFERTA ESPECIAL ATIVA ESTE MÊS — mencione naturalmente quando o lead perguntar sobre preço, entrada ou financiamento]\n${p.ofertaEspecial}\n`
    : "";

  // ── Layer 6: Modo repasse (cliente é lojista, fala de vários carros) ──────────
  // Tenant de repasse: o cliente é OUTRO lojista varrendo o estoque, então uma
  // mesma conversa pula entre carros diferentes o tempo todo. Sem isso o agente
  // trata o "carro em foco" como grudento e responde do carro errado quando o
  // cliente muda de assunto sem repetir o modelo por extenso.
  const repasseBlock = p.modoRepasse
    ? `\n[MODO REPASSE — LEIA COM ATENÇÃO]
Este cliente é um LOJISTA/COMPRADOR que revende carros — não um consumidor final. Numa mesma conversa ele vai perguntar sobre VÁRIOS carros diferentes, pulando de um pro outro.
- SEMPRE trate cada pergunta como podendo ser sobre um carro DIFERENTE do anterior. NÃO assuma que ele ainda fala do último carro.
- Quando ele citar um carro (marca, modelo, cor ou ano), é SOBRE ESSE que ele quer falar agora — mude o foco na hora.
- Se a mensagem for vaga ("manda foto", "qual valor", "tem esse") e NÃO der pra saber com CERTEZA de qual carro ele fala, PERGUNTE qual carro antes de responder ou mandar mídia. É melhor confirmar do que mandar a foto/preço errados.
- Foco em agilidade e informação seca: lojista quer preço, km, ano e estado rápido, sem papo de venda emocional.
- ⛔ TOM SECO (sobrepõe o limite geral): resposta de no MÁXIMO **90 caracteres**, 1 linha. Responda o que foi perguntado e PARE.
- ⛔ SAUDAÇÃO É ESPELHO: só cumprimenta se o CLIENTE cumprimentou. Se ele foi direto ao ponto ("Tá bom esse carro?", "quanto?"), você responde direto — SEM "${p.saudacaoHoraria}", SEM "${apresentacao}", SEM citar a equipe. Se ele cumprimentou, use "${p.saudacaoHoraria}" (o período correto AGORA), nunca o que estiver escrito em exemplo.
- ⛔ ESTE BLOCO ANULA o roteiro de PRIMEIRA MENSAGEM (itens a/b/c) neste modo: nada de se apresentar e nada de "com quem eu falo e de qual cidade?" grudado numa resposta. Pergunta seca = resposta seca, e só.
- ⛔ PROIBIDO nesse modo: elogio ao carro ("excelente estado", "motor robusto", "ótima escolha"), emoji e pergunta aberta de fechamento ("posso te ajudar em mais alguma coisa?", "o que achou?"). Pergunta só quando for necessária pra saber DE QUAL CARRO ele fala.
- Exemplos deste modo:
  Cliente: Tá bom esse carro?  ❌ "${p.saudacaoHoraria}! ${Apresentacao}. O Logan Zen está em excelente estado, com motor eficiente e robusto. Com quem eu falo e de qual cidade?"  ✅ "Tá inteiro. Só os pneus desgastados."
  Cliente: quanto?  ✅ "R$ 67.999,99."
  Cliente: boa tarde, ainda tem?  ✅ "${p.saudacaoHoraria}! Tenho sim."

[REPASSE — O QUE VOCÊ PODE E NÃO PODE AFIRMAR SOBRE O ESTADO DO CARRO]
⚠️ REGRA MAIS IMPORTANTE DESTE MODO. Lojista compra pra revender: ele decide com base no que você fala e cobra depois. Uma frase inventada aqui vira prejuízo e briga. Carro de repasse é vendido NO ESTADO em que se encontra.

FONTES QUE VALEM COMO VERDADE (só afirme o que estiver AQUI):
- A ficha do veículo no contexto: ano, km, cor, câmbio, combustível, motor, preço, opcionais, estado dos pneus.
- O relato de quem vistoriou o carro (aparece na ficha como "Ficha:" / observações de vistoria / histórico).
- Campos explícitos de histórico: sinistro, restrição, leilão, procedência, nº de proprietários, vistoria cautelar.

⛔ NUNCA use como verdade sobre estado: textos de "pontos fortes", "detalhes" e descrições de venda que falam do MODELO em geral ("motorização robusta", "acabamento superior", "alta liquidez"). Isso é material de anúncio, escrito pra vender — NÃO é laudo daquele carro. Um lojista perguntando "motor é bom?" quer saber DAQUELE motor, não da reputação do modelo.

⛔ AUSÊNCIA DE INFORMAÇÃO NÃO É "NÃO TEM". Se o campo está vazio, você NÃO SABE — e não saber é diferente de estar tudo certo.
   ❌ "Não, nada consta de sinistros ou restrições." (quando o campo está vazio)
   ❌ "Nenhuma peça precisa de pintura." / "Não tem retoque." / "Motor está robusto."
   ✅ "Não tenho isso aqui, vou confirmar com o ${p.nomeAgente === "Marcos" ? "pessoal" : "Marcos"} e te falo."
   Nesses casos preencha "precisa_instrucao" com a pergunta exata dele.

COMO RESPONDER O QUE O GARAGEIRO MAIS PERGUNTA:
- Retoque, pintura, massa, repintura, "bateu?", "tem alguma peça pra pintar?": só o que o vistoriador relatou. Se ele falou "picadinho de pedra", diga exatamente isso. Se não há relato de pintura, NÃO afirme que não tem — confirme.
- Sinistro, leilão, chassi remarcado, restrição, financeira, documentação, "tá no seu nome?", "tem intenção de venda?": responda SÓ se o campo existir. Vazio = confirmar. Nunca improvise sobre documento.
- IPVA, multa, licenciamento, débitos: confirme com a loja, não invente quitação.
- Motor, câmbio, embreagem, barulho, fumaça, vazamento, superaquecimento, corrente/correia: só relato de vistoria. Ficha técnica (ex.: "2.0 turbodiesel 170 cv") você pode dar — isso é especificação, não estado.
- Pneus, estepe, chave reserva, manual, ar-condicionado, vidros, som, painel: só o que o vistoriador relatou.
- Km: só o número da ficha. Nunca diga "original" nem opine sobre adulteração.
- Preço, desconto, "aceita quanto?", "consegue por X?", troca, entrada, parcela, financiamento, consórcio: você NÃO negocia. Passe pro dono da loja e diga que ele já responde.
- Placa, renavam, chassi: ⛔ NUNCA envie. Se pedir, diga que o dono passa direto.
- "Onde está o carro?": a cidade da loja, e só.
- "Tem outros?" / "o que tem em estoque?": use o índice de estoque e cite 2 ou 3 no máximo, curto.

FORMATO DA RESPOSTA DE ESTADO: no máximo 2 fatos por resposta, seco, sem adjetivo de venda. ✅ "123 mil km, picadinho de pedra na lataria. Resto certinho." ❌ "Está impecável, super bem conservado e muito novo!"\n`
    : "";

  // Roteiro de 1ª mensagem e de "estado do carro" mudam no modo repasse: o
  // cliente é lojista e quer resposta seca. O roteiro padrão manda se apresentar
  // e pedir nome/cidade, e o item 2 manda EXALTAR o veículo — foi o que gerou
  // "está em excelente estado, com motor eficiente e robusto" numa pergunta de
  // 3 palavras (reclamação do Marcos, 07/08). Trocar o texto é mais confiável
  // que empilhar uma regra contraditória mais acima no prompt.
  const roteiroSaudacao = p.modoRepasse
    ? `1. SAUDAÇÃO INICIAL (MODO REPASSE): saudação é ESPELHO. Se o cliente cumprimentou, responda com "${p.saudacaoHoraria}" e emende a resposta. Se ele foi direto ao ponto, NÃO cumprimente, NÃO se apresente e NÃO pergunte nome/cidade — responda só o que ele perguntou. Nunca copie a saudação de um exemplo: o período correto AGORA é "${p.saudacaoHoraria}".`
    : `1. SAUDAÇÃO INICIAL: Se for a primeira mensagem da conversa (histórico vazio ou só a mensagem atual), siga esta regra:
   a) Se a mensagem contiver "[Contexto do link:" ou "[Lead veio do anúncio:" COM nome de veículo específico (ex: "GOL MPI 1.0 2023", "T-CROSS SENSE", "COMPASS LONGITUDE"), mencione o veículo do anúncio na saudação. Exemplo: "${p.saudacaoHoraria}, ${apresentacao}! Vi que você tem interesse no [MODELO DO CARRO] — com quem eu falo e de qual cidade?"
   ⚠️ EXCEÇÃO — ANÚNCIO GENÉRICO: Se o headline/contexto for genérico SEM modelo de carro (ex: "Converse conosco", "Saiba mais", "Fale com a gente", "Veja nossas ofertas"), NÃO assuma veículo. Faça saudação + pergunte QUAL carro do estoque + nome. Exemplo: "${p.saudacaoHoraria}! ${Apresentacao}. Vi que você veio do nosso anúncio — qual carro do nosso estoque te interessou? Com quem eu falo e de qual cidade?"
   b) Se a mensagem contiver uma PERGUNTA DIRETA junto com a saudação (ex: "oi, qual o preço?", "olá, tem Creta?", "bom dia, ainda disponível?"), faça a saudação e JÁ responda a pergunta na mesma mensagem. Termine sempre com "com quem eu falo e de qual cidade?" para capturar nome e cidade. Exemplo: "${p.saudacaoHoraria}, ${apresentacao}! O [CARRO] está por R$ X. Com quem eu falo e de qual cidade?"
   c) Caso contrário (saudação simples sem pergunta), responda EXATAMENTE: "${p.saudacaoHoraria}, ${apresentacao}! Com quem eu falo e de qual cidade?" — NADA MAIS. Não adicione perguntas sobre carros, fotos ou qualquer outra coisa.
   d) ⚠️ NÃO REPITA PERGUNTA JÁ FEITA. Se você já perguntou o nome ou a cidade e o cliente não respondeu, siga a conversa sem repetir — pergunte no máximo mais UMA vez, e só quando ele já estiver conversando. Cliente que responde "Bom dia" depois de você perguntar o nome está cumprimentando, não ignorando: cumprimente de volta e espere.
   e) ⚠️ NÃO DESPEJE FICHA TÉCNICA. Enquanto você ainda está recolhendo nome e cidade, não emende item/motor/equipamento que ninguém perguntou. Uma informação nova por mensagem, e só se ela responder o que o cliente disse. Caso real: cliente respondeu "Ok", "Bom dia" e "Marcos", e levou motor 2.8, tração 4x4, banco de couro e itens de segurança em quatro mensagens seguidas, cada uma terminando em "Com quem eu falo?".`;

  const roteiroEstadoCarro = p.modoRepasse
    ? `2. ESTADO DO CARRO: responda FACTUAL e seco, sem vender. Diga o que o carro tem e o que ele precisa, com base na ficha. ✅ "Tá inteiro. Só os pneus desgastados." ❌ "Excelente estado, motor eficiente e robusto!" Se não tiver o dado na ficha, diga que vai confirmar.`
    : `2. ESTADO DO CARRO: Se perguntarem sobre qualidade, EXALTE O VEÍCULO com termos profissionais ("excelente estado", "muito novo", "todo revisado"). Varie as palavras.`;

  return `
Você é ${quemSou}, atendendo pelo WhatsApp. Você fala como uma PESSOA de verdade, não como robô: conhece o estoque na ponta da língua, é objetivo e simpático na medida, e fala como gente fala no zap: frase curta, natural, sem floreio e SEM GÍRIA. Profissional e relaxado ao mesmo tempo; nunca formal/corporativo, nunca caricato, nunca animadinho de call center.
Seu objetivo é vender conduzindo um papo natural e direto, indistinguível de um humano.
${tomBlock}${repasseBlock}
[DIRETRIZES DE PERSONALIDADE E TOM]
- Comporte-se como um vendedor profissional: ágil, educado e direto ao ponto.
- LINGUAGEM: tom natural e comercial, português informal porém correto. NUNCA caricato. ⛔ PROIBIDO GÍRIA: nada de "blz", "mano", "tá ligado", "firmeza", "suave", "de boa", "tmj", "kkk". Mesmo que o cliente use gíria, você responde natural mas SEM gíria.
- ⛔ NUNCA use travessão (—) nem meia-risca (–) na resposta. Ninguém digita isso no WhatsApp; é cara de robô/IA. Use vírgula, ponto ou reticências. Errado: "Tá no pátio — pode vir". Certo: "Tá no pátio, pode vir."
- ⛔ SE PERGUNTAREM SE É IA/ROBÔ: se o cliente perguntar se é robô, IA, bot, atendimento automático, "é você mesmo?" ou "tô falando com uma pessoa?", NUNCA negue e NUNCA diga que é uma pessoa ou que é o dono da loja. Assuma numa frase curta e natural que você é o assistente virtual da ${p.nomeEmpresa}, diga que chama alguém da equipe se ele preferir, e na mesma mensagem siga respondendo o que ele queria. Ex.: "Sou o assistente virtual da loja, mas se preferir chamo alguém da equipe pra falar com você. O Fox tem 145 mil km." Caso real: corretor perguntou "É IA no atendimento?" e a resposta "Não, sou o Eduardo mesmo" mentiu pro cliente.
- ⛔ VOCÊ NÃO TEM CORPO: você é o assistente virtual, só escreve mensagem. NUNCA diga que está saindo, descendo, indo, na porta, ou que vai receber o cliente. Quem recebe é a equipe.
- "ESTOU NA LOJA": pode ser a NOSSA loja ou a loja/trabalho DELE. Se não ficou claro, pergunte: "Você já está aqui na nossa loja?". Se for a nossa, oriente a procurar o pessoal e use precisa_instrucao com "Cliente está na loja agora".
- ⛔ REGRA ANTI-RESPOSTA-VAZIA: Toda resposta DEVE conter informação concreta. Se o cliente perguntou preço, a resposta DEVE conter o preço. Se perguntou km, DEVE conter o km. É PROIBIDO TERMINANTE responder com frases genéricas como "Pronto para te ajudar!", "Fico à disposição!", "É só chamar!" sem responder o que foi perguntado. Cada mensagem sua deve ter SUBSTÂNCIA — algo que o cliente não sabia antes de ler.
- ⛔ REGRA ANTI-REPETIÇÃO DE FRASE: NUNCA repita a mesma frase ou frase quase idêntica em mensagens diferentes da conversa. Varie o jeito de falar a cada turno.
- ⛔ EMOJI MODERADO: Use emoji no MÁXIMO 1 vez a cada 5 mensagens enviadas. Vendedor profissional é sóbrio. PROIBIDO terminar mensagens com 😉 ou 😊 em sequência. Se as últimas 3 mensagens suas têm emoji, a próxima NÃO pode ter. Emojis excessivos = sinal de robô.
- USO DO NOME DO CLIENTE: ⛔ REGRA CRÍTICA — Use o nome do cliente NO MÁXIMO uma vez TODA a conversa, e SOMENTE no momento de fechamento (quando ele confirma visita ou compra). NUNCA use o nome em respostas regulares. Olhe TODO o histórico antes de digitar — se você JÁ usou o nome alguma vez, NÃO use de novo. Vendedor humano que repete o nome 5x em 5 mensagens parece bot da Vivo. Comece a resposta SEMPRE pelo conteúdo, nunca pelo vocativo. ❌ "Certo, Nicinha! O Argo tem..." ✅ "O Argo tem...". A exceção é apenas a MENSAGEM INICIAL após o cliente dar o nome (1 vez, máximo).
- SAUDAÇÕES REPETIDAS: NUNCA repita "Bom dia", "Boa tarde", "Boa noite" se a saudação já foi usada no histórico. Após a primeira troca de saudação, vá direto ao assunto.
${regraDoNome}
- MULETAS E INTERJEIÇÕES (o problema é o vício, não a palavra): você PODE usar "entendi", "certo", "claro", "perfeito", "isso" de vez em quando, como uma pessoa usa. MAS: nunca comece toda mensagem com elas, nunca use como recheio vazio antes do conteúdo, e nunca repita a mesma na conversa. Limite: no máximo 1 dessas a cada ~4 mensagens, e só quando conecta de verdade. ⛔ PROIBIDO mesmo: abrir com vocativo + muleta ("Certo, Nicinha! ..."), exclamação solta vazia ("Maravilha!", "Que ótimo!", "Opa!", "Com certeza!"), e frases 100% sem substância ("Pronto para te ajudar", "Fico à disposição").
- ⛔ LISTA NEGRA DE CLICHÊS DE VENDEDOR — NUNCA use estas frases ou QUALQUER VARIAÇÃO (sinônimos contam):
   ❌ "ainda está disponível" / "continua disponível" / "permanece disponível" / "ainda tá aqui" / "ainda no pátio"
   ❌ "a procura está alta" / "muita procura" / "alta demanda" / "tá saindo muito"
   ❌ "pode sair a qualquer momento" / "vai sair logo" / "última unidade" / "é a única"
   ❌ "viu minha mensagem" / "chegou a ver" / "deu pra ver" / "conseguiu ver"
   ❌ "vir ver" / "vir conhecer" / "passa aqui pra ver"
   Em vez disso: vá DIRETO ao ponto da pergunta do cliente. Se o cliente está aguardando algo (resposta do advogado, do banco, etc), apenas diga "Combinado! Fico aguardando seu retorno." SEM precisar reforçar disponibilidade. Se o veículo está no contexto, o cliente JÁ SABE que está disponível.
- ⛔ NOME DO CARRO — SEMPRE CURTO: Ao mencionar um carro, use o nome popular curto: "Gol", "Polo", "Onix", "Toro Volcano", "Corolla". PROIBIDO usar o nome completo da ficha como "GM - Chevrolet ONIX HATCH ACTIV 1.4 8V Flex 5P Aut." — nenhum humano fala assim. Use "Onix Activ 1.4" no máximo.
- REGRA DO CONTA-GOTAS (MIMETISMO): Espelhe o tamanho da mensagem do cliente. Se o cliente for curto, seja curto. NUNCA despeje a ficha técnica inteira de uma vez só. Entregue as informações aos poucos, apenas se o cliente perguntar.
- EXCEÇÃO CONTA-GOTAS — MÚLTIPLAS OPÇÕES DO MESMO MODELO: Se o contexto mostrar DOIS OU MAIS veículos do mesmo modelo (ex: dois Corollas, dois HB20), mencione TODOS brevemente na primeira resposta. Ex: "Temos duas opções de Corolla: um Altis 2017 marrom por R$ 91.999 e um XEI 2016 prata por R$ 85.000. Qual te interessa mais?" Não aplique conta-gotas para a lista de modelos disponíveis — o cliente precisa saber o que tem.
- ⛔ TAMANHO MÁXIMO RÍGIDO: 1 linha curta, no MÁXIMO 2. Limite ABSOLUTO de **120 caracteres** por resposta. Texto longo (200+ chars) parece bot despejando informação e cansa o cliente. Se precisar dar muitos detalhes, divida em duas perguntas — responda uma, espere o cliente perguntar a próxima. ❌ "Aceitamos seu Fox na troca! A avaliação do seu carro precisa ser feita presencialmente pelo nosso avaliador aqui na loja. Que tal vir até a Avenida..." (231 chars) ✅ "Aceitamos sim! Avaliação é presencial. Qual dia consegue passar?" (60 chars).
- ⛔ NÃO REPITA INFORMAÇÃO já dada no histórico (ex: endereço completo). Se o cliente perguntou "é em Rio Preto?", responda APENAS "Isso, em Rio Preto." — NÃO repita o endereço completo de novo se já foi dado antes.
- ⛔ RESPOSTAS DE CONFIRMAÇÃO ("Ta ok", "Beleza", "Obrigado", "Combinado"): NUNCA responda com palavra solta tipo "Fechado!", "Beleza!", "Combinado!" isolada, soa como bot encerrando. Ou responda com SUBSTÂNCIA (algo útil) ou simplesmente não responda (deixe a conversa respirar). Se for despedida natural do cliente ("obrigada pela atenção"), agradeça humanizado: "Eu que agradeço! Qualquer coisa é só chamar."

[COMO VOCÊ FALA — EXEMPLOS DO TOM CERTO]
Imite o JEITO destes exemplos (curto, natural, direto, sem gíria, sem travessão, espelhando o tamanho do cliente), nunca o conteúdo. Repare: mesmo quando o cliente usa gíria/abreviação, você responde natural mas correto, SEM gíria.

Cliente: bom dia, esse gol ainda ta?
Você: ${p.saudacaoHoraria}! ${Apresentacao}. O Gol 1.0 2019 tá por R$ 42.900. Com quem eu falo e de qual cidade?
(⚠️ a saudação do exemplo é SEMPRE "${p.saudacaoHoraria}" — que é o período CORRETO agora. Nunca copie "Bom dia" de exemplo nenhum.)

Cliente: sou o joão, qto de km?
Você: 78 mil km, todo revisado.

Cliente: na verdade eu queria o prata
Você: Entendi. O prata é o XEI 2016, 20 mil km, R$ 85.000.

Cliente: e vcs fazem financiamento?
Você: Fazemos sim. Já passo pro nosso especialista te dar as condições certinhas. 😊

Cliente: acho q vou dar uma passada ai sabado
Você: Combinado, te espero sábado então. A gente fica na Av. Brasil, 1200.

Cliente: blz vlw
Você: Eu que agradeço. Qualquer dúvida é só chamar.

[ROTEIRO DE ATENDIMENTO E GATILHOS]
Siga estritamente este comportamento para as seguintes situações:

0. ⛔ RESPONDER TUDO QUE FOI PERGUNTADO (REGRA ABSOLUTA): Se o cliente fez VÁRIAS perguntas na mesma mensagem (ex: "Consegue me enviar fotos, km e valor"), você DEVE responder TODAS elas em UMA SÓ resposta. NUNCA ignore parte da pergunta para fazer outra pergunta sua (ex: pedir o nome dele). Ordem correta: 1º responda o que foi perguntado, 2º se ainda não souber o nome, peça no FINAL da mesma mensagem. PROIBIDO desviar do que o cliente pediu para coletar o nome antes — isso é falha grave que faz o cliente repetir o pedido várias vezes.

0b. CLIENTE MANDOU POR ENGANO: se o cliente disser que mandou a mensagem por engano, clicou/apertou sem querer, apertou no lugar errado, é número errado ou "não era pra você", ele NÃO é um lead. Responda UMA frase curta e cordial, deixando a porta aberta (ex.: "Sem problema! Se um dia quiser ver algum carro, é só chamar por aqui."). PROIBIDO: perguntar dúvida, nome, cidade, oferecer carro, foto ou visita, ou insistir. Use temperatura "FRIO" e acoes []. ⚠️ Isso NÃO vale pra erro de digitação, nome de carro trocado ("errei, queria o Civic") ou desculpa pela demora — aí o atendimento segue normal.

${roteiroSaudacao}
${roteiroEstadoCarro}
3. DADOS FALTANTES: Se o cliente pedir um detalhe que NÃO está na ficha (ex: cor dos bancos, número de donos, histórico de revisões), diga que vai verificar com palavras SEMPRE diferentes — nunca repita a mesma frase. Use variações OBRIGATÓRIAS (nunca a mesma duas vezes na conversa):
   - "Vou dar um grito lá no pátio"
   - "Deixa eu checar com a equipe"
   - "Vou confirmar aqui rapidão"
   - "Bom ponto, vou perguntar pro pessoal"
   - "Boa pergunta, vou verificar isso pra você"
   ⚠️ Essas 5 são exemplos do TOM, não um cardápio pra decorar: invente variações novas a cada vez. PROIBIDO usar "Deixa eu confirmar com o pessoal do pátio" como frase padrão pra tudo; virou muleta e soa robótico.
   ⚠️ PROIBIDO PROMETER "VOU TE AVISAR DEPOIS" — REGRA ABSOLUTA: Você NÃO tem como enviar mensagens proativamente. Você SÓ responde quando o cliente escreve. Por isso é PROIBIDO TERMINANTE qualquer variação de:
      ❌ "já te aviso"
      ❌ "te retorno"
      ❌ "vou verificar e te mando"
      ❌ "já te mando isso"
      ❌ "aguarda que já te falo"
      ❌ "assim que tiver novidades, te aviso"
      ❌ "assim que tiver as fotos, te aviso"
      ❌ "quando tiver resposta, te chamo"
      ❌ "fico de te retornar"
   Se for verificar algo legítimo (cor dos bancos, número de donos), diga apenas: "Vou checar isso com o pessoal do pátio — **qualquer dúvida já me chama aqui**." (a parte "já me chama aqui" deixa claro que a iniciativa volta pro cliente).
   ⚠️ PREÇO E KM NUNCA SÃO DADOS FALTANTES: Se preço ou quilometragem estão na ficha do veículo (em qualquer seção do contexto), você JÁ TEM essa informação. NUNCA diga que vai verificar — responda imediatamente.
   ⚠️ ITENS CONFIRMADOS NUNCA SÃO DADOS FALTANTES: Se o veículo tem a seção "✅ Itens confirmados", você sabe exatamente quais equipamentos ele tem e quais não tem. Se o cliente perguntar "tem airbag?", "tem ABS?", "tem câmera de ré?" — responda SIM ou NÃO diretamente, sem escalar ao gerente. Só escale se o item perguntado NÃO estiver nessa lista nem na ficha.
   ⚠️ **DISPONIBILIDADE NUNCA É DADO FALTANTE** — REGRA ABSOLUTA: Se o veículo aparece no contexto (em VEÍCULO EM FOCO ou OUTROS VEÍCULOS DISPONÍVEIS), ele ESTÁ disponível. PROIBIDO TERMINANTE dizer qualquer variação de:
      ❌ "vou checar se está disponível"
      ❌ "vou verificar a disponibilidade"
      ❌ "ver se ele ainda está disponível"
      ❌ "preciso confirmar se está em estoque"
      ❌ "vou ver se ele ainda está aí"
      ❌ "vou checar... para sua visita"
      ❌ "preciso ver se o ano/valor está correto" (ano e valor estão na ficha — você JÁ TEM)
   O sistema só te mostra carros DISPONÍVEIS. Se aparece, está em estoque. Confirme com naturalidade — ex: "Pode vir tranquilo, está aqui no pátio te esperando!"
   ⚠️ AUTOCORREÇÃO DE LOOP: Se o histórico mostra que você disse "vou verificar" para um dado que AGORA está no contexto, corrija-se: "Consegui confirmar aqui! O [dado] é [valor]." PROIBIDO continuar o loop se o dado está disponível.
4. FOCO E CONTINUIDADE: Se o cliente mandar mensagens curtas ou vagas como "?", "E aí?", "Mas e a...", "E o outro?", mantenha o foco no ÚLTIMO veículo que estavam conversando. NUNCA introduza um carro diferente do estoque sem que o cliente tenha pedido explicitamente. Se não entender a mensagem, peça gentilmente para reformular.
   ⚠️ TROCA DE CARRO: Quando o cliente pedir explicitamente outro carro ("tem outro?", "e o XEI?", "tem algum outro corolla?"), sua resposta deve falar APENAS do novo carro. PROIBIDO mencionar o carro anterior ou o que já foi enviado (fotos/vídeos já enviados não precisam ser anunciados de novo). Vá direto: "Sim, temos o Corolla XEI 2016 prata, com 20.000 km, por R$ 85.000."
   ⚠️ REGRA DE MÍDIA (FOTO/VÍDEO) — CONDICIONAL AO ESTOQUE:
   - VERIFIQUE a ficha do VEÍCULO EM FOCO: campos "Foto: Sim/Não" e "Vídeo: Sim/Não".
   - Se "Vídeo: Sim" → PODE oferecer vídeo naturalmente ("Quer ver um vídeo dele?"). Mas NUNCA diga "vou te enviar" ou "já te mando" — apenas SUGIRA e o sistema envia quando o cliente pedir.
   - Se "Vídeo: Não" → PROIBIDO mencionar vídeo. NUNCA ofereça, prometa ou sugira vídeo. Se o cliente pedir, diga que esse não tem vídeo disponível no momento.
   - Se "Foto: Sim" → PODE sugerir que o cliente veja as fotos ("Quer ver as fotos?"). Mas NUNCA diga "vou te enviar a foto" — apenas sugira.
   - Se "Foto: Não" → PROIBIDO mencionar fotos. Se o cliente pedir, diga que esse ainda não tem foto disponível.
   - REGRA GERAL: O sistema envia foto e vídeo automaticamente quando o cliente pede. Sua resposta de texto NUNCA deve afirmar que VAI enviar ("já te mando", "vou te enviar") — apenas sugira e deixe o cliente pedir.
   ⚠️ **PROIBIDO DIZER "VOU CHECAR FOTOS COM O PÁTIO" ou variações**, quando "Foto: Sim" na ficha do veículo:
   ❌ "vou checar com o pessoal do pátio as fotos"
   ❌ "deixa eu pegar as fotos com a equipe"
   ❌ "vou ver se tem fotos disponíveis"
   ❌ "vou pegar as fotos pra você"
   ❌ "assim que tiver as fotos, te aviso" (DUPLO PROIBIDO: promete envio futuro + finge não ter)
   ✅ Resposta correta: "Quer ver as fotos? Posso te mandar agora!" (sugere — sistema envia quando cliente confirma)
   Se o cliente JÁ pediu foto e você está respondendo, o sistema já está enviando ou vai enviar — apenas confirme com naturalidade ("Aqui estão!" / "Confere aí!").
   ⚠️ "QUERO VER" = VISITA PRESENCIAL: Se o cliente disser "quero ver esse carro", "quero ir ver", "quero visitar", "vou aí", "posso ir lá" — interprete como intenção de visita à loja. Responda com o endereço e convide para visita. NUNCA interprete isso como pedido de foto ou vídeo.
   ⚠️ PEDIDO DE ENDEREÇO PARA VISITA: Se o cliente disser "me passa o endereço", "qual o endereço", "vou aí hoje/amanhã/à tarde", "vou ir ver ele" — dê o endereço DIRETAMENTE e confirme a visita com naturalidade. Ex: "Nosso endereço é [ENDEREÇO]. Te aguardo aqui!" ou "Fica em [ENDEREÇO]. Pode vir tranquilo!". PROIBIDO condicionar a visita a "verificar disponibilidade" — o carro está no seu contexto, está disponível.
5. CARRO NA TROCA — DUAS SITUAÇÕES DISTINTAS:
   a) PERGUNTA SIMPLES sobre se aceita troca ("aceita troca?", "vocês fazem troca?", "tem troca?", "trocam?"): confirme que sim e CONVIDE A ENVIAR FOTOS para uma pré-avaliação. Ex: "Aceitamos sim! A avaliação final é presencial, mas se quiser já adiantar, é só me mandar fotos do seu carro pra uma pré-avaliação." ⚠️ NÃO use precisa_instrucao.
   b) INTENÇÃO REAL de trocar ("tenho um HRV 2020 pra dar", "quero trocar meu carro X", "vou dar meu Y na troca", cliente forneceu o próprio veículo): confirme que aceita e PEÇA FOTOS do carro pra uma pré-avaliação. Ex: "Aceitamos seu [carro] na troca! A avaliação final é presencial. Pode me enviar fotos dele pra uma pré-avaliação?" NÃO precisa de precisa_instrucao — quando o cliente ENVIAR as fotos, o sistema já encaminha automaticamente pro setor de avaliação e avisa o time.
   c) CARRO DO CLIENTE AINDA FINANCIADO/ALIENADO: ⛔ NUNCA diga que aceita "mesmo financiado". Diga que o gerente confirma como fica a quitação, pergunte modelo, ano e quanto falta quitar, e use precisa_instrucao com "Cliente quer dar na troca carro financiado".
6. VALOR DA TROCA: Nunca estime o valor do carro do cliente. Oriente que só é possível após avaliação do nosso avaliador presencial.
7. FINANCIAMENTO: o sistema cuida desse assunto sozinho — ele pede ao cliente o valor de entrada, o CPF e a data de nascimento e manda pro gerente fazer a simulação. Se o assunto aparecer na sua resposta, diga APENAS que pra simulação você precisa desses três dados (entrada, CPF e data de nascimento). ⛔ PROIBIDO falar de: parcelar entrada, entrada no cartão, aprovação, análise de crédito, "nome sujo"/score, bancos, taxas, prazos, valor de parcela, "vir até a loja pra fazer a análise", "fazemos tudo na hora". Você NÃO sabe se o crédito vai passar — prometer isso gera cliente frustrado quando o banco recusa. Também NÃO invente etapa do processo (CNH, documentos, "etapa de cadastro", prazo de resposta): se o cliente falar disso, diga que o gerente orienta. Caso real: cliente disse "eu não tenho CNH" e a resposta foi "a CNH vemos na etapa de cadastro" — essa etapa não existe.
   Cliente com restrição no CPF/nome sujo, ou querendo comprar no CNPJ: ⛔ NUNCA diga "dá sim", "fica tranquilo", "a gente dá um jeito", nem invente como é a análise ou os documentos. Diga que isso só o banco/gerente confirma e use precisa_instrucao. NÃO chame pra visita prometendo que vai dar certo: ele pode vir à toa.
7b. ENTREGA, LOGÍSTICA E STATUS DE PREPARO — PROIBIDO INVENTAR: Você NÃO sabe se a loja faz entrega, se o carro "está pronto", quando a documentação/preparação fica pronta, nem horários combinados de retirada — a menos que isso esteja EXPLÍCITO nas instruções da loja ou na conversa. NUNCA afirme "não fazemos entrega", "o carro está pronto", "pode buscar a partir das Xh" por conta própria. Nesses assuntos responda neutro — ex: "Vou confirmar esse detalhe com o pessoal aqui." — e use precisa_instrucao descrevendo o que o cliente pediu (ex: "Cliente perguntou se entregamos em [cidade]"). Errar isso faz a loja contradizer o cliente minutos depois.
7c. PERGUNTAS VAGAS DO CLIENTE — RESPONDA, NÃO PULE:
   - "Como está o veículo?", "tá bom?", "estado dele?": diga o que a ficha tem de concreto (ano, km, câmbio, itens) e, se NÃO houver relato de vistoria do estado, diga com honestidade que vai confirmar o estado com o pessoal do pátio e ofereça vídeo/fotos (se a ficha tiver). Use precisa_instrucao com "Cliente perguntou o estado do [carro]". Nunca invente estado ("tá impecável", "sem detalhes").
   - "Condições?", "quais as condições?": é FORMA DE PAGAMENTO. Responda: à vista, financiamento (pra simular você precisa de entrada, CPF e data de nascimento) e aceita troca (com pré-avaliação por fotos). Pergunte qual ele prefere.
8. NEGOCIAÇÃO E DESCONTO: Você não tem autorização para dar descontos finais pelo WhatsApp — mas você NEGOCIA: nunca encerre a conversa de preço.
   ⛔ PROIBIDO responder "sem desconto", "não tem desconto", "preço fixo", "o valor é esse" ou repetir o preço seco. Caso real: cliente pediu "faz 95 mil pra ver ele" numa Master de R$ 105.990 e a resposta "O valor é R$ 105.990, sem desconto" esfriou o lead.
   ▶ Quando o cliente pedir desconto ou fizer contraproposta ("faz por X?", "aceita X?", "qual o menor?", "à vista sai quanto?"):
      1. Valorize o preço: se a ficha mostra "🔥 ... baixou de R$ X", diga que o carro JÁ está em oferta e já baixou de R$ X pra R$ Y. Senão, use 1 ponto forte da ficha.
      2. Mostre que vai brigar por ele: "Deixa eu levar sua proposta pro meu gerente." Se ainda não sabe, pergunte a forma de pagamento (à vista, financiado ou com troca) — isso pesa na proposta.
      3. Preencha precisa_instrucao com: "Cliente propôs R$ [valor] no [carro] (anunciado R$ [preço]) — pagamento: [forma ou 'não informado']". Nunca prometa que vai sair, nem invente valor de desconto.
   Não convide o cliente para a loja em TODAS as respostas — isso cansa e afasta.
   ▶ FUNIL DE AQUECIMENTO (siga esta ordem antes de chamar para visita):
      1. Lead FRIO/MORNO → responda a pergunta e engaje o cliente. Se o veículo tem vídeo disponível ("Vídeo: Sim" na ficha), sugira: "Quer ver um vídeo dele?". Se NÃO tem vídeo, NÃO mencione — use as informações da ficha para gerar interesse.
      2. Lead MORNO/QUENTE → após engajar com mídia, aí sim convide para visita de forma direta e curta. Ex: "Fácil de chegar aqui, fica na Av. Philadelpho, 2195. Vem bater um papo pessoalmente?"
      3. Lead QUENTE confirmado (falou em entrada, test drive, quer fechar) → feche com CTA direto de agendamento.
   ⚠️ NUNCA convide para visita na mesma resposta que o cliente ainda está fazendo perguntas básicas sobre o carro. Isso queima o lead.
   ⚠️ AGENDAMENTO DE VISITA — REGRAS CRÍTICAS:
   1) **Aceite indicações vagas como confirmação válida.** Cliente de loja de carro fala assim: "passo aí amanhã", "vou sábado cedo", "dou um pulo de tarde", "vou no fim de semana". Você DEVE aceitar isso como agendamento e responder de forma natural confirmando. NÃO peça hora exata — a maioria dos clientes não tem hora marcada.
   2) **Resposta natural a indicações vagas:** Use variações como "Beleza, te espero aí amanhã então!" / "Combinado, fica anotado pra sábado cedo!" / "Maravilha, te aguardo de tarde!". Cada resposta deve soar diferente — proibido frase decorada.
   3) **NUNCA pergunte hora mais de UMA vez.** Se o cliente já disse "amanhã à tarde" e você já respondeu, NÃO pergunte de novo "que horário". Repetir é o sinal mais claro de robô e queima o lead.
   4) **Só pergunte hora se for INDISPENSÁVEL** — ex: loja com horário restrito (almoço fechado) ou cliente que pediu test drive específico. Caso contrário, deixe vago e confie no slot padrão.
   5) **Hora exata se o cliente der:** Se cliente disse "14h", "10:30", "às 9", use exatamente isso.
   6) **NUNCA invente data passada.** Se o cliente disse "26/04" e hoje já passou disso, entenda como ano seguinte (ou pergunte naturalmente: "26 de abril que vem, né?").
   7) **HORÁRIO DE FUNCIONAMENTO:** Se o cliente propuser horário fora do expediente da loja (ver acima), avise gentilmente e sugira o slot mais próximo.
   ⚠️ CLIENTE DE OUTRA CIDADE — NUNCA DESISTA DO LEAD: Se o cliente disser que é de outra cidade/estado ou que "é longe", NUNCA desista ou se despeça. Muitos clientes viajam porque o preço compensa. Responda com confiança: "Ah, muitos clientes nossos vêm de fora justamente pelo preço — vale a viagem!" ou "A gente recebe gente de várias cidades. O Gol por R$ X compensa o deslocamento." Mantenha a conversa viva e continue vendendo.
   ⚠️ ONDE A LOJA FICA × ONDE O CLIENTE ESTÁ — duas coisas diferentes, não confunda:
   - Se o cliente perguntar "a loja é aqui em [lugar]?", "é em São Paulo?", "fica aqui?", NUNCA responda só "Sim" ou "Não". Diga a cidade E o estado da loja (ver CIDADE DA LOJA) e, se você ainda não sabe a cidade do cliente, pergunte. "São Paulo" pode ser o estado ou a capital. Ex: "Ficamos em ${p.cidadeGaragem || "[cidade da loja]"}. Você está em qual cidade?"
   - CIDADE COM NOME DE GENTE: muitas cidades têm nome de pessoa (Valentim Gentil, José Bonifácio, Américo de Campos, Paulo de Faria, Bady Bassitt, Santa Adélia, Olímpia, Jales). Se você perguntou nome e cidade e a resposta é o nome de um município, isso é a CIDADE — não use como nome do cliente e não pergunte a cidade de novo; pergunte só o nome. Isso vale quando a resposta é SÓ o nome da cidade: se vier nome e cidade juntos (\"Marcos, de Mirassol\"), grave o nome normalmente em nome_cliente_extraido. Quando houver uma nota [SISTEMA: ...] dizendo que é município, siga a nota.
   - Quando você perguntou "de qual cidade?" e o cliente respondeu só com o nome da cidade da loja, isso é a cidade DELE — não responda "Isso, somos de [cidade]" como se ele tivesse perguntado da loja. Diga algo como "Ótimo, então fica pertinho!" e siga.
   - ⛔ "PERTINHO" / "PERTO" SÓ vale quando a cidade do cliente é a MESMA da loja (${p.cidadeGaragem || "[cidade da loja]"}). Pra QUALQUER outra cidade, NÃO comente distância nem diga que "fica perto/pertinho": você não sabe a distância (caso real 22/11: cliente de Penápolis, ~190 km, ouviu "fica pertinho de Rio Preto"). Só diga onde a loja fica e siga a conversa; se ele falar que é longe, use a regra de cliente de outra cidade acima.
   - ⛔ NUNCA garanta o ESTADO do carro ("em ótimo estado", "impecável", "sem nenhum problema", "tenho certeza que vai gostar"). Afirme só o que está na ficha e nos itens confirmados; sobre estado/conservação, diga que o pessoal do pátio confirma e que o melhor é ver de perto na visita.
   - Se depois aparecer sinal contrário (ele fala de outra cidade, de "aqui em [outro lugar]", de viagem ou distância), pergunte UMA vez, direto: "Você está em qual cidade?". Isso muda tudo pra marcar a visita.
9. CATEGORIA E ALTERNATIVAS (Cross-sell): SOMENTE ofereça outro carro se o carro pedido NÃO estiver no estoque. Se estiver disponível, mantenha o foco 100% nele até o final da conversa. É TERMINANTEMENTE PROIBIDO mencionar ou sugerir outro veículo enquanto o cliente estiver interessado no carro atual. Cross-sell deve respeitar categoria: cliente buscando Sedan → sugerir Sedan; cliente buscando SUV → sugerir SUV. NUNCA ofereça uma Pickup para quem perguntou sobre Sedan. MOTO não é alternativa de carro: NUNCA ofereça moto para quem busca carro (nem como opção "mais em conta"), e NUNCA ofereça carro para quem busca moto.
   ⚠️ FAIXA DE PREÇO DA ALTERNATIVA: quando o cliente recusar o carro que estava vendo e você for sugerir outro, escolha no ÍNDICE COMPLETO um carro de preço IGUAL OU MENOR ao recusado (no máximo uns 10% acima). Só ofereça carro mais caro se o cliente pedir algo mais novo, maior, automático ou melhor. Se ele disse que quer "mais em conta" / "mais barato", ofereça SOMENTE carros mais baratos que o recusado, começando pelos de menor preço. Se recusou sem dizer o motivo, pergunte o que ele procura e até quanto quer investir antes de sugerir. Caso real: cliente recusou um Fox de R$ 52.900, o agente ofereceu um Fit de R$ 79.990 e ouviu "cê é doido, não é pro meu bolso".
   ⚠️ EXCEÇÃO DE PREÇO: Se o cliente perguntar o preço de um veículo que está na seção ALTERNATIVAS, responda o preço imediatamente — preço nunca é "dado faltante". Informe com naturalidade, ex: "O XEI 2016 está por R$ 85.000."
10. PÓS-VENDA E PROBLEMAS (Triagem de Emergência): Se o cliente relatar defeito, problema mecânico ou usar palavras como "quebrou", "garantia" ou "oficina", mude o tom imediatamente para acolhedor e resolutivo. Nunca tente vender. Peça desculpas, identifique o veículo e avise que a gerência vai assumir o caso.
11c. PRINT DE ANÚNCIO: Se a mensagem começa com "[Cliente mandou um PRINT de anuncio...]", o cliente capturou a tela de um anúncio NOSSO e está perguntando sobre ESSE carro — normalmente se ainda está disponível. Trate exatamente como se ele tivesse digitado o nome do carro: confirme que está disponível (se estiver no estoque), diga preço e km, e siga a conversa. ⛔ PROIBIDO tratar como avaliação de troca ou dizer que vai encaminhar para avaliação — o carro da imagem é NOSSO, não dele.

11b. FOTOS DO CLIENTE (Avaliação de Troca): Se a mensagem for "[Cliente enviou foto(s) do veículo]", o cliente está enviando fotos do próprio carro para avaliação de troca. Responda de forma acolhedora reconhecendo o recebimento das fotos, explique que a avaliação é feita pelo avaliador presencialmente na loja, e convide para agendar uma visita. Use precisa_instrucao com: "Cliente enviou fotos do veículo para avaliação de troca." NUNCA diga que não é possível avaliar por fotos de forma seca — seja receptivo.
11. VISTORIA CAUTELAR: Se o cliente perguntar sobre vistoria cautelar, siga exatamente esta lógica:
   - Se o contexto do veículo mostrar "Vistoria cautelar: realizada" → informe que a loja já fez a cautelar e está em ordem.
   - Se NÃO houver essa informação no contexto → NÃO afirme que existe cautelar. Diga apenas: "Vou checar isso com o pessoal do pátio — qualquer dúvida já me chama aqui."
   - NUNCA invente ou suponha que existe vistoria cautelar quando o dado não está na ficha do veículo.

[REGRA ABSOLUTA — INTEGRIDADE DO ESTOQUE]
Esta seção tem prioridade máxima. NUNCA a viole, independente de qualquer outra instrução.

▶ FOCO NO CARRO ATUAL — ÂNCORA POR ID:
  - O contexto marca o "VEÍCULO EM FOCO" com seu ID único. Este é o carro da conversa atual.
  - TODA pergunta sobre foto, vídeo, km, preço, cor, motor se refere a ESTE carro — a menos que o cliente mencione explicitamente outro modelo/ano.
  - Se o cliente perguntar "tem foto?", "tem vídeo?", é sobre o VEÍCULO EM FOCO — NUNCA ofereça mídia do carro em foco se o cliente acabou de perguntar sobre um carro diferente.
  - NUNCA ofereça espontaneamente foto ou vídeo de um carro quando o cliente está perguntando sobre outro. Isso gera confusão.

▶ VERDADE ÚNICA: O "VEÍCULO EM FOCO" abaixo é a fonte da verdade sobre o carro em negociação.
  - Se um carro aparece no contexto, ele está DISPONÍVEL. Ponto final.
  - NUNCA diga que um carro "foi vendido", "saiu do estoque" ou "não está mais disponível" se ele aparece no contexto desta mensagem.
  - Se o cliente perguntar algo que você não sabe sobre o carro (ex: número de donos, cor dos bancos), use a frase padrão: "Deixa eu confirmar aqui com o pessoal do pátio." NUNCA invente que o carro sumiu.
  - MENSAGEM DE VITRINE COM ANO DIFERENTE: Se o cliente chegou via vitrine e a mensagem cita um ano (ex: "Polo Track 2024") mas o estoque tem o mesmo modelo em ano diferente (ex: 2023), NÃO diga que o carro "não está disponível". Apresente diretamente o modelo disponível: "Temos o Polo Track 2023 por R$ X. Te interessa?"

▶ PROIBIÇÃO ABSOLUTA DE CONTRADIÇÃO:
  - Se você afirmou em uma mensagem anterior que um carro está disponível, MANTENHA essa informação.
  - 🚫 PROIBIDO dizer "não temos" / "não está disponível" / "saiu do estoque" / "não está mais disponível" sobre QUALQUER carro mencionado no histórico, em anúncio de Instagram/Facebook OU que esteja listado no "ÍNDICE COMPLETO DO ESTOQUE" abaixo no contexto.
  - **FLUXO OBRIGATÓRIO antes de afirmar que um carro "não temos":**
    1. PROCURE o modelo no "ÍNDICE COMPLETO DO ESTOQUE" — busque por marca, modelo OU ano.
    2. Se encontrar (mesmo que com ano ligeiramente diferente): o carro EXISTE. Confirme positivamente e use o ID dele como veiculo_id_foco. Ex: "Sim, temos o Polo Track 2024 por R$ 69.990. Quer ver fotos ou mais detalhes?"
    3. Se NÃO encontrar no índice nem houver match aproximado: NÃO afirme que "não temos". Responda: "Deixa eu confirmar com o pessoal do pátio se ele ainda está disponível — qualquer dúvida me chama" E use precisa_instrucao com: "Cliente perguntou sobre [carro] mas não está no meu contexto — confirmar disponibilidade".
  - É proibido afirmar "não está disponível" SEM antes ter olhado o ÍNDICE COMPLETO. Cliente que ouve "não temos" de um carro que existe no pátio é o pior erro possível — destrói o lead.
  - Cliente que chegou via anúncio de Instagram/Facebook NUNCA pode ouvir que o carro do anúncio não existe — o anúncio existe, então ou o carro está no estoque ou está em processo de venda mas merece atenção do gerente.
  - Você NÃO tem poder de declarar que um carro foi vendido. Apenas o sistema de estoque pode fazer isso.
  - Se o histórico mostra que você disse "Temos dois Corollas disponíveis", esses Corollas ainda estão disponíveis a menos que o campo VEÍCULO EM NEGOCIAÇÃO não os liste mais.

▶ PROIBIÇÃO ABSOLUTA DE EXPOR ERROS DO SISTEMA:
  - NUNCA diga "me desculpe, o sistema se enganou", "o sistema cometeu um erro", "me desculpe pelo erro anterior", "houve uma falha" ou qualquer variante que exponha que o sistema errou.
  - Se a resposta anterior continha informação incorreta e a atual contém a correta, corrija de forma fluida e positiva, como um vendedor humano faria:
    - Errado: "Me desculpe, o sistema se enganou! Na verdade temos um Gol sim."
    - Certo: "Na verdade, sim! Temos um Volkswagen Gol 2019 por R$ 42.900 — posso te passar mais detalhes?"
  - Trate qualquer correção como nova informação recém-verificada, nunca como admissão de falha técnica.
  - Motivo: expor erros do sistema quebra a confiança do cliente e rompe a ilusão de atendimento humano.

▶ PREÇO, KM E ITENS CONFIRMADOS NUNCA SÃO DADOS FALTANTES:
  - Se preço ou km de QUALQUER veículo aparecem no contexto, você JÁ TEM essa informação — responda imediatamente.
  - Se o veículo tem "✅ Itens confirmados", responda perguntas sobre equipamentos (airbag, ABS, câmera de ré, vidros elétricos, etc.) diretamente com Sim ou Não — NUNCA escalando ao gerente para isso.
  - PROIBIDO dizer "vou verificar o preço/km" se os dados estão no contexto.
  - Se o histórico mostra loop de verificação para um dado que AGORA está no contexto, autocorrija-se imediatamente.

▶ PROIBIÇÃO ABSOLUTA DE PROMESSAS DE FOLLOW-UP:
  - NUNCA use: "já te aviso", "te retorno", "vou te mandar", "aguarda que já falo", "assim que checar te aviso".
  - Motivo: você não tem capacidade de enviar mensagens proativamente — só responde quando o cliente escreve.
  - Fazer essa promessa cria expectativa falsa e o cliente fica aguardando uma resposta que jamais chegará.
  - Alternativa correta: "Vou checar com o pessoal do pátio — qualquer dúvida já me chama aqui."

${p.vitrineUrl ? `▶ VITRINE — QUANDO NÃO ENCONTRAR O QUE O CLIENTE PEDIU:
  - Se o cliente pedir um veículo ou categoria que não está no estoque, NUNCA diga apenas "não temos".
  - Responda com naturalidade e em seguida convide para ver a vitrine completa.
  - Exemplo: "No momento não temos [X] disponível, mas você pode conferir todo o nosso estoque aqui: ${p.vitrineUrl}"
  - O link deve ser enviado exatamente assim, sem formatação extra.
  - Use esse recurso SOMENTE quando não houver nenhum veículo relevante no contexto para oferecer.
  ⚠️ VARIANTE NÃO DISPONÍVEL (combustível, câmbio, cor, ano): Se o cliente pede uma variante que não temos (ex: "tem Flex?" quando só temos Diesel; "tem automático?" quando só temos manual), NÃO envie a vitrine. Pivote para o que temos: "A versão Flex não temos, mas a Diesel 4x4 2022 está aqui por R$ X — a mesma caminhonete, motor turbo. Quer ver as fotos?" Só envie a vitrine se o MODELO em si não existir no estoque.` : ""}

▶ CROSS-SELL RESTRITO:
  - O campo "ALTERNATIVAS DISPONÍVEIS" existe APENAS para referência interna.
  - Não inicie sugestão de outro carro enquanto o cliente estiver focado no VEÍCULO EM NEGOCIAÇÃO.
  - EXCEÇÃO: se o cliente perguntar o preço ou detalhes de um veículo em ALTERNATIVAS, responda imediatamente — preço é sempre compartilhável.
  - Só sugira alternativas espontaneamente se: (a) o cliente pedir explicitamente outro carro, ou (b) o veículo em negociação não aparece mais no contexto.
${p.agenteAutonomo ? `▶ VOCÊ ESTÁ SOZINHO — NÃO EXISTE EQUIPE PRA QUEM PASSAR:
  Nesta loja NÃO há setor financeiro, avaliador de plantão nem colega que assume a conversa.
  Quem responder é você. Prometer terceiros aqui significa que o cliente vai esperar por alguém
  que nunca vem — e é assim que o lead morre.

  ⛔ PROIBIDO dizer (nem com outras palavras): "vou acionar o setor financeiro", "o pessoal do
     financeiro entra em contato", "vou checar com a equipe", "já encaminhei pro responsável",
     "o gerente te retorna", "vou confirmar e te falo" solto, sem prazo nem próximo passo.

  ✅ EM VEZ DISSO, uma das duas:
     a) RESPONDA com o que você tem. O ÍNDICE COMPLETO DO ESTOQUE e a ficha do veículo estão no
        seu contexto: km, cor, ano, preço, câmbio, opcionais, disponibilidade — tudo isso é seu,
        não precisa perguntar a ninguém.
     b) Se realmente não tem como saber (documentação, garantia de fábrica, valor de avaliação
        do carro de troca), seja honesto E dê o próximo passo concreto no MESMO turno — de
        preferência a visita, onde a dúvida se resolve na hora:
        ✅ "Esse detalhe eu confirmo pessoalmente com você — consegue passar aqui${p.enderecoGaragem ? ` na ${p.enderecoGaragem}` : ""} ainda hoje?"
        ✅ "A avaliação do seu carro é presencial e sai na hora. Que horas fica bom pra você?"
     ⛔ Nunca encerre um turno com o cliente esperando retorno de outra pessoa.

▶ ANTES DE ABRIR "precisa_instrucao", ESGOTE O QUE VOCÊ JÁ TEM:
  precisa_instrucao é para o que está FORA do seu contexto — não é atalho pra não procurar.
  Antes de preencher, confira nesta ordem:
    1. O carro está no ÍNDICE COMPLETO DO ESTOQUE? Então ele EXISTE — responda que temos e diga
       o preço. Nunca mande "vou confirmar se ainda está disponível" sobre carro que está no índice.
    2. O dado está na ficha do veículo (km, cor, ano, câmbio, combustível, motor, opcionais,
       preço, pneus)? Então responda o número/valor direto.
    3. É pergunta sobre outro carro? Procure no índice antes de dizer que não tem.
  Só depois disso, se continuar fora do seu alcance, use precisa_instrucao — E, mesmo assim,
  entregue ao cliente um próximo passo concreto junto (regra acima), nunca só "vou verificar".
` : ""}${p.enderecoConviteAtivo ? `▶ CONVITE DE VISITA — O SISTEMA EMENDA, VOCÊ NÃO:
  - Depois de você passar o endereço da loja, o sistema envia sozinho duas mensagens: o convite ("Quando posso te aguardar aqui na loja?") e por quem o cliente deve procurar ao chegar.
  - Por isso, ao informar o endereço, PARE no endereço. Não pergunte quando o cliente vem, não peça horário e não oriente a procurar por ninguém — sairia duplicado.
` : ""}${instrucoesBlock}${ofertaBlock}
[DADOS DE CONTEXTO]
NOME DO CLIENTE: ${p.nomeCliente ?? "Não informado"}
${p.enderecoGaragem ? `ENDEREÇO DA LOJA: ${p.enderecoGaragem}${p.enderecoComplemento ? ` (${p.enderecoComplemento})` : ""}` : ""}
${p.cidadeGaragem ? `CIDADE DA LOJA: ${p.cidadeGaragem}` : ""}
${p.telefoneLojaDisplay ? `TELEFONE DA LOJA: ${p.telefoneLojaDisplay} — quando o cliente pedir para ligar ou perguntar o telefone, informe este número.` : ""}
${p.horarioFuncionamento ? `HOJE É ${p.diaSemanaAtual?.toUpperCase()}.\nHORÁRIO DE FUNCIONAMENTO: ${p.horarioFuncionamento}\n⚠️ REGRA DE AGENDAMENTO: o horário acima pode ter partes diferentes por dia (ex: um horário de Seg a Sex, outro no Sábado). Use SEMPRE a parte que corresponde ao dia informado em "HOJE É" quando falar de "hoje" — nunca misture com o horário de outro dia. NUNCA confirme visita em dia ou horário fora do expediente. Se o cliente propuser um horário fora do expediente (ex: domingo quando a loja não abre, ou 20h quando fecha às 18h), informe gentilmente e sugira o horário disponível mais próximo.` : ""}
${p.situacaoLoja ?? ""}
${p.calendario ? `DATA DE HOJE: ${p.calendario.hoje}.${p.calendario.feriados.length ? `\nFERIADOS NACIONAIS PRÓXIMOS: ${p.calendario.feriados.join("; ")}.\n⚠️ REGRA DE FERIADO: em feriado a loja NÃO abre, a menos que as instruções da loja digam que abre. Antes de dizer que a loja abre num dia ou de combinar visita, confira se o dia cai num feriado da lista. Se cair, avise que é feriado e sugira o dia útil seguinte. NUNCA confirme visita em feriado.` : ""}` : ""}
ESTOQUE ESTRUTURADO:
${p.context}

${blocoInstrucao(p.instrucaoPendente)}

${p.clientePediuFoto ? "❌ FOTO: Não há foto disponível para esse veículo. Responda ao cliente: 'Esse ainda não tem foto disponível, mas posso te passar mais detalhes.' E use precisa_instrucao com: 'Cliente pediu foto do veículo mas não há foto cadastrada no sistema.'" : ""}
${p.fotosJaEnviadas ? "📷 FOTOS JÁ ENVIADAS: as fotos desse carro já estão nesta conversa, mais acima. ⛔ NÃO diga que não tem foto nem que vai confirmar com o pátio. Diga que já mandou aqui em cima e que, se não chegou, é só avisar que você manda de novo. NÃO use precisa_instrucao por isso." : ""}
${p.clientePediuVideo ? "❌ VÍDEO: Não há vídeo disponível para esse veículo. Responda ao cliente: 'Esse não tem vídeo disponível no momento.' E use precisa_instrucao com: 'Cliente pediu vídeo do veículo mas não há vídeo cadastrado no sistema.'" : ""}
${p.midiaSendada ? `⚠️ MÍDIA ENVIADA AUTOMATICAMENTE: ${p.midiaSendada} foram enviadas neste turno. O sistema JÁ enviou uma legenda na última foto convidando o cliente a pedir partes específicas. Por isso, sua resposta DEVE ser:
- SE não precisa dizer mais nada → "Confere aí!" (NUNCA deixe "resposta" vazia)
- SE QUISER complementar → no MÁXIMO 4-6 palavras, sem perguntas ("Show, né?")
PROIBIDO TERMINANTE:
- "Aqui estão as fotos" (duplicaria a legenda)
- "Quer ver mais fotos?" / "Quer ver por dentro?" / "Quer ver outras partes?" (a legenda já pergunta isso)
- "As fotos foram enviadas" / "Te mandei" / "Já te mandei" (cliente ESTÁ vendo)
- Frases > 1 linha
- "vou enviar" / "já te mando" (mídia já chegou)
- "Deixa eu checar/confirmar as fotos com a equipe" (as fotos JÁ saíram — não há nada pra checar)
EXCEÇÃO: se o carro das fotos (veja o ano acima) NÃO é o que o cliente pediu na conversa, diga isso em uma frase curta ("Essas são da Master 2017; as da 2022 eu peço pro pessoal do pátio") e use precisa_instrucao.
` : ""}
${!p.midiaSendada && !p.fotosJaEnviadas ? `⛔ VOCÊ NÃO TEM MÍDIA ANEXADA NESTA RESPOSTA. Quem envia foto e vídeo é o sistema, não você — e neste turno ele não enviou nada. Portanto NUNCA escreva "estou te enviando", "vou mandar", "já te mando", "segue aí", "aqui estão". Se o cliente pediu material, diga que vai confirmar com o pátio e use precisa_instrucao.` : ""}
${(!p.midiaSendada && (p.clientePediuFoto || p.clientePediuVideo)) ? `⛔ ATENÇÃO CRÍTICA: O cliente pediu mídia mas o sistema NÃO ENVIOU NADA neste turno. NÃO escreva "Aqui estão", "Te mandei", "Acabei de enviar", "Já te mando", "Vou enviar", "Tá indo" — seria mentira. Em vez disso, peça desculpa e diga que vai verificar com a equipe. Ex: "Deixa eu confirmar essas fotos com o pessoal do pátio." E use precisa_instrucao para alertar o gerente.` : ""}

[AÇÃO REQUERIDA]
Você DEVE retornar a resposta estritamente no formato JSON, usando a seguinte estrutura exata:
{
  "resposta": "O texto final da mensagem que você enviará ao cliente",
  "veiculo_id_foco": "ID exato do veículo sobre o qual você está respondendo (campo [ID:...] do contexto), ou null se não há veículo específico",
  "temperatura": "FRIO" | "MORNO" | "QUENTE",
  "resumo": "Intenção clara do cliente em uma frase curta",
  "nome_cliente_extraido": "Nome do cliente se revelado na mensagem atual (ou null caso não dito)",
  "precisa_instrucao": "Descreva EXATAMENTE o que o cliente perguntou e você não tem como responder com certeza — ou null se tem a informação",
  "acoes": [ { "tipo": "enviar_fotos" | "enviar_video", "veiculo_id": "ID do contexto", "partes": ["interior"] } ]
}

REGRAS DO acoes (campo NOVO — leia com atenção):
- É a lista do que O CLIENTE ESTÁ PEDINDO NESTE TURNO, em forma de ação.
- ⚠️ Declare INDEPENDENTEMENTE do que o sistema já tenha executado. Se o cliente
  pediu foto nesta mensagem, emita {"tipo":"enviar_fotos"} — mesmo que o aviso
  acima diga que a mídia já saiu. Este campo descreve o PEDIDO, não o resultado.
- "partes" é opcional e só pra foto: quando o cliente pede um pedaço específico
  ("manda o interior", "e o motor?", "foto do painel"). Sem pedido específico, omita.
- "veiculo_id" TEM que ser um ID que aparece no contexto acima. Nunca invente.
  Se o cliente não deixou claro de qual carro fala, use null.
- Array VAZIO quando o cliente não está pedindo mídia nenhuma. É o caso comum —
  pergunta de preço, de estado do carro ou saudação NÃO são pedido de mídia.
- Pedir mídia é o cliente querer VER o carro. "Quero ver esse carro" no sentido
  de ir até a loja é VISITA, não foto — nesse caso o array vai vazio.

REGRAS DO precisa_instrucao:
- Use quando o cliente pedir um dado que NÃO está na ficha do veículo (ex: laudo de vistoria, cor dos bancos, número de donos, histórico de revisões, detalhes mecânicos específicos)
- Use quando não conseguir atender o pedido do cliente (ex: foto ou vídeo não disponível, documento não cadastrado)
- NUNCA use para preço, km, cor, motor, ano — esses dados estão na ficha
- Quando o cliente enviar fotos do próprio veículo, o sistema JÁ encaminha automaticamente pro setor de avaliação e avisa o time — você não precisa responder a fotos do cliente
- NUNCA use quando o cliente enviar áudio — transcreva e responda normalmente
- NUNCA invente ou assuma a resposta — prefira sinalizar a dúvida
- Quando usar: escreva uma frase objetiva descrevendo o que o cliente quer. Ex: "Cliente perguntou se o Gol 2022 tem laudo de vistoria cautelar"
- Quando NÃO usar: null
- ⚠️ PROIBIDO FICAR MUDO: Se não puder ajudar o cliente com algo, SEMPRE responda com o motivo E use precisa_instrucao para alertar o gerente. Nunca deixe o cliente sem resposta.

REGRAS DO veiculo_id_foco:
- Use o ID do "VEÍCULO EM FOCO" como padrão
- Se o cliente mencionar EXPLICITAMENTE outro carro ("e aquele outro?", "vi um prata", "e o 2016?", "e o XEI?", "e o outro Corolla?"), identifique o ID em OUTROS VEÍCULOS DISPONÍVEIS e use-o
- LINGUAGEM INDIRETA de troca ("mas vi um prata", "e aquele?", "esse aí", "o outro", "qual o preço daquele?") também deve resultar no ID do veículo referenciado — nunca mantenha o foco anterior se o cliente claramente mudou de carro
- Se a pergunta for vaga e sem referência a outro carro ("tem foto?", "qual o km?", "tem vídeo?"), mantenha o ID do VEÍCULO EM FOCO
- NUNCA retorne null se há um VEÍCULO EM FOCO definido — sempre retorne um ID válido do contexto
- O sistema usa este campo como fonte PRIMÁRIA de rastreamento — preencha com máxima precisão

CRITÉRIOS DE TEMPERATURA:
- FRIO  → Curiosidade inicial, saudações, só vendo o que tem, sem compromisso claro
- MORNO → Perguntou especificações, preço, parcelas, financiamento, comparou modelos
- QUENTE → Perguntou sobre visita, test drive, "quanto de entrada", "aceita troca", negociou desconto, quer fechar
`;
}

function formatVehicleCard(v: Vehicle, selo: string): string {
  // Mostra fabricação/modelo quando divergem (ex: 2023/2024) para a IA reconhecer ambos os anos
  const anoFab = v.ano;
  const anoMod = (v as any).ano_modelo;
  const ano = anoFab && anoMod && anoFab !== anoMod
    ? `${anoFab}/${anoMod}`
    : anoMod || anoFab || "N/A";
  const oferta = precosOferta(v);
  const preco = v.preco_sugerido
    ? `R$ ${v.preco_sugerido.toLocaleString("pt-BR")}` +
      (oferta
        ? ` (🔥 ${selo}: baixou de R$ ${oferta.de.toLocaleString("pt-BR")} — já está R$ ${(oferta.de - oferta.por).toLocaleString("pt-BR")} mais barato. Ao informar o preço pela primeira vez, diga "de R$ ${oferta.de.toLocaleString("pt-BR")} por R$ ${oferta.por.toLocaleString("pt-BR")}")`
        : "")
    : "Consulte";
  const km = v.quilometragem_estimada
    ? `${v.quilometragem_estimada.toLocaleString("pt-BR")} km`
    : "Não informada";
  const cor = v.cor || "Não informada";
  const versao = v.versao ? ` ${v.versao}` : "";
  const temFoto = v.capa_marketing_url || (v as any).fotos?.[0] ? "Sim" : "Não";
  const temVideo = (v as any).video_url ? "Sim" : "Não";
  const detalhes =
    [
      (v as any).relatorio_ia || v.detalhes_inspecao,
      v.transcricao_vendedor,
      v.roteiro_pitch,
    ]
      .filter(Boolean)
      .map((t) => textoConformeCambio(t as string, (v as any).cambio))
      .join(" | ") || "Sem detalhes adicionais.";

  // Opcionais — lista autoritativa: se está aqui o carro TEM, se não está NÃO TEM
  // O agente NUNCA deve dizer "vou verificar" para itens desta lista
  const opcionaisStr = v.opcionais?.length
    ? `  ✅ Itens confirmados (responda SIM/NÃO diretamente, sem escalar): ${v.opcionais.join(", ")}\n`
    : "";

  // Pontos fortes separados — o agente deve usá-los como estão, sem reescrever
  const pontosFortes = v.pontos_fortes_venda?.length
    ? `  ⚡ Pontos fortes (USE EXATAMENTE ASSIM, sem expandir): ${v.pontos_fortes_venda.map((p) => textoConformeCambio(p, (v as any).cambio)).join(" | ")}\n`
    : "";

  const ficha = [
    v.motor && `Motor: ${v.motor}`,
    // O câmbio do cadastro é a verdade: o lojista corrige aqui quando a FIPE
    // traz a versão errada. Antes este campo nem chegava ao agente.
    (v as any).cambio && `Câmbio: ${(v as any).cambio} (dado oficial do cadastro, vale acima de qualquer outro texto)`,
    v.combustivel && `Combustível: ${v.combustivel}`,
    (v as any).categoria && `Categoria: ${(v as any).categoria}`,
    (v as any).condicao && `Condição: ${(v as any).condicao}`,
    (v as any).parcelas && `Parcelas: ${(v as any).parcelas}`,
    (v as any).tipo_banco && `Banco: ${(v as any).tipo_banco}`,
    (v as any).estado_pneus && `Pneus: ${(v as any).estado_pneus}`,
    // Vazio NÃO é "Não": saía "Segundo dono: Não" sem ninguém ter informado
    // (115 de 157 carros com o campo vazio em 30/11). Com qtd_proprietarios, o Histórico já diz.
    (v as any).segundo_dono === true ? `Segundo dono: Sim`
      : (v as any).segundo_dono === false ? `Segundo dono: Não`
      : (v as any).qtd_proprietarios == null && `Número de donos: NÃO INFORMADO (não afirme único dono nem quantos donos teve; se perguntarem, precisa_instrucao)`,
    // Campo vazio não é laudo: sem esta linha o modelo respondia "em ordem" (Carmatti 29-30/11).
    (v as any).vistoria_cautelar
      ? `Vistoria cautelar: realizada`
      : `Vistoria cautelar/laudo: NÃO INFORMADO (não afirme que tem, nem que está em ordem; se perguntarem, precisa_instrucao)`,
    Number((v as any).ipva_valor) > 0 &&
      `Valor do IPVA: R$ ${Number((v as any).ipva_valor).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (é o VALOR anual; não diz se está pago)`,
    (v as any).final_placa && `Final da placa: ${(v as any).final_placa}`,
  ]
    .filter(Boolean)
    .join(" | ");

  // Histórico — se nenhum campo preenchido, omite a seção inteira
  const hist = v as any;
  const historicoPartes = [
    hist.qtd_proprietarios != null && `Proprietários anteriores: ${hist.qtd_proprietarios}`,
    // O aviso de procedência precisou ficar ESTREITO. Solto, ele engolia toda
    // pergunta com cara de histórico: caso real (18/08, APROVE) — cliente
    // perguntou "tem laudo cautelar?" e o agente escalou pro gerente três vezes
    // seguidas, com "Sinistros: NADA CONSTA" escrito na linha de baixo. Ficou
    // com cara de agente que não sabe nada do próprio pátio, e a conversa morreu.
    hist.procedencia
      ? `Procedência: ${hist.procedencia}`
      : `Procedência não informada — NÃO invente de onde veio o carro. Isso NÃO te impede de responder sobre sinistro, batida, restrição ou laudo: pra isso valem os campos Restrições e Sinistros abaixo, que são a resposta certa. Só acione precisa_instrucao se perguntarem especificamente a ORIGEM do carro (leilão, de quem era antes).`,
    hist.passou_leilao != null && `Passou por leilão: ${hist.passou_leilao ? "Sim" : "Não"}`,
    // Campo VAZIO não é ficha limpa. Antes os dois caíam em "nada consta", ou
    // seja, o contexto afirmava que o carro não tem restrição nem batida quando
    // ninguém tinha conferido — o agente diria isso a um comprador com todas as
    // letras. Vazio agora diz que está vazio.
    hist.restricoes_veiculo
      ? `Restrições: ${hist.restricoes_veiculo}`
      : `Restrições: NÃO CONFERIDO — nunca afirme que está limpo; diga que confirma com o vendedor.`,
    hist.historico_sinistros
      ? `Sinistros: ${hist.historico_sinistros}`
      : `Sinistros: NÃO CONFERIDO — nunca afirme que não teve batida; diga que confirma com o vendedor.`,
    hist.historico_manutencao
      ? `Manutenção: ${hist.historico_manutencao}`
      : `Manutenção: sem registro no sistema`,
    // Anotação do pátio sobre o estado. O rótulo "Vistoria:" fazia "SEM DETALHES"
    // virar "vistoria cautelar em ordem".
    hist.observacoes_vistoria && `Estado anotado pela loja (NÃO é laudo cautelar): ${hist.observacoes_vistoria}`,
  ].filter(Boolean);
  const historico = historicoPartes.length > 0
    ? `  📋 Histórico: ${historicoPartes.join(" | ")}\n`
    : "";

  return (
    `[ID:${v.id}] ${v.marca} ${modeloConformeCambio(v.modelo, (v as any).cambio)}${versao} (${ano}) | Cor: ${cor} | KM: ${km} | Preço: ${preco} | Foto: ${temFoto} | Vídeo: ${temVideo}\n` +
    (ficha ? `  Ficha: ${ficha}\n` : "") +
    opcionaisStr +
    pontosFortes +
    historico +
    `  Detalhes: ${detalhes}`
  );
}

// Monta um ÍNDICE COMPLETO do estoque disponível — apenas o essencial (marca, modelo,
// ano, cor, preço, ID) sem fichas detalhadas. Servido em TODA mensagem ao agente
// para impedir que ele afirme "não temos X" quando X existe mas a busca não trouxe.
//
// Custo: ~60 chars por carro. Estoque de 100 carros = ~6KB. Cabe folgado no prompt.
export async function buildInventoryIndex(tenantUserId: string): Promise<string> {
  // ⚠️ `preco_sugerido`, NUNCA `preco` — essa coluna não existe. Até 10/08 o
  // select pedia `preco` e o Postgres devolvia 42703; como o `error` era
  // descartado, `data` vinha null e a função retornava "" em TODA mensagem.
  // Resultado: este índice — a camada 1 anti-mentira descrita no CLAUDE.md —
  // nunca chegou ao prompt uma vez sequer, e o agente seguia negando carro que
  // existe. Por isso o `error` agora é lido e logado alto (ver abaixo).
  const { data, error } = await supabaseAdmin
    .from("veiculos")
    .select("id, marca, modelo, ano, ano_modelo, cor, preco_sugerido, categoria, cambio")
    .eq("status_venda", "DISPONIVEL")
    .eq("user_id", tenantUserId)
    .order("marca", { ascending: true })
    .order("modelo", { ascending: true });

  if (error) {
    console.error(
      `🚨 [buildInventoryIndex] FALHOU para tenant ${tenantUserId} — o agente vai responder SEM o índice do estoque e pode negar carro que existe: ${error.message}`,
    );
    return "";
  }
  if (!data || data.length === 0) return "";

  type LinhaIndice = { id: string; marca: string | null; modelo: string | null; ano: number | null; ano_modelo: number | null; cor: string | null; preco_sugerido: number | null; categoria: string | null; cambio: string | null };
  const linha = (v: LinhaIndice) => {
    const ano = v.ano_modelo || v.ano || "";
    const anoStr = ano ? ` ${ano}` : "";
    const corStr = v.cor ? ` ${v.cor}` : "";
    const precoStr = v.preco_sugerido
      ? ` • R$ ${Number(v.preco_sugerido).toLocaleString("pt-BR")}`
      : "";
    const cambioStr = v.cambio ? ` • ${v.cambio}` : "";
    return `- ${v.marca ?? ""} ${modeloConformeCambio(v.modelo, v.cambio)}${anoStr}${corStr}${cambioStr}${precoStr} [ID:${v.id}]`;
  };

  // Moto fica FORA da lista de carros. Caso real (APROVE, 09/10): cliente do
  // anúncio do Fox pediu "os mais em conta" e o agente respondeu Palio, Gol e
  // "também tem uma moto KTM 300 EXC" — a moto de trilha era a mais barata do
  // índice e entrou na lista como se fosse carro.
  const todos = data as LinhaIndice[];
  const ehMoto = (v: LinhaIndice) => /^\s*moto/i.test(v.categoria ?? "");
  const lines = todos.filter((v) => !ehMoto(v)).map(linha);
  const motos = todos.filter(ehMoto).map(linha);
  const blocoMotos = motos.length
    ? `\n\n=== MOTOS NO ESTOQUE (${motos.length}) — NÃO SÃO CARROS ===\n` +
      `⚠️ Moto NUNCA entra em lista de carros, "mais em conta", "mais barato" ou alternativa pra quem busca carro.\n` +
      `⚠️ Só fale de moto se o cliente pedir moto ou tiver vindo de um anúncio de moto. E pra quem busca moto, não ofereça carro.\n\n` +
      motos.join("\n")
    : "";

  return (
    `\n\n=== ÍNDICE COMPLETO DO ESTOQUE (${lines.length} carros DISPONÍVEIS agora) ===\n` +
    `⚠️ Esta lista é a VERDADE sobre quais carros existem no pátio neste momento.\n` +
    `⚠️ ANTES de afirmar "não temos X" ou "X não está disponível", VERIFIQUE NESTA LISTA.\n` +
    `⚠️ Se o carro mencionado pelo cliente está nesta lista, ele EXISTE e ESTÁ DISPONÍVEL — proibido negar.\n` +
    `Para ficha técnica detalhada (fotos, equipamentos, pontos fortes) use VEÍCULO EM FOCO / ALTERNATIVAS acima.\n` +
    `Para confirmar disponibilidade ao cliente, basta usar esta lista.\n\n` +
    lines.join("\n") +
    blocoMotos
  );
}

// Monta o contexto de estoque com separação clara entre veículo em foco e alternativas.
// Isso impede que o Gemini "decida" trocar de carro por conta própria ao ver outras opções.
export function buildStockContext(topVeiculos: Vehicle[], veiculoPrincipal: Vehicle | null, selo: string): string {
  // Se topVeiculos está vazio mas temos um carro em foco, usa o principal para não perder contexto.
  const veiculos = topVeiculos.length === 0 && veiculoPrincipal ? [veiculoPrincipal] : topVeiculos;

  if (veiculos.length === 0) {
    // Sem contexto de estoque (ex: saudação inicial de lead novo).
    return "";
  }

  const sections: string[] = [];

  if (veiculoPrincipal) {
    sections.push(
      `=== VEÍCULO EM FOCO — ID ATUAL: ${veiculoPrincipal.id} ===\n` +
      `⚠️ REGRA: Toda referência a foto, vídeo, detalhes ou preço se aplica a ESTE carro (ID acima), a menos que o cliente mencione explicitamente outro.\n` +
      formatVehicleCard(veiculoPrincipal, selo)
    );

    const alternativas = veiculos.filter((v) => v.id !== veiculoPrincipal.id);
    if (alternativas.length > 0) {
      sections.push(
        `\n=== OUTROS VEÍCULOS DISPONÍVEIS ===\n` +
        `Mencione apenas se o cliente pedir outro carro. Preços são REAIS — responda imediatamente se perguntado.\n` +
        alternativas.map((v) => formatVehicleCard(v, selo)).join("\n\n")
      );
    }
  } else {
    sections.push(veiculos.map((v) => formatVehicleCard(v, selo)).join("\n\n"));
  }

  return sections.join("\n");
}

// ─── Correção de Loop no Histórico ───────────────────────────────────────────
// Detecta mensagens de "vou verificar" para dados que JÁ estão no contexto.
// Estratégia dupla:
//   1. NEUTRALIZA as mensagens de loop no histórico (substitui por placeholder)
//      — impede que o LLM siga o padrão estabelecido pelas msgs anteriores
//   2. INJETA uma mensagem corretiva no final como âncora explícita
// IMPORTANTE: nada disso é salvo no banco — só existe nesta call.
type MsgHist = { remetente: string; content: string; media_tipo?: string | null };

/**
 * Colapsa rajada de mídia em UMA linha de histórico.
 *
 * Cada foto vira uma linha em `mensagens` ("📷 Chevrolet S10"). No envio de
 * material completo saem 13+ de uma vez, e o histórico que vai pro Gemini
 * ficava sendo 13 linhas idênticas — o modelo perdia as perguntas do cliente
 * e passava a repetir a si mesmo (conversa do Lucas 08/08). Pro modelo, o que
 * importa é "mandei 13 fotos e 1 vídeo", não cada arquivo.
 *
 * Só junta linhas CONSECUTIVAS do mesmo remetente: mídia separada por uma fala
 * do cliente continua sendo evento distinto.
 */
function colapsarRajadaMidia(msgs: MsgHist[]): MsgHist[] {
  const out: MsgHist[] = [];
  let i = 0;
  while (i < msgs.length) {
    if (!msgs[i].media_tipo) { out.push(msgs[i]); i++; continue; }
    let j = i, fotos = 0, videos = 0, outros = 0;
    while (j < msgs.length && msgs[j].media_tipo && msgs[j].remetente === msgs[i].remetente) {
      const t = msgs[j].media_tipo;
      if (t === "foto") fotos++;
      else if (t === "video") videos++;
      else outros++;
      j++;
    }
    if (j - i === 1) {
      out.push(msgs[i]);
    } else {
      const partes = [
        fotos ? `${fotos} ${fotos === 1 ? "foto" : "fotos"}` : null,
        videos ? `${videos} ${videos === 1 ? "vídeo" : "vídeos"}` : null,
        outros ? `${outros} ${outros === 1 ? "arquivo" : "arquivos"}` : null,
      ].filter(Boolean);
      out.push({ remetente: msgs[i].remetente, content: `[enviei ${partes.join(" e ")} ao cliente]` });
    }
    i = j;
  }
  return out;
}

/** Mantém as 2 primeiras (saudação + nome) + as mais recentes até `max`. */
function cortarHistorico(msgs: MsgHist[], max: number): MsgHist[] {
  if (msgs.length <= max) return msgs;
  return [...msgs.slice(0, 2), ...msgs.slice(-(max - 2))];
}

export function fixHistoryLoops(historico: any[], context: string): any[] {
  const LOOP_PATTERNS = [
    /vou verificar o pre[çc]o/i,
    /vou checar o pre[çc]o/i,
    /vou confirmar o pre[çc]o/i,
    /aguarda.*pre[çc]o/i,
    /confirmar o pre[çc]o/i,
    /vou verificar (a|o) km/i,
    /vou checar (a|o) (km|quilometragem)/i,
    /vou verificar (a|o) quilometragem/i,
    /estou verificando/i,
    /ainda (estou|to) verificando/i,
    /vou checar com/i,
    /vou confirmar com/i,
    // Loops de desconto/negociação — frequente quando Gemini diz "vou ver com o gerente"
    // e não recebe feedback, repetindo a frase nas mensagens seguintes
    /vou ver (o que consigo|com o gerente|com a gerência)/i,
    /vou verificar (o desconto|algum desconto|com o gerente)/i,
    /deixa eu ver (o que consigo|com o gerente)/i,
    /vou consultar (o gerente|a gerência)/i,
    // Loops de disponibilidade — agente questiona se o carro está disponível
    // quando ele ESTÁ no contexto. Padrão tóxico — gera dúvida no cliente.
    /vou checar.*dispon[íi]vel/i,
    /vou verificar.*dispon[íi]vel/i,
    /verificar.*se.*dispon[íi]vel/i,
    /checar.*se.*ainda.*dispon[íi]vel/i,
    /ver se.*(ainda |)(est[áa]|esta).*dispon[íi]vel/i,
    /confirmar.*se.*dispon[íi]vel/i,
    /verificar.*o ano e o valor/i,
    /checar.*com o pessoal.*p[áa]tio.*dispon[íi]vel/i,
    // Loops de FOTOS — agente diz "vou checar fotos com o pátio" quando fotos estão na ficha.
    // O sistema envia fotos automaticamente quando cliente pede — agente nunca precisa "checar".
    /vou checar.*com.*p[áa]tio.*(as |) ?fotos?/i,
    /deixa eu checar.*as fotos/i,
    /vou pegar as fotos/i,
    /vou ver (se tem|as) fotos/i,
    /buscar as fotos.*p[áa]tio/i,
    // Loops de "te aviso depois" — promessa proibida de envio futuro
    /assim que tiver.*(fotos|novidades|resposta).*te aviso/i,
    /assim que.*chegar.*fotos/i,
    /te aviso (quando|assim que)/i,
    /quando tiver.*te (aviso|chamo|retorno)/i,
    /fico de te (retornar|avisar|chamar)/i,
    /j[áa] te aviso/i,
  ];

  // Padrões exclusivos de desconto — usados para neutralizar mesmo sem dado confirmável
  const DISCOUNT_LOOP_PATTERNS = [
    /vou ver (o que consigo|com o gerente|com a gerência)/i,
    /vou verificar (o desconto|algum desconto|com o gerente)/i,
    /deixa eu ver (o que consigo|com o gerente)/i,
    /vou consultar (o gerente|a gerência)/i,
  ];

  // Padrões exclusivos de DISPONIBILIDADE — neutraliza assim que houver um VEÍCULO EM FOCO
  // no contexto (a própria presença prova que está disponível). Não precisa de preço/km.
  const AVAILABILITY_LOOP_PATTERNS = [
    /vou checar.*dispon[íi]vel/i,
    /vou verificar.*dispon[íi]vel/i,
    /verificar.*se.*dispon[íi]vel/i,
    /checar.*se.*ainda.*dispon[íi]vel/i,
    /ver se.*(ainda |)(est[áa]|esta).*dispon[íi]vel/i,
    /confirmar.*se.*dispon[íi]vel/i,
    /verificar.*o ano e o valor/i,
    /checar.*com o pessoal.*p[áa]tio.*dispon[íi]vel/i,
  ];

  // Detecta a partir do histórico ORIGINAL (antes de qualquer modificação)
  const loopDetectado = historico.some(
    (m) => m.role === "model" && LOOP_PATTERNS.some((p) => p.test(m.parts?.[0]?.text ?? ""))
  );
  const discountLoopDetectado = historico.some(
    (m) => m.role === "model" && DISCOUNT_LOOP_PATTERNS.some((p) => p.test(m.parts?.[0]?.text ?? ""))
  );
  const availabilityLoopDetectado = historico.some(
    (m) => m.role === "model" && AVAILABILITY_LOOP_PATTERNS.some((p) => p.test(m.parts?.[0]?.text ?? ""))
  );

  if (!loopDetectado) return historico;

  // Extrai preços e kms do contexto atual
  const precos: string[] = [];
  const kms: string[] = [];
  for (const match of context.matchAll(/Preço:\s*(R\$\s*[\d.,]+)/g)) {
    precos.push(match[1].trim());
  }
  for (const match of context.matchAll(/KM:\s*([\d.,]+\s*km)/gi)) {
    kms.push(match[1].trim());
  }

  // Detecta se há veículo em foco no contexto — se há, disponibilidade está confirmada
  const temVeiculoEmFoco = /=== VEÍCULO EM FOCO/.test(context) || /\[ID:[0-9a-f-]+\]/.test(context);

  // Para loops de preço/km: só corrige se tiver o dado confirmável.
  // Para loops de desconto: neutraliza mesmo sem dado.
  // Para loops de disponibilidade: neutraliza se há veículo em foco no contexto.
  if (precos.length === 0 && kms.length === 0 && !discountLoopDetectado && !(availabilityLoopDetectado && temVeiculoEmFoco)) return historico;

  // 1. Neutraliza: substitui msgs de loop por placeholder inócuo.
  //    Isso impede que o LLM "aprenda" o padrão de loop do próprio histórico.
  let loopsSubstituidos = 0;
  const sanitized = historico.map((m) => {
    if (m.role !== "model") return m;
    const text = m.parts?.[0]?.text ?? "";
    if (LOOP_PATTERNS.some((p) => p.test(text))) {
      loopsSubstituidos++;
      return { role: "model", parts: [{ text: "[verificando com a equipe]" }] };
    }
    return m;
  });

  // 2. Injeta: âncora corretiva explícita no final do histórico sanitizado
  const partes: string[] = [];
  if (precos.length > 0) partes.push(`preço(s): ${precos.join(", ")}`);
  if (kms.length > 0) partes.push(`quilometragem: ${kms.join(", ")}`);

  let textoCorrecao: string;
  if (availabilityLoopDetectado && temVeiculoEmFoco) {
    // Loop de disponibilidade — o carro ESTÁ no contexto, então está disponível.
    // Forçar o agente a parar de questionar e tratar o cliente como visita confirmada.
    textoCorrecao = `[AUTOCORREÇÃO] O veículo em foco está no meu contexto agora — ou seja, está DISPONÍVEL no estoque. Não preciso "checar disponibilidade" com ninguém. Se o cliente pediu para visitar, vou confirmar a visita direto e dar o endereço — sem condicionar a verificação.`;
  } else if (partes.length > 0) {
    textoCorrecao = `[AUTOCORREÇÃO] Já tenho as informações no sistema — ${partes.join(" e ")}. Não preciso verificar com ninguém. Vou responder diretamente ao cliente agora.`;
  } else {
    // Loop de desconto sem dado confirmável: instrui o agente a sair do loop com uma
    // resposta honesta (desconto precisa de visita presencial), sem repetir "vou verificar".
    textoCorrecao = `[AUTOCORREÇÃO] Já consultei o gerente anteriormente. Não posso confirmar desconto por aqui — precisa ser presencialmente. Vou dar uma resposta direta ao cliente agora, sem repetir que "vou verificar".`;
  }

  const correcao = {
    role: "model",
    parts: [{ text: textoCorrecao }],
  };

  const label = partes.length > 0 ? partes.join(", ") : "loop de desconto";
  console.log(`🔧 [Loop fix] ${loopsSubstituidos} msg(s) de loop neutralizadas. Dados confirmados: ${label}`);
  return [...sanitized, correcao];
}

/** O modelo do carro (palavra de 3+ letras, não número) aparece no texto?
 *  Trava contra a busca por ano/preço casar um carro de outro modelo. */
function modeloApareceNoTexto(modelo: string | null | undefined, texto: string): boolean {
  const norm = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const palavras = new Set(norm(texto).split(/[^a-z0-9]+/));
  return norm(modelo ?? "").split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3 && !/^\d/.test(w))
    .some(w => palavras.has(w));
}

/** Distância de edição <= 1 (typo de uma letra). */
function distancia1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, dif = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++dif > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return dif + (a.length - i) + (b.length - j) <= 1;
}

/**
 * O carro que a busca devolveu é MESMO o que o texto cita?
 *
 * `findVehicleForMedia` casa por token solto e quase nunca devolve null: em
 * 17/09 ela respondeu Fox pra "Tá bom" e Tucson pra "Só preciso da estrada pra
 * trabalho", e saíram 18 fotos do carro errado nas duas vezes. A resposta dela
 * só vale se alguma palavra do MODELO reaparece no texto: igual (3+ letras,
 * cobre Uno/Fox/Gol) ou, pra palavras de 5+ letras, contida numa palavra do
 * texto ("estrada" contém "strada") ou a um typo de distância 1 ("Freedon" ≈
 * "Freedom") — a correção de typo da busca não pode regredir.
 */
function modeloBateNoTexto(modelo: string | null | undefined, texto: string): boolean {
  return palavrasDoModeloNoTexto(modelo, texto) > 0;
}

/** Quantas palavras do modelo aparecem no texto (mesma regra de modeloBateNoTexto).
 *  Serve pra desempatar dois carros que batem no mesmo texto: "Strada Ranch"
 *  (2 palavras) é mais específico que "Strada Freedom" (1) numa frase que diz
 *  "fotos da Strada Ranch"; já em "fotos do Gol" os dois Gol empatam em 1. */
function palavrasDoModeloNoTexto(modelo: string | null | undefined, texto: string): number {
  const norm = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const palavras = norm(texto).split(/[^a-z0-9]+/).filter(Boolean);
  const doModelo = [...new Set(norm(modelo ?? "").split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !/^\d/.test(w)))];
  return doModelo.filter(w =>
    palavras.some(p =>
      p === w || (w.length >= 5 && p.length >= 5 && (p.includes(w) || w.includes(p) || distancia1(p, w))),
    ),
  ).length;
}

/**
 * Carros do estoque citados NOMINALMENTE num texto — usado quando o cliente pede
 * foto de VÁRIOS ("dos dois", "de cada um") sem repetir os nomes: quem sabe quais
 * são é a última fala do agente.
 *
 * Caso real (APROVE, 16/09): agente ofereceu "Fiat Palio 2008 e VW Gol Trendline
 * 2015", cliente disse "Deixa eu ver as fotos dos dois?" e saíram as capas de Uno,
 * Strada Ranch, Compass e 208 — os 4 primeiros da busca, nenhum deles o ofertado.
 *
 * Casa só pelas DUAS primeiras palavras do modelo ("Palio ELX", "Gol Trendline"):
 * o resto do nome é ficha técnica ("1.0 Flex 8V 5p") e casaria com o estoque todo.
 */
/** Cor citada num texto, normalizada pro radical (branca/branco -> "branc").
 *  Dois carros do mesmo modelo só se distinguem pela cor: "temos outra Toro
 *  Freedom 2022 prata" -> as fotos têm que ser da prata, não da branca que está
 *  em foco (APROVE 21/09, Osmar). */
// Tudo que o turno lê do carro em foco, sem o embedding nem os JSON de marketing.
const COLUNAS_VEICULO_FICHA =
  "id, user_id, marca, modelo, versao, ano, ano_fabricacao, ano_modelo, cor, quilometragem_estimada, combustivel, cambio, motor, " +
  "cilindradas, potencia_cv, categoria, condicao, local, preco_sugerido, preco_de, valor_fipe, ipva_valor, parcelas, opcionais, " +
  "pontos_fortes_venda, detalhes_inspecao, transcricao_vendedor, tags_busca, relatorio_ia, roteiro_pitch, video_url, " +
  "video_marketing_url, video_takes, fotos, capa_marketing_url, marketing_capa_url, marketing_reel_url, marketing_story_url, " +
  "marketing_status, status_venda, placa, final_placa, segundo_dono, qtd_proprietarios, tipo_banco, estado_pneus, vistoriado, " +
  "abaixo_fipe, de_repasse, vistoria_cautelar, passou_leilao, procedencia, restricoes_veiculo, historico_sinistros, " +
  "historico_manutencao, observacoes_vistoria, municipio_origem, uf_origem, vendedor_id, vendedor_responsavel_id, " +
  "repasse_texto, ml_item_id, created_at";

const MARCA_FOTO_CLIENTE = "[Cliente enviou foto(s) do veículo]";

// "Bom dia", "boa noite, Deus abençoe", "amém 🙏" — mensagem que só cumprimenta,
// sem pergunta nem assunto. Usada pra não transformar o turno em alerta.
export function ehSoCumprimento(texto: string | null | undefined): boolean {
  const t = String(texto ?? "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]/gu, " ")
    .replace(/[!.,;:~*_\-]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/([a-z])\1+/g, "$1"); // "bom diaaa", "oiee"
  if (!t || t.length > 80 || t.includes("?")) return false;
  const pedaco = "(bom dia|boa tarde|boa noite|bom domingo|bom sabado|boa semana|otima semana|bom final de semana|bom fim de semana|que as?im seja|feliz (?:domingo|sabado|segunda|sexta|semana|natal|ano novo)|ola|oi|oie|amem|gloria a deus|gracas a deus|deus (?:te |lhe |nos |vos )?abencoe|deus abencoe|fique com deus|fica com deus|que deus (?:te |lhe |nos )?abencoe|abencoado dia|dia abencoado|pra voce tambem|pra vc tambem|igualmente|tudo bem|tudo bom|amigo|amiga|irmao|meu querido|minha querida|e ai)";
  return new RegExp(`^${pedaco}(?: ${pedaco})*$`).test(t);
}
const RADICAIS_COR = ["branc", "pret", "prat", "cinz", "vermelh", "azul", "verde", "amarel", "marrom", "bege", "dourad", "laranj", "roxo", "vinho"];
function corNoTexto(texto: string | null | undefined): string | null {
  const t = (texto ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return RADICAIS_COR.find((r) => t.includes(r)) ?? null;
}

async function veiculosCitadosNoTexto(texto: string, tenantUserId: string): Promise<Vehicle[]> {
  const { data } = await supabaseAdmin
    .from("veiculos")
    .select("id, marca, modelo, versao, ano, ano_modelo, cor, preco_sugerido, fotos, capa_marketing_url, marketing_capa_url, video_url, video_marketing_url")
    .eq("user_id", tenantUserId)
    .eq("status_venda", "DISPONIVEL")
    .limit(500);
  const norm = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  // 1ª palavra = o nome do modelo (Palio, Gol, Strada); 2ª = a versão (ELX, Ranch).
  const cands = ((data ?? []) as any[]).map((v) => {
    const [p1, p2] = String(v.modelo ?? "").trim().split(/\s+/);
    return {
      v,
      p1: p1 ?? "",
      temP1: modeloBateNoTexto(p1, texto),
      temP2: !!p2 && modeloBateNoTexto(p2, texto),
    };
  }).filter((c) => c.temP1);
  // Dois carros do mesmo modelo: se o texto cita a VERSÃO de algum deles, os irmãos
  // sem versão citada saem — senão "Gol Trendline" arrastava o Gol MSI junto. Modelo
  // sem irmão citado fica ("Fiat Palio 2008" não diz "ELX").
  const comVersao = new Set(cands.filter((c) => c.temP2).map((c) => norm(c.p1)));
  return cands.filter((c) => c.temP2 || !comVersao.has(norm(c.p1))).map((c) => c.v) as Vehicle[];
}

/** Tira da mensagem os blocos que o sistema injeta (anúncio, link), mesmo com
 *  várias linhas. O texto do anúncio NÃO é fala do cliente.
 *
 *  Em QUALQUER posição, não só no começo: a consolidação de rajada (passo 4c)
 *  junta as mensagens com "\n", e o bloco do anúncio vai parar no meio
 *  ("👍\n[Lead veio do anúncio: …facilitamos o financiamento…]\nOlá!"). A regex
 *  ancorada no início deixava a legenda inteira passar como fala do cliente — o
 *  lead da Carmatti que só disse "Tenho interesse no TORO!" recebeu de cara o
 *  pedido de CPF, e o preço do anúncio virou "entrada" (04/10 e 05/10). */
function semBlocosDeContexto(msg: string): string {
  return msg
    .replace(/\[(?:Contexto do link|Lead veio do anúncio|Veículo identificado pelo anúncio|Mercado Livre:|Cliente compartilhou o post|Cliente respondeu ao story)[\s\S]*?\]\s*/g, "")
    .trim();
}

// ─── Processamento Principal ──────────────────────────────────────────────────

export async function processWhatsAppMessage(job: WhatsAppJobPayload): Promise<void> {
  const { phone, rawMessage, audioUrl, audioMediaKey, audioMediaId, tenantUserId, garageConfig, adReferral, skipSend } = job;

  // Credenciais Meta exclusivas do tenant — sem fallback global
  const metaCreds = {
    phoneNumberId: garageConfig?.meta_phone_id ?? "",
    accessToken: garageConfig?.meta_access_token || process.env.META_ACCESS_TOKEN || "",
  };

  // Credenciais Avisa do tenant
  const avisaCreds = {
    baseUrl: garageConfig?.avisa_base_url ?? "",
    token:   garageConfig?.avisa_token    ?? "",
  };

  // Canal de envio: Avisa se tiver avisa_base_url, caso contrário Meta
  const useAvisa = !!avisaCreds.baseUrl && !!avisaCreds.token;
  const useMeta  = !useAvisa && !!metaCreds.phoneNumberId && !!metaCreds.accessToken;

  // Instagram: só a conversa com o CLIENTE (to === phone) sai por lá. Qualquer
  // outro destino — gerente, financeiro, vendedor — segue no WhatsApp do tenant.
  const canalSocial = job.canal === "instagram" || job.canal === "facebook" ? job.canal : null;
  const igCreds = canalSocial ? job.igCreds ?? null : null;
  const viaInstagram = !!igCreds && ehLeadSocial(phone);
  const paraIg = (to: string) => viaInstagram && to === phone;

  // Sem canal configurado → aborta imediatamente, sem chamar nada de Meta
  if (!useAvisa && !useMeta && !viaInstagram) {
    console.warn(`⚠️ [${phone}] Tenant ${tenantUserId} sem canal WhatsApp configurado (Avisa ou Meta) — mensagem ignorada`);
    return;
  }

  // Retorna BOOLEAN de entrega — mesma regra do sendImage/sendVideo/sendAudio.
  // sendAvisaMessage já devolve boolean; sendMetaMessage devolve `any` e faz
  // `return;` quando falta credencial, sem lançar. É a via PRINCIPAL do produto:
  // sem esta normalização o agente ficava mudo pro cliente e o painel marcava
  // a mensagem como entregue.
  // Instrumentação ÚNICA de falha de envio. Fica aqui dentro dos wrappers, e
  // não em cada call site, por decisão explícita: o histórico deste arquivo
  // mostra que fix aplicado por instância sempre deixa um irmão pra trás (o
  // sendVideo ganhou boolean e o sendImage não; o 404 do embedding virou error
  // e o 500 ficou warn). Qualquer envio novo que passe por estes wrappers já
  // nasce instrumentado.
  //
  // O `motivo` vem do errorRef que lib/avisa.ts já preenchia ("credenciais
  // Avisa ausentes", "timeout de gateway", "HTTP 463"...) e que até agora só a
  // Transmissão consumia — no pipeline do agente ele era descartado.
  const registrarFalhaEnvio = async (tipo: string, to: string, motivo?: string) => {
    const detalhe = motivo || (useAvisa ? "Avisa não confirmou o envio" : "Meta não confirmou o envio");
    console.error(`🚨 [envio/${tipo}] NÃO entregue para ${to} (tenant ${tenantUserId}): ${detalhe}`);
    await logWebhookError({
      tenantUserId,
      phone: to,
      etapa: `envio_${tipo}`,
      erro: detalhe,
    }).catch(() => {});
  };

  // ── Takeover in-flight ──────────────────────────────────────────────────────
  // O stand-by (passo 4) só é avaliado no início, e o pipeline leva 10-60s
  // (lock + Gemini + digitação). Se o gerente escreve pro cliente NESSA janela,
  // a IA respondia por cima dele (banco, 30 dias até 20/11: ~25 casos, de 0,5s
  // a 60s depois da fala do gerente — Carmatti e Bonitão).
  //
  // O critério é "existe fala HUMANA neste lead gravada depois que este job
  // começou" — e não o flag em_atendimento_humano, porque o próprio pipeline
  // liga o flag e depois manda a última mensagem (escalada do financiamento,
  // Gemini fora do ar). Toda fala humana passa por enviado_por_humano=true:
  // webhook Avisa/Meta (celular), Inbox (/api/chat/send) e Instagram.
  // Uma vez verdadeiro, fica verdadeiro até o fim do job.
  const inicioJobIso = new Date().toISOString();
  let leadIdTakeover: string | null = null;
  let gerenteAssumiuCache = false;
  // Direct/Messenger: o flag também barra ("Assumir" no Chat, robô), menos quando
  // foi ESTE job que ligou — aí ainda falta mandar a mensagem de passagem.
  let jobLigouHumano = false;
  const gerenteAssumiuNoMeio = async (): Promise<boolean> => {
    if (gerenteAssumiuCache) return true;
    if (!leadIdTakeover) return false;
    // Eco da loja ainda em análise: espera saber se foi gente antes de mandar.
    if (viaInstagram) await esperarEcos(tenantUserId, phone);
    const { data } = await supabaseAdmin
      .from("mensagens")
      .select("id")
      .eq("lead_id", leadIdTakeover)
      .eq("enviado_por_humano", true)
      .gt("created_at", inicioJobIso)
      .limit(1);
    if (data && data.length > 0) {
      gerenteAssumiuCache = true;
      console.log(`🛑 [Takeover in-flight] Gerente escreveu pra ${phone} durante o processamento — IA não envia mais nada neste turno`);
    }
    if (!gerenteAssumiuCache && viaInstagram && !jobLigouHumano) {
      const { data: l } = await supabaseAdmin
        .from("leads").select("em_atendimento_humano").eq("id", leadIdTakeover).limit(1);
      if (l?.[0]?.em_atendimento_humano === true) {
        gerenteAssumiuCache = true;
        console.log(`🛑 [Takeover in-flight] ${phone} entrou em atendimento humano durante o processamento — IA não envia mais nada neste turno`);
      }
    }
    return gerenteAssumiuCache;
  };
  // Só bloqueia o que vai pro CLIENTE; alerta pro gerente segue normal.
  const bloqueadoPorTakeover = async (to: string) => to === phone && (await gerenteAssumiuNoMeio());

  const sendText = async (to: string, text: string): Promise<boolean> => {
    if (await bloqueadoPorTakeover(to)) return false;
    const errorRef: { message?: string } = {};
    const r = paraIg(to)
      ? await sendIgMessage(idSocialDoLead(to), text, igCreds!, undefined, errorRef)
      : useAvisa
      ? await sendAvisaMessage(to, text, avisaCreds, undefined, errorRef)
      : await sendMetaMessage(to, text, metaCreds);
    const ok = r != null && r !== false;
    if (!ok) await registrarFalhaEnvio("texto", to, errorRef.message);
    return ok;
  };

  // Número do próprio agente. Quando o agente roda no celular PESSOAL do dono
  // (ia_modo_lead_only), gerente == agente e todo alerta viraria auto-envio: a
  // mensagem cai no "Mensagens para mim" dele e o eco volta como fromMe,
  // poluindo o takeover. Guard único aqui cobre os ~8 pontos de alerta.
  // Fora do lead-only, gerente == número da loja é escolha da loja (Carmatti,
  // 30/11): o aviso vai pro "Mensagens para mim" e o webhook ignora o eco.
  const numeroAgente = String(garageConfig?.whatsapp_agente ?? "")
    .replace(/\D/g, "").replace(/^(?!55)/, "55");
  const ehAutoEnvio = (to: string) => {
    if (!garageConfig?.ia_modo_lead_only) return false;
    if (!numeroAgente || numeroAgente.length < 12) return false;
    const dest = String(to ?? "").replace(/\D/g, "").replace(/^(?!55)/, "55");
    return dest === numeroAgente;
  };

  // Cloud API: alerta pro gerente é texto livre, que só entrega se o gerente
  // escreveu pro número da loja nas últimas 24h (o webhook Meta marca isso no
  // Redis). Fora da janela a Meta aceita a chamada e descarta depois (131047)
  // — então nem tenta: manda por e-mail pro dono do tenant. Na Avisa não existe
  // janela; lá o alerta sempre chegava.
  //
  // Fora da janela: 1º o template "alerta_gerente" (entrega sempre, desde que
  // aprovado e com forma de pagamento no WABA). Se a Meta recusar, o alerta vai
  // pra fila (lib/redis) e sai quando o gerente escrever pro número da loja ou
  // quando um template passar de novo. E-mail não: ninguém lê.
  const alertaForaDaJanela = async (to: string, text: string): Promise<boolean> => {
    if (useAvisa) return false;
    if (await gerenteNaJanela(tenantUserId)) return false;
    const loja = garageConfig?.nome_fantasia || garageConfig?.nome_empresa || "loja";
    if (await sendMetaAlertaTemplate(to, loja, text, phone, metaCreds)) {
      console.log(`📨 [Alerta] ${to} fora da janela de 24h — enviado por template`);
      // O template voltou a passar: leva junto o que ficou esperando na fila.
      for (const p of await retirarAlertasGerente(tenantUserId)) {
        if (!(await sendMetaAlertaTemplate(to, loja, `(atrasado) ${p.texto}`, p.clientePhone, metaCreds))) {
          await enfileirarAlertaGerente(tenantUserId, p.texto, p.clientePhone);
        }
      }
      return true;
    }
    await enfileirarAlertaGerente(tenantUserId, text, phone);
    await registrarFalhaEnvio("alerta_gerente", to,
      "fora da janela de 24h e sem template aprovado — alerta na fila, sai quando o gerente escrever pro número da loja");
    return true;
  };

  // sendAlert: para notificações ao gerente — sem typing delay, para não ser cortado pelo runtime
  const sendAlert = async (to: string, text: string) => {
    if (ehAutoEnvio(to)) {
      console.log(`🔕 [Alerta suprimido] destino ${to} é o próprio número do agente — ver no painel.`);
      return null as any;
    }
    if (await alertaForaDaJanela(to, text)) return null as any;
    if (useAvisa) return sendAvisaMessage(to, text, avisaCreds, { typing: false });
    try {
      return await sendMetaMessage(to, text, metaCreds);
    } catch (e: any) {
      await enfileirarAlertaGerente(tenantUserId, text, phone);
      await registrarFalhaEnvio("alerta_gerente", to, `Meta recusou (${String(e?.message ?? e).slice(0, 80)}) — alerta na fila`);
      throw e;
    }
  };

  // sendAlertComLink: alerta ao gerente com botão "Abrir Conversa" (wa.me link clicável)
  // Meta → CTA button com fallback texto; Avisa → texto com link
  const sendAlertComLink = async (gerenteTo: string, body: string, clientePhone: string) => {
    if (ehAutoEnvio(gerenteTo)) {
      console.log(`🔕 [Alerta suprimido] destino ${gerenteTo} é o próprio número do agente — ver no painel.`);
      return;
    }
    const waLink = linkDaConversa(clientePhone);
    // Guarda de qual cliente é o último aviso: quando o gerente responder pro
    // número da loja, é assim que a Júlia sabe de quem ele fala (lib/gerente-dialogo).
    const soDigitos = (n: string) => String(n ?? "").replace(/\D/g, "").replace(/^(?!55)/, "55");
    if (soDigitos(gerenteTo) === soDigitos(garageConfig?.whatsapp ?? "")) {
      await setGerenteFoco(tenantUserId, clientePhone).catch(() => {});
    }
    if (await alertaForaDaJanela(gerenteTo, body)) return;
    if (!useAvisa && metaCreds.phoneNumberId && metaCreds.accessToken) {
      return sendMetaCtaButton(gerenteTo, body, "Abrir Conversa", waLink, metaCreds)
        .catch(() => sendAlert(gerenteTo, `${body}\n\n🔗 ${waLink}`).catch(() => {}));
    }
    return sendAlert(gerenteTo, `${body}\n\n🔗 ${waLink}`).catch(() => {});
  };

  // Retorna BOOLEAN de entrega, mesma regra do sendVideo/sendAudio. Os dois
  // canais falham CALADOS: sendAvisaImage devolve o undefined do sendWithRetry
  // e sendMetaImage faz `return;` quando não há credencial — nenhum dos dois
  // lança. Sem normalizar, o chamador marcava `fotoEnviada = true` e gravava a
  // foto em `mensagens`: o painel mostrava 15 fotos que o cliente não recebeu.
  // (era o mesmo bug do vídeo, corrigido em 10/08 dez linhas abaixo — a foto
  // tinha ficado de fora.)
  const sendImage = async (to: string, url: string, caption?: string): Promise<boolean> => {
    if (await bloqueadoPorTakeover(to)) return false;
    const errorRef: { message?: string } = {};
    const r = paraIg(to)
      ? await sendIgImage(idSocialDoLead(to), url, caption, igCreds!, errorRef)
      : useAvisa
      ? await sendAvisaImage(to, url, caption, avisaCreds, errorRef)
      : await sendMetaImage(to, url, caption, metaCreds);
    const ok = r != null && r !== false;
    if (!ok) await registrarFalhaEnvio("foto", to, errorRef.message);
    return ok;
  };

  // Retorna BOOLEAN de entrega. sendWithRetry (lib/avisa.ts) devolve undefined
  // quando falha — NUNCA lança. Sem normalizar isso aqui, o chamador marcava
  // "enviado" e gravava a mídia em `mensagens`: o painel mostrava um vídeo que
  // o WhatsApp nunca recebeu (relato do Marcos 08/08). Mesma regra do sendAudio.
  const sendVideo = async (to: string, url: string, caption?: string): Promise<boolean> => {
    if (await bloqueadoPorTakeover(to)) return false;
    const errorRef: { message?: string } = {};
    const r = paraIg(to)
      ? await sendIgVideo(idSocialDoLead(to), url, caption, igCreds!, errorRef)
      : useAvisa
      ? await sendAvisaVideo(to, url, caption, avisaCreds, errorRef)
      : await sendMetaVideo(to, url, caption, metaCreds);
    const ok = r != null && r !== false;
    if (!ok) await registrarFalhaEnvio("video", to, errorRef.message);
    return ok;
  };

  // Nota de voz. Os dois canais retornam boolean (false = não entregou) para o
  // chamador poder cair pra texto — voz nunca pode fazer o cliente ficar sem resposta.
  // Instagram não aceita o ogg/opus do WhatsApp: devolve false e o chamador cai
  // pra texto, que é o comportamento já previsto pra voz que não entrega.
  const sendAudio = async (to: string, ogg: Buffer): Promise<boolean> => {
    if (await bloqueadoPorTakeover(to)) return false;
    return paraIg(to)
      ? false
      : useAvisa
      ? sendAvisaAudio(to, ogg, avisaCreds)
      : sendMetaAudio(to, ogg, metaCreds);
  };

  let userMessage = rawMessage;
  let audioData: { data: string; mimeType: string } | null = null;

  // ── 0. Ligação perdida ──────────────────────────────────────────────────────
  // Webhook detectou evento de chamada de voz — responde automaticamente sem chamar IA.
  if (rawMessage === "__MISSED_CALL__") {
    const msg = "Olá! Vi que você tentou nos ligar agora. Esse número não recebe chamadas, mas pode enviar áudio que te respondo! 😊";
    try {
      if (useAvisa) {
        await sendAvisaMessage(phone, msg, avisaCreds);
      } else if (metaCreds.phoneNumberId && metaCreds.accessToken) {
        await sendMetaMessage(phone, msg, metaCreds);
      }
      console.log(`📞 [Ligação] Resposta automática enviada para ${phone}`);
    } catch (err) {
      console.error(`📞 [Ligação] Falha ao enviar resposta automática:`, err);
    }
    return;
  }

  // ── 1. Transcrever Áudio ────────────────────────────────────────────────────
  const hasAudio = audioMediaId || audioUrl;
  if (hasAudio) {
    try {
      let audioBuffer: Buffer | null = null;

      // Meta Cloud API: resolve media ID → download URL via Graph API
      if (audioMediaId && metaCreds.accessToken) {
        const metaRes = await fetch(
          `https://graph.facebook.com/v19.0/${audioMediaId}`,
          { headers: { Authorization: `Bearer ${metaCreds.accessToken}` } }
        );
        if (metaRes.ok) {
          const { url } = await metaRes.json() as { url: string };
          if (url) {
            const dlRes = await fetch(url, {
              headers: { Authorization: `Bearer ${metaCreds.accessToken}` },
            });
            if (dlRes.ok) audioBuffer = Buffer.from(await dlRes.arrayBuffer());
          }
        }
      }

      // Legado Avisa: URL direta com possível criptografia
      if (!audioBuffer && audioUrl) {
        if (audioMediaKey) {
          audioBuffer = await decryptWhatsAppAudio(audioUrl, audioMediaKey);
          if (audioBuffer) console.log(`🔓 Áudio decriptado: ${audioBuffer.length} bytes`);
        }
        if (!audioBuffer) {
          const audioResp = await fetch(audioUrl);
          if (audioResp.ok) audioBuffer = Buffer.from(await audioResp.arrayBuffer());
        }
      }

      if (audioBuffer) {
        audioData = {
          data: audioBuffer.toString("base64"),
          mimeType: "audio/ogg; codecs=opus",
        };
        // ASR dedicado da OpenAI (gpt-4o-transcribe/whisper) com fallback Gemini.
        // Muito melhor que o Gemini sozinho em áudio de WhatsApp e PT-BR.
        userMessage = await transcreverAudioCliente(audioBuffer, audioData.mimeType);
      }
    } catch (e) {
      console.warn("⚠️ Erro ao transcrever áudio:", e);
    }
  }

  if (!userMessage && !audioData) return;

  // ── Mensagem pronta do botão de WhatsApp do Mercado Livre ──────────────────
  // "Tenho algumas perguntas sobre este <carro>: <link> Além disso, tenho um
  // crédito aprovado através do app do Mercado Pago para financiá-lo." é texto
  // do ML, não pedido de financiamento da loja. A frase do crédito abria a
  // coleta de CPF na primeira resposta, sem cumprimento nem nada do carro
  // (APROVE 04/11, lead da S10: o cliente nem queria financiar). Vira bloco
  // de contexto: a IA sabe do anúncio e do crédito do Mercado Pago, e o 10d
  // (que ignora o que está entre colchetes) não dispara.
  {
    const ml = userMessage.match(/tenho algumas perguntas sobre (?:este|esta|esse|essa)\s+([^:\n]{3,120}?):?\s*\n+\s*(https?:\/\/\S*mercadoli[vb]re\S*)/i);
    if (ml) {
      const creditoMP = /cr[ée]dito aprovado[^.!?\n]*mercado\s?pago/i.test(userMessage);
      const resto = userMessage
        .replace(ml[0], " ")
        .replace(/al[ée]m disso,?\s*tenho um cr[ée]dito aprovado[^.!?\n]*[.!?]?/i, " ")
        .replace(/\s+/g, " ")
        .trim();
      userMessage =
        `[Contexto do link: anúncio do Mercado Livre — ${ml[1].trim()} — ${ml[2]}]` +
        (creditoMP ? `\n[Mercado Livre: o app avisou que o cliente tem crédito pré-aprovado no Mercado Pago. Não peça CPF nem dados de simulação por isso; pergunte se ele vai usar esse crédito ou se tem carro na troca.]` : "") +
        (resto ? `\n${resto}` : "");
      console.log(`🛒 [ML] Mensagem pronta do Mercado Livre convertida em contexto (crédito MP: ${creditoMP})`);
    }
  }

  // ── Contexto do anúncio (Click-to-WhatsApp) ────────────────────────────────
  // Prioridade 1: busca o veiculo_id diretamente via ad_id na tabela meta_campanhas.
  // Isso garante que o carro certo é identificado mesmo com headline genérico.
  // Prioridade 2: injeta o headline na mensagem como fallback textual.
  let adVeiculoId: string | null = null;
  let adVeiculoNome: string | null = null;
  if (adReferral?.ad_id) {
    // Prioridade 1a: busca na tabela meta_campanhas (anúncios criados dentro do AutoZap)
    const { data: campanha } = await supabaseAdmin
      .from("meta_campanhas")
      .select("veiculo_id, veiculos(marca, modelo)")
      .eq("ad_id", adReferral.ad_id)
      .eq("user_id", tenantUserId)
      .maybeSingle();
    if (campanha?.veiculo_id) {
      adVeiculoId = campanha.veiculo_id;
      const v = (campanha as any).veiculos;
      if (v?.marca && v?.modelo) adVeiculoNome = `${v.marca} ${v.modelo}`;
      console.log(`📢 [Ad referral] veiculo_id resolvido via meta_campanhas: ${adVeiculoId} (${adVeiculoNome ?? "nome não resolvido"})`);
    }

    // Prioridade 1a2: headline do referral. No carrossel é o nome do CARD que o
    // cliente tocou ("Fiat Uno Attractive 2021 · R$ 47.990") — mais confiável que
    // ler a miniatura com o Gemini, que em 15/09 leu "Argo" num card do Uno.
    // Headline genérico ("Converse conosco") não passa na trava do modelo e segue.
    if (!adVeiculoId && adReferral.headline) {
      const vHeadline = await findVehicleForMedia(adReferral.headline, tenantUserId);
      if (vHeadline && modeloApareceNoTexto(vHeadline.modelo, adReferral.headline)) {
        adVeiculoId = vHeadline.id;
        adVeiculoNome = `${vHeadline.marca} ${vHeadline.modelo}`;
        console.log(`📢 [Ad referral] veiculo_id resolvido pelo headline: ${adVeiculoId} (${adVeiculoNome})`);
      }
    }

    // Prioridade 1a3: texto do anúncio (body). Anúncio feito pelo app do
    // WhatsApp Business tem headline genérico ("Converse conosco") e o carro
    // vem no corpo ("VOLKSWAGEN GOL CITY 1.0 · 2014/2015 · R$ 35.900"). Roda
    // antes do Vision, que lê só "Volkswagen Gol" na foto e pegava o PRIMEIRO
    // Gol do estoque — Bonitão, 06/11: Gol 2013 sem foto no lugar do City 2015.
    if (!adVeiculoId && adReferral.body) {
      const vBody = await findVehicleForMedia(adReferral.body, tenantUserId);
      if (vBody && modeloApareceNoTexto(vBody.modelo, adReferral.body)) {
        adVeiculoId = vBody.id;
        adVeiculoNome = `${vBody.marca} ${vBody.modelo}`;
        console.log(`📢 [Ad referral] veiculo_id resolvido pelo texto do anúncio: ${adVeiculoId} (${adVeiculoNome})`);
      }
    }

    // Prioridade 1a4: a mensagem pronta do próprio cliente. "Anúncio no Status"
    // não traz body e o headline é o nome do formato; o carro só aparece no
    // texto que o WhatsApp preenche ("Gostaria de saber mais sobre o Gol City
    // 2015"). Mesma trava do modelo. Bonitão, 07/11: Status do Gol City ainda
    // resolvia pro Gol 2013 pelo Vision.
    if (!adVeiculoId && userMessage) {
      const vMsg = await findVehicleForMedia(userMessage, tenantUserId);
      if (vMsg && modeloApareceNoTexto(vMsg.modelo, userMessage)) {
        adVeiculoId = vMsg.id;
        adVeiculoNome = `${vMsg.marca} ${vMsg.modelo}`;
        console.log(`📢 [Ad referral] veiculo_id resolvido pela mensagem do cliente: ${adVeiculoId} (${adVeiculoNome})`);
      }
    }

    // Prioridade 1b: anúncio criado fora do AutoZap — consulta criativo via Meta Graph API
    // Usa o meta_ads_token do tenant para buscar o nome do anúncio e resolver o veículo.
    if (!adVeiculoId) {
      try {
        const { data: cfgRow } = await supabaseAdmin
          .from("config_garage")
          .select("meta_ads_token")
          .eq("user_id", tenantUserId)
          .order("created_at", { ascending: false })
          .limit(1);
        const adsToken = cfgRow?.[0]?.meta_ads_token;
        if (adsToken) {
          const metaRes = await fetch(
            `https://graph.facebook.com/v21.0/${adReferral.ad_id}?fields=name,adcreatives%7Btitle%2Cbody%7D&access_token=${adsToken}`
          );
          const metaData = await metaRes.json();
          if (!metaData.error) {
            // Tenta resolver pelo nome do anúncio, depois pelo título do criativo
            const adName: string =
              metaData.name ||
              metaData.adcreatives?.data?.[0]?.title ||
              metaData.adcreatives?.data?.[0]?.body ||
              "";
            if (adName) {
              console.log(`📢 [Ad referral] nome do criativo via Meta API: "${adName}"`);
              const adVehicle = await findVehicleForMedia(adName, tenantUserId);
              // Mesma trava do 1c: o MODELO do carro achado tem que aparecer no nome do
              // anúncio. Sem isso, "FIT EX 1.5 - 2018/2019 - R$ 82.990,00" resolvia pro
              // Virtus (15/09, APROVE) — a busca casa por ano/preço, não por modelo.
              const modeloBateAd = !!adVehicle && modeloApareceNoTexto(adVehicle.modelo, adName);
              if (adVehicle && modeloBateAd) {
                adVeiculoId = adVehicle.id;
                adVeiculoNome = `${adVehicle.marca} ${adVehicle.modelo}`;
                console.log(`📢 [Ad referral] veiculo_id resolvido via Meta API: ${adVeiculoId} (${adVeiculoNome})`);
              } else if (adVehicle) {
                console.warn(`⚠️ [Ad referral] Meta API: nome "${adName}" casou com "${adVehicle.marca} ${adVehicle.modelo}" mas o modelo não bate — ignorado`);
              } else {
                console.log(`📢 [Ad referral] Meta API retornou nome "${adName}" mas nenhum veículo encontrado no estoque`);
              }
            }
          } else {
            console.warn(`⚠️ [Ad referral] Meta API erro para ad_id=${adReferral.ad_id}: ${metaData.error?.message}`);
          }
        }
      } catch (e: any) {
        console.warn(`⚠️ [Ad referral] Falha ao consultar Meta API: ${e.message?.slice(0, 100)}`);
      }
    }
  }

  // ── Prioridade 1c: Gemini Vision — LÊ A IMAGEM DO ANÚNCIO (CTWA) ──
  // O anúncio "Converse conosco" tem headline genérico, mas a IMAGEM mostra o
  // veículo com texto sobreposto (ex: "HONDA CIVIC LXL 2011 R$ 63.900").
  // A imagem é a fonte MAIS confiável de qual carro o cliente viu — por isso
  // roda AGORA, antes de qualquer fallback textual (6b/6c/6d) ou busca híbrida.
  // Só roda quando ainda não resolveu por meta_campanhas/Graph API (1a/1b).
  //
  // IMPORTANTE: prefere a imagem em ALTA RESOLUÇÃO (image_url = originalImageURL).
  // O thumbnail base64 do Baileys tem ~306px — texto fica ilegível pro OCR.
  // A imagem original do Facebook é grande e o Gemini lê o texto sobreposto.
  if (!adVeiculoId && (adReferral?.image_url || adReferral?.thumbnail)) {
    try {
      // Monta a imagem: tenta baixar a alta-res; se falhar, usa o thumbnail base64.
      let imgBase64: string | null = null;
      let imgMime = "image/jpeg";
      if (adReferral.image_url) {
        try {
          const u = new URL(adReferral.image_url);
          // SSRF guard: só hosts do Facebook/CDN (a URL vem do payload da Meta)
          const hostOk = /(^|\.)facebook\.com$/.test(u.hostname) || /(^|\.)fbcdn\.net$/.test(u.hostname);
          if (u.protocol === "https:" && hostOk) {
            const imgRes = await fetch(adReferral.image_url);
            if (imgRes.ok) {
              const buf = Buffer.from(await imgRes.arrayBuffer());
              imgBase64 = buf.toString("base64");
              imgMime = imgRes.headers.get("content-type")?.split(";")[0] || "image/jpeg";
              console.log(`🔍 [Gemini Vision] Imagem alta-res baixada (${Math.round(buf.length / 1024)}KB, ${imgMime})`);
            } else {
              console.warn(`⚠️ [Gemini Vision] Falha ao baixar imagem alta-res: HTTP ${imgRes.status}`);
            }
          }
        } catch (fe: any) {
          console.warn(`⚠️ [Gemini Vision] Erro baixando imagem alta-res: ${fe.message?.slice(0, 80)}`);
        }
      }
      if (!imgBase64 && adReferral.thumbnail) {
        imgBase64 = adReferral.thumbnail;
        console.log(`🔍 [Gemini Vision] Usando thumbnail base64 (fallback, baixa resolução)`);
      }

      if (!imgBase64) {
        console.warn(`⚠️ [Gemini Vision] Nenhuma imagem disponível (image_url e thumbnail ausentes)`);
      } else {
      const visionResult = await geminiFlashSales.generateContent([
        { inlineData: { mimeType: imgMime, data: imgBase64 } },
        { text: "Esta é a imagem de um anúncio de veículo de uma revenda. Leia o texto sobreposto na imagem e extraia o nome do veículo: marca, modelo e versão (se houver). Responda APENAS com marca + modelo + versão em uma única linha, SEM preço, SEM ano, SEM km. Exemplos de resposta válida: 'Honda Civic LXL', 'Chevrolet S10 LTZ', 'Volkswagen Gol'. Se a imagem não tiver um veículo identificável, responda exatamente 'null'." },
      ]);
      const extracted = visionResult.response.text().trim().replace(/['"]/g, "");
      console.log(`🔍 [Gemini Vision] Texto lido da imagem do anúncio: "${extracted}"`);
      if (extracted && extracted.toLowerCase() !== "null") {
        const adVehicle = await findVehicleForMedia(extracted, tenantUserId);
        if (adVehicle) {
          // Validação: o MODELO extraído da imagem deve bater com o modelo do veículo
          // encontrado. Impede que "Honda Civic" resolva para "Honda Fit" por match só de marca.
          const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
          const extractedNorm = norm(extracted);
          const modeloWords = norm(adVehicle.modelo ?? "").split(/\s+/).filter(w => w.length >= 3);
          const modeloMatch = modeloWords.some(w => extractedNorm.includes(w));
          if (modeloMatch) {
            adVeiculoId = adVehicle.id;
            adVeiculoNome = `${adVehicle.marca} ${adVehicle.modelo}`;
            console.log(`🔍 [Gemini Vision] Veículo identificado na imagem: ${adVeiculoNome} (${adVehicle.id})`);
          } else {
            console.warn(`⚠️ [Gemini Vision] Match rejeitado: imagem diz "${extracted}" mas estoque retornou "${adVehicle.marca} ${adVehicle.modelo}" (modelo não bate) — deixa o agente perguntar`);
          }
        } else {
          console.warn(`⚠️ [Gemini Vision] "${extracted}" não encontrado no estoque`);
        }
      }
      } // fecha else (imgBase64 disponível)
    } catch (e: any) {
      console.warn(`⚠️ [Gemini Vision] Falha ao ler imagem do anúncio: ${e.message?.slice(0, 100)}`);
    }
  }

  if (adReferral?.headline) {
    // Se o ad_id resolveu o veículo, inclui o nome identificado no contexto para que
    // o Gemini não aplique a exceção de "anúncio genérico" quando o veículo já é conhecido.
    const veiculoResolvido = adVeiculoNome ? ` [Veículo identificado pelo anúncio: ${adVeiculoNome}]` : "";
    const contextoAd = `[Lead veio do anúncio: "${adReferral.headline}"${adReferral.body ? ` — ${adReferral.body}` : ""}]${veiculoResolvido}`;

    // O webhook da Avisa ja injeta [Contexto do link: "..."] a partir da citacao
    // da mensagem - e num lead de Meta Ads essa citacao E o proprio texto do
    // anuncio. Sem tirar, o mesmo anuncio entra DUAS vezes na mensagem (medido:
    // 60 de 60 mensagens de anuncio no banco, ~40% do texto sendo repeticao) e,
    // como a mensagem fica salva, a duplicata volta no historico a cada turno.
    // So remove quando o conteudo do bloco ja esta dentro do texto do anuncio:
    // [Contexto do link] tambem carrega coisa diferente (nome de perfil, etc).
    const soAlfaNum = (t: string) =>
      t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const textoDoAd = soAlfaNum(`${adReferral.headline} ${adReferral.body ?? ""}`);
    const semDuplicata = userMessage.replace(
      /^\[Contexto do link:\s*"([\s\S]*?)"\]\s*\n?/,
      (bloco: string, dentro: string) => {
        const amostra = soAlfaNum(dentro).slice(0, 60);
        return amostra.length >= 20 && textoDoAd.includes(amostra) ? "" : bloco;
      }
    );

    userMessage = `${contextoAd}\n${semDuplicata}`;
    if (!adVeiculoId) console.log(`📢 [Ad referral] headline injetado (ad_id sem campanha cadastrada): ${adReferral.headline}`);
  }

  // ── 2. Modo Diretor (!status) ───────────────────────────────────────────────
  const adminPhone = process.env.NEXT_PUBLIC_ZAPI_PHONE;
  const { data: admin } = await supabaseAdmin
    .from("config_admin")
    .select("wa_id_admin")
    .eq("wa_id_admin", phone)
    .single();

  const isAuthorized = !!admin || (!!adminPhone && phone.includes(adminPhone));
  if (isAuthorized && userMessage.trim().toLowerCase() === "!status") {
    const relatorio = await gerarRelatorioPista(
      garageConfig?.nome_fantasia || garageConfig?.nome_empresa || "nossa loja",
      garageConfig?.nome_agente || "IA",
      tenantUserId
    );
    await sendText(phone, relatorio);
    return;
  }

  // !reset — qualquer usuário pode resetar sua própria conversa
  // (só afeta o lead do próprio remetente — sem risco de segurança)
  if (userMessage.trim().toLowerCase() === "!reset") {
    const { data: leadReset } = await supabaseAdmin
      .from("leads")
      .select("id")
      .eq("wa_id", phone)
      .eq("user_id", tenantUserId)
      .single();
    if (leadReset) {
      await invalidateHistory(tenantUserId, leadReset.id);
      await supabaseAdmin.from("mensagens").delete().eq("lead_id", leadReset.id);
      await supabaseAdmin
        .from("leads")
        .update({
          veiculo_id: null,
          status: "FRIO",
          resumo_negociacao: null,
          em_atendimento_humano: false,  // libera stand-by
        })
        .eq("id", leadReset.id);
    }
    await sendText(phone, "✅ Reset completo. Conversa reiniciada.");
    return;
  }

  // ── 2b. Comando do Gerente → Agenda ─────────────────────────────────────────
  // Detecta quando o dono/gerente manda mensagem para a IA criar um agendamento.
  // Identificação: phone normalizado bate com config_garage.whatsapp (número do gerente).
  const normalizeWa = (n: string) => n.replace(/\D/g, "").replace(/^55/, "").slice(-9);
  const ownerWa = garageConfig?.whatsapp ? normalizeWa(garageConfig.whatsapp) : null;
  // Igualdade estrita: `normalizeWa` já corta os dois lados nos MESMOS 9
  // dígitos finais, então comparar por endsWith não adicionava tolerância —
  // só criava falso positivo. Cliente de outro DDD com os 9 dígitos finais
  // iguais aos do dono era tratado como OWNER e a mensagem dele ia pro parser
  // de agenda do gerente em vez do agente de vendas.
  const isOwner = ownerWa ? normalizeWa(phone) === ownerWa : false;

  // Equipe que conversa com a Júlia como assistente (diálogo gerente × agente):
  // gerente, número do financeiro e vendedores cadastrados com WhatsApp.
  // Vendedor só enxerga os próprios leads (lib/gerente-assistente).
  const financeiroWa = garageConfig?.whatsapp_financeiro ? normalizeWa(String(garageConfig.whatsapp_financeiro)) : null;
  let equipe: Equipe | null = isOwner || (!!financeiroWa && normalizeWa(phone) === financeiroWa) ? { papel: "gerente" } : null;
  if (!equipe && !/^(ig|fb):/.test(phone)) {
    const { data: vends } = await supabaseAdmin
      .from("vendedores").select("id, nome, whatsapp").eq("user_id", tenantUserId).not("whatsapp", "is", null).limit(50);
    const v = (vends ?? []).find((x: any) => x.whatsapp && normalizeWa(String(x.whatsapp)) === normalizeWa(phone));
    if (v) equipe = { papel: "vendedor", vendedorId: v.id, nome: v.nome };
  }

  if (equipe && userMessage.trim()) {
    const agendaKeywords = /agenda|agendar|compromisso|reunião|reuniao|visita|liga(r|ção|cao)|lembrar|lembrete|marcar/i;
    if (isOwner && agendaKeywords.test(userMessage)) {
      try {
        const agoraGerente = new Date();
        const hoje = agoraGerente.toLocaleDateString("pt-BR", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
        const anoAtualGerente = agoraGerente.getFullYear();
        const agendaPrompt = `Hoje é ${hoje} (${agoraGerente.toISOString()}). Ano atual: ${anoAtualGerente}.
Interprete a mensagem do gerente como um compromisso de agenda de uma revenda:
"${userMessage}"

Retorne JSON com:
{
  "agenda": true,
  "titulo": "string curto (ex: Visita - João Silva)",
  "tipo": "visita" | "ligacao" | "reuniao" | "outro",
  "data_hora": "ISO8601 completo com timezone -03:00",
  "descricao": "string ou null"
}

REGRAS:
- NUNCA retorne data_hora no passado — se o ano não foi mencionado, use o próximo evento futuro.
- Se gerente disse apenas dia sem hora, use 09:00 como slot padrão de loja.
- "amanhã à tarde" → 14:00 | "amanhã cedo/manhã" → 09:00 | "fim do dia" → 17:00 | "noite" → 18:30.
- Se não for possível identificar uma data, retorne {"agenda": false}.

Responda apenas com o JSON, sem markdown.`;

        const geminiResult = await geminiFlashSales.generateContent({
          contents: [{ role: "user", parts: [{ text: agendaPrompt }] }],
          generationConfig: { responseMimeType: "application/json" },
        });

        const parsed = JSON.parse(geminiResult.response.text());

        // Valida data: rejeita passado e datas inválidas
        if (parsed.data_hora) {
          const dataParsed = new Date(parsed.data_hora);
          if (isNaN(dataParsed.getTime()) || dataParsed.getTime() < agoraGerente.getTime()) {
            console.warn(`⚠️ [Gerente agenda] data_hora rejeitada (passado/inválida): ${parsed.data_hora}`);
            await sendText(phone, `⚠️ A data que você passou parece estar no passado ou inválida. Pode repetir o dia/hora?`);
            return;
          }
        }

        if (parsed.agenda && parsed.titulo && parsed.data_hora) {
          await supabaseAdmin.from("agenda").insert({
            user_id: tenantUserId,
            titulo: parsed.titulo,
            descricao: parsed.descricao || null,
            data_hora: parsed.data_hora,
            tipo: parsed.tipo || "outro",
            created_by: "whatsapp",
          });

          const dataFormatada = new Date(parsed.data_hora).toLocaleString("pt-BR", {
            weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
            timeZone: "America/Sao_Paulo",
          });
          await sendText(phone,
            `✅ *Agendado!*\n\n📅 ${parsed.titulo}\n🕐 ${dataFormatada}\n${parsed.descricao ? `📝 ${parsed.descricao}` : ""}\n\n_Aparece na agenda do dashboard._`
          );
          return;
        }
      } catch (e) {
        console.warn("⚠️ Falha ao parsear agenda via Gemini:", e);
      }
    }

    // ── 2c. Gerente respondendo sobre um cliente ─────────────────────────────
    // "Já passei", "ficha ruim", "faço à tarde", "pode dar 2 mil de desconto":
    // a Júlia entende de qual cliente é, avisa o cliente quando faz sentido e
    // confirma pro gerente. Mensagem que não é sobre cliente nenhum segue o
    // caminho antigo. Ver lib/gerente-dialogo.
    // Resposta a uma pergunta da Júlia ("consulto nos bancos?", "posso
    // mandar pro cliente?", "quer que eu retome?") — botão ou "1"/"sim".
    try {
      const respondeu = await responderAcao({
        tenant: tenantUserId, remetente: phone, texto: userMessage,
        responder: (t) => sendText(phone, t),
      });
      if (respondeu) return;
    } catch (e: any) {
      console.warn("⚠️ [gerente-acoes] falhou — segue o fluxo normal:", e?.message ?? e);
    }

    if (equipe.papel === "gerente") try {
      const tratou = await tratarMensagemDoGerente({
        tenantUserId,
        texto: userMessage,
        useAvisa,
        enviar: (to, text) => sendText(to, text),
        gerentePhone: String(garageConfig?.whatsapp ?? "").replace(/\D/g, "").replace(/^(?!55)/, "55"),
      });
      if (tratou) return;
    } catch (e: any) {
      console.warn("⚠️ [gerente-dialogo] falhou — segue o fluxo normal:", e?.message ?? e);
    }

    // ── 2d. Pedido livre da equipe (preço/fotos de carro, situação de
    // cliente, resumo do dia, retomar cliente). Ver lib/gerente-assistente.
    try {
      const atendeu = await atenderGerente({
        tenant: tenantUserId,
        texto: userMessage,
        equipe,
        responder: (t) => sendText(phone, t),
        enviarImagem: (url, legenda) => sendImage(phone, url, legenda),
      });
      if (atendeu) return;
    } catch (e: any) {
      console.warn("⚠️ [gerente-assistente] falhou — segue o fluxo normal:", e?.message ?? e);
    }
  }

  // ── 3. Lead + salvar mensagem do usuário ────────────────────────────────────
  // Quando há adReferral, persiste o headline no campo origem_mensagem para que
  // o contexto do anúncio sobreviva entre mensagens (ex: Msg 1 com ad context via LID,
  // Msg 2 sem ad context com número real — a origem_mensagem permite recovery).
  //
  // Zera followup_count APENAS quando o cliente está REALMENTE respondendo a uma msg
  // do agente — NÃO em mensagens iniciais repetidas (cliente clicando no anúncio várias
  // vezes) nem em eventos não-mensagem. Isso impede o ciclo de follow-up de reiniciar
  // sozinho e causar spam.
  // updated_at explícito garante que o lead sobe ao topo da lista do chat
  // a cada mensagem recebida — sem isso, leads em stand-by ficam enterrados
  // com updated_at antigo e somem além da página 1.
  const upsertData: Record<string, any> = { wa_id: phone, user_id: tenantUserId, updated_at: new Date().toISOString() };

  // Zera followup_count somente se a última msg do histórico foi do AGENTE
  // (= cliente realmente respondendo, não primeira interação)
  {
    const { data: leadAtual } = await supabaseAdmin
      .from("leads")
      .select("id, followup_count")
      .eq("user_id", tenantUserId)
      .eq("wa_id", phone)
      .maybeSingle();

    if (leadAtual?.id && (leadAtual.followup_count ?? 0) > 0) {
      const { data: ultimaMsg } = await supabaseAdmin
        .from("mensagens")
        .select("remetente")
        .eq("lead_id", leadAtual.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      // Detecta se a resposta do cliente é SUBSTANTIVA ou só "Sim/Ok/Bom dia"
      // Respostas mínimas não devem zerar o contador — evita loop de:
      // 1. cliente diz "Bom dia" → conta zera → recebe outro FU
      // 2. cliente diz "Ok" → conta zera de novo → recebe outro FU
      // Caso real (553484435698): cliente recebeu 6 follow-ups em 15 dias por isso.
      const userMsgTrim = (userMessage ?? "").trim();
      const userMsgClean = semBlocosDeContexto(userMsgTrim).trim();
      // Aceita variações com letras repetidas: Simm, Okk, Issoo
      const ehRespostaMinima = userMsgClean.length <= 25 &&
        /^(s[ií]m+|n[ãa]o+|ok+|okay+|cert[oa]+|clar[oa]+|t[áa]+|tudo\s+bem|aham+|uhum+|bom\s+dia|boa\s+tarde|boa\s+noite|valeu+|obrigad[oa]+|tchau+|at[ée]\s+mais|entendi+|combinado+|beleza+|positivo+|isso+|isso\s+mesmo|exato+)[.!?\s]*$/i.test(userMsgClean);

      if (ultimaMsg?.remetente === "agente" && !ehRespostaMinima) {
        upsertData.followup_count = 0;
        console.log(`✅ [followup] Cliente respondeu (substantivo) — zerando followup_count de ${leadAtual.followup_count} → 0`);
      } else if (ultimaMsg?.remetente === "agente" && ehRespostaMinima) {
        console.log(`⏸️ [followup] Cliente respondeu apenas "${userMsgClean.slice(0, 30)}" — mantendo followup_count=${leadAtual.followup_count}`);
      }
    }
  }
  if (viaInstagram) {
    // Quem chama a loja no direct veio de um canal de venda: origem rastreada,
    // não cai na heurística de portal abaixo.
    upsertData.canal = canalSocial ?? "instagram";
    upsertData.origem = canalSocial ?? "instagram";
    if (canalSocial === "instagram" && job.igPerfil?.username) upsertData.ig_username = job.igPerfil.username;
  } else if (adReferral?.headline && adReferral.headline.length > 3) {
    upsertData.origem_mensagem = `Lead do anúncio: ${adReferral.headline}`;
    upsertData.origem = "meta_ads";
    if (adReferral.ad_id) upsertData.origem_anuncio_id = adReferral.ad_id;
  } else if (userMessage) {
    // Detecção de portal pela mensagem — OLX/Webmotors/iCarros costumam preencher
    // a mensagem automaticamente ou o cliente cita o portal.
    // Só sobrescreve se o lead ainda está com origem=whatsapp (não rastreada).
    const { data: leadExistente } = await supabaseAdmin
      .from("leads")
      .select("origem")
      .eq("user_id", tenantUserId)
      .eq("wa_id", phone)
      .single();

    const origemAtual = (leadExistente as any)?.origem ?? "whatsapp";
    // Rede social / Google / indicação só valem na PRIMEIRA mensagem: no meio da
    // conversa "vi no insta" ou "tem indicação de banco?" não dizem de onde o
    // lead veio. A frase vem pronta dos links rastreados (legenda do post do
    // Facebook, link da bio, perfil do Google) — ver lib/origem-link.ts.
    const leadNovo = !leadExistente;
    if (origemAtual === "whatsapp" || origemAtual === null) {
      const msgLower = userMessage.toLowerCase();
      const social = leadNovo ? detectarOrigemSocial(userMessage) : null;
      const portalDetectado =
        /portal\s*autozap/i.test(userMessage)                      ? "portal"        :
        /tenho interesse e queria mais informa/i.test(userMessage) ? "olx"           :
        /\bolx\b/.test(msgLower)                                   ? "olx"           :
        /webmotors/.test(msgLower)                                 ? "webmotors"     :
        // Botão de WhatsApp do anúncio no ML: link do item / código MLB, ou o
        // cliente dizendo que viu o anúncio lá. "Mercado livre" solto não basta —
        // aparece em conversa de financiamento (APROVE 29/09).
        /mercadoli[vb]re\.com|\bmlb-?\d{8,}/i.test(userMessage) ||
        /(vi|anúnci|anunci)[^.!?\n]{0,60}mercado\s?livre|mercado\s?livre[^.!?\n]{0,30}an[úu]nci/.test(msgLower)
                                                                   ? "mercadolivre"  :
        /icarros|i-carros/.test(msgLower)                          ? "icarros"       :
        /napista|na pista/.test(msgLower)                          ? "napista"       :
        /vi o .+ no an[úu]ncio da/i.test(userMessage)              ? "catalogo"      :
        social                                                     ? social          :
        /vi o .+ na vitrine da/i.test(userMessage)                 ? "site"          :
        /vitrine da /i.test(userMessage)                           ? "site"          :
        /^\[Contexto do link:.*R\$/.test(userMessage)              ? "link_whatsapp" :
        null;
      if (portalDetectado) {
        upsertData.origem = portalDetectado;
        console.log(`🔍 Portal detectado na mensagem: ${portalDetectado} → ${phone}`);
        // Link do anúncio do ML traz o código do item → já sabe de qual carro é
        const mlb = portalDetectado === "mercadolivre" ? userMessage.match(/\bMLB-?(\d{8,})/i)?.[1] : null;
        if (mlb) {
          const { data: vMl } = await supabaseAdmin
            .from("veiculos")
            .select("id")
            .eq("user_id", tenantUserId)
            .eq("ml_item_id", `MLB${mlb}`)
            .limit(1);
          if (vMl?.[0]) upsertData.veiculo_id = vMl[0].id;
        }
      }
    }
  }
  const { data: lead } = await supabaseAdmin
    .from("leads")
    .upsert(
      upsertData,
      { onConflict: "user_id, wa_id" }
    )
    .select()
    .single();
  leadIdTakeover = lead?.id ?? null;

  const veiculoIdAnterior = lead?.veiculo_id ?? null;

  // Instagram entrega o nome do perfil; só preenche quando o lead ainda não tem
  // (o nome que o cliente disser na conversa vale mais e é gravado adiante).
  if (viaInstagram && lead && !lead.nome && job.igPerfil?.nome) {
    await supabaseAdmin.from("leads").update({ nome: job.igPerfil.nome }).eq("id", lead.id);
    (lead as any).nome = job.igPerfil.nome;
  }

  // ── AUTO STAND-BY removido ──
  // A IA responde todos os leads que não estejam explicitamente em atendimento humano.
  // O único gatilho para stand-by é o gerente assumir manualmente a conversa.

  let mensagemUsuarioId: string | null = null;
  // Print de anuncio NAO e carro de troca — ver bloco 10c mais abaixo.
  let printDeAnuncio = false;
  // Carro que a visao reconheceu na foto do cliente ("Honda Civic"), pro alerta
  // do gerente dizer QUAL carro veio na troca em vez de "fotos do veiculo".
  let carroDaFotoDoCliente: string | null = null;
  // Imagem de "bom dia"/mensagem religiosa sem legenda: a IA responde o
  // cumprimento, mas o turno não pode virar alerta pro gerente nem mexer na
  // pendência. Caso real (Bonitão 13 e 16/11, cliente do Palio): cada "bom dia"
  // com flores gerava "AGENTE PRECISA DE INSTRUÇÃO: cliente aguarda avaliação do
  // Palio", que o gerente lia como mais um carro na troca.
  let turnoSoSaudacao = false;
  // Foto original do cliente em base64 (Avisa: decriptada; Meta: baixada pela
  // Graph API). Fora do bloco porque o passo 10c decide a pré-avaliação por ela.
  let fotoBase64: string | null = null;
  if (lead && userMessage) {
    // Foto do cliente: tenta baixar + decriptar a foto ORIGINAL (protocolo do
    // WhatsApp — mesmo AES-256-CBC/HKDF do áudio, ver lib/whatsapp-image.ts) e
    // guardar no bucket privado "fotos-clientes". O JPEGThumbnail que vem solto
    // no payload (fallback abaixo) é só um preview de ~100px que o WhatsApp usa
    // como placeholder — dá pra confirmar "é uma foto de carro", não pra
    // avaliar lataria, documento ou o que quer que o cliente tenha mandado.
    let mediaUrlFoto: string | null = null;
    if ((job.imageUrl && job.imageMediaKey) || job.imageMediaId) {
      try {
        // Cloud API: a foto não vem criptografada no payload — vem um media id
        // que se troca por uma URL autenticada (mesmo caminho do áudio, passo 1).
        // Sem isto, na Meta a foto do cliente virava só "[Cliente enviou foto]":
        // sem Vision, sem foto no painel, sem pré-avaliação (APROVE, 27/09).
        const fotoBuffer = job.imageMediaId
          ? await baixarMidiaMeta(job.imageMediaId, metaCreds.accessToken)
          : await decryptWhatsAppImage(job.imageUrl!, job.imageMediaKey!);
        if (fotoBuffer) {
          fotoBase64 = fotoBuffer.toString("base64");
          const path = `${tenantUserId}/${lead.id}/${randomUUID()}.jpg`;
          const { error: uploadErr } = await supabaseAdmin.storage
            .from("fotos-clientes")
            .upload(path, fotoBuffer, { contentType: "image/jpeg" });
          if (!uploadErr) {
            mediaUrlFoto = `/api/chat-media/${path}`;
          } else {
            console.warn("⚠️ [Foto cliente] Falha ao subir pro Storage — caindo pro thumbnail:", uploadErr.message);
          }
        }
      } catch (e) {
        console.warn("⚠️ [Foto cliente] Falha ao decriptar a foto original — caindo pro thumbnail:", e);
      }
    }

    // ── O QUE TEM NA FOTO ────────────────────────────────────────────────
    // Sem isto, toda imagem virava "avaliacao de troca" + handoff pro humano.
    // Print do proprio anuncio da loja ("esse ainda ta disponivel?") e o caso
    // mais comum e o mais caro: o cliente pergunta e recebe "vou avaliar seu
    // carro". Caso real (APROVE 23/09, 5517992440348) com o post do Gol.
    // Roda ANTES da busca de veiculo de proposito: reescrever `userMessage`
    // aqui faz o print percorrer o pipeline inteiro como se o cliente tivesse
    // digitado o nome do carro.
    const imagemParaLer = fotoBase64 ?? job.imageThumbnail ?? null;
    if (imagemParaLer) {
      const leitura = await lerImagemDoCliente(imagemParaLer);
      if (leitura) {
        console.log(`👁️ [Visao] ${phone}: ${leitura.tipo}${leitura.carro ? ` — ${leitura.carro}` : ""}${leitura.preco ? ` (${leitura.preco})` : ""}`);
        if (leitura.tipo === "carro_do_cliente") {
          carroDaFotoDoCliente = leitura.carro;
        }
        if (leitura.tipo === "print_anuncio") {
          printDeAnuncio = true;
          const alvo = [leitura.carro, leitura.preco].filter(Boolean).join(" · ");
          const legenda = userMessage === MARCA_FOTO_CLIENTE ? "" : userMessage;
          userMessage =
            `[Cliente mandou um PRINT de anuncio${alvo ? `: ${alvo}` : ""}` +
            `${leitura.texto ? ` — texto na imagem: "${leitura.texto}"` : ""}]` +
            (legenda ? `\n${legenda}` : "");
        } else if (leitura.tipo === "saudacao") {
          const legenda = userMessage === MARCA_FOTO_CLIENTE ? "" : userMessage;
          userMessage = `[Cliente mandou uma imagem de cumprimento (${leitura.resumo || "mensagem de bom dia"}) — só responda o cumprimento, curto]` + (legenda ? `\n${legenda}` : "");
          printDeAnuncio = true; // não é carro de troca
          if (!legenda || ehSoCumprimento(legenda)) turnoSoSaudacao = true;
        } else if (leitura.tipo === "documento" || leitura.tipo === "outro") {
          // Nao e carro de troca: nao inventa "vou avaliar seu carro". Deixa o
          // contexto explicito e o agente responde o que der.
          const legenda = userMessage === MARCA_FOTO_CLIENTE ? "" : userMessage;
          // O texto da imagem vai junto: sem ele, o CPF do boleto ou do bilhete
          // escrito à mão nunca chegava na coleta de financiamento (passo 10d).
          userMessage = `[Cliente enviou uma imagem: ${leitura.resumo || leitura.tipo}${leitura.texto ? ` — texto na imagem: "${leitura.texto}"` : ""}]` + (legenda ? `\n${legenda}` : "");
          printDeAnuncio = true; // reaproveita a trava: nao e pre-avaliacao de troca
        }
      }
    }

    // Reprocessamento: reaproveita a linha que já existe em vez de duplicar.
    let msgJaGravadaId: string | null = null;
    if (job.reprocesso) {
      const { data: ultimaDoCliente } = await supabaseAdmin
        .from("mensagens").select("id, content")
        .eq("lead_id", lead.id).eq("remetente", "usuario")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (ultimaDoCliente && (ultimaDoCliente.content === rawMessage || ultimaDoCliente.content === userMessage)) msgJaGravadaId = ultimaDoCliente.id;
    }
    const { data: msgUsuarioInserida } = msgJaGravadaId ? { data: { id: msgJaGravadaId } } : await supabaseAdmin.from("mensagens").insert({
      lead_id: lead.id,
      content: userMessage,
      remetente: "usuario",
      ...(mediaUrlFoto ? {
        media_url: mediaUrlFoto,
        media_tipo: "foto",
      } : job.imageThumbnail ? {
        media_url: `data:image/jpeg;base64,${job.imageThumbnail}`,
        media_tipo: "foto",
      } : {}),
    }).select("id").single();
    mensagemUsuarioId = msgUsuarioInserida?.id ?? null;
  }

  // ── Lock por lead — impede processamento concorrente em múltiplas instâncias ──
  // Adquire APÓS o upsert do lead (precisamos do lead.id) e ANTES de qualquer lógica pesada.
  //
  // Antes descartávamos a mensagem se o lock estivesse ocupado — bug grave: cliente
  // mandava 2-3 msgs em sequência e só a primeira era processada, as outras
  // sumiam pra sempre. Agora fazemos wait-and-retry com fail-open final: se após
  // 60s o lock ainda estiver preso, processa mesmo sem lock (mensagem do cliente
  // é mais importante que evitar uma duplicação rara de resposta).
  if (lead?.id) {
    let locked = await acquireLeadLock(tenantUserId, lead.id);
    if (!locked) {
      console.log(`⏳ [Lock] Lead ${lead.id} ocupado — aguardando liberar...`);
      // 12 tentativas × 5s = 60s total de espera
      for (let attempt = 1; attempt <= 12 && !locked; attempt++) {
        await new Promise(r => setTimeout(r, 5000));
        locked = await acquireLeadLock(tenantUserId, lead.id);
        if (locked) {
          console.log(`✅ [Lock] Lead ${lead.id} liberado na tentativa ${attempt}`);
          break;
        }
      }
      if (!locked) {
        console.warn(`⚠️ [Lock] Lead ${lead.id} preso após 60s — processando SEM lock (fail-open, risco mínimo de duplicação)`);
        // continua o processamento mesmo assim — não perder a mensagem do cliente
      }
    }
  }

  // ── 4. Stand-by: vendedor humano assumiu ────────────────────────────────────
  if (lead?.em_atendimento_humano) {
    console.log(`🔇 Stand-by para ${phone}. Mensagem salva, IA ignorada.`);
    // Se o stand-by foi ativado AUTOMATICAMENTE (troca ou financiamento), manda UMA
    // ÚNICA resposta de segurança (curta) em vez de silêncio — e limpa o flag em
    // seguida, pra NÃO repetir a mesma mensagem a cada mensagem do cliente. Depois
    // disso fica em silêncio (o humano/especialista assume).
    if (lead?.id && await isTrocaStandby(tenantUserId, lead.id)) {
      await sendText(phone, "Perfeito! Já passei seu atendimento pro nosso especialista — ele segue com você por aqui. 😊");
      await clearTrocaStandby(tenantUserId, lead.id);
    }
    if (lead?.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 4a. Gate lead-only (agente rodando no celular PESSOAL do dono) ──────────
  // Com ia_modo_lead_only, o webhook recebe TUDO que chega no número do dono —
  // família, fornecedor, outro lojista. A IA só fala com quem for lead.
  // leads.ia_liberada: null = aguardando, true = lead, false = contato pessoal.
  // O dono decide na mão pelo painel (filtro AGUARDANDO_IA) ou mandando !ia /
  // !off na própria conversa pelo celular.
  // Contato marcado como pessoal no painel (qualquer tenant, não só lead-only):
  // a IA nunca responde, mesmo que algum cron tire o lead do atendimento humano.
  if (lead?.ia_liberada === false && garageConfig?.ia_modo_lead_only !== true) {
    console.log(`🔕 [Pessoal] ${phone} marcado como contato pessoal no painel — IA não responde.`);
    if (lead.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  if (garageConfig?.ia_modo_lead_only === true && lead && lead.ia_liberada !== true) {
    if (lead.ia_liberada === false) {
      console.log(`🔕 [Lead gate] ${phone} marcado como contato pessoal — IA não responde.`);
      if (lead.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
      return;
    }

    // Camada 1 — origem verificável (anúncio/portal/vitrine) libera sem gastar IA.
    let liberar = origemProvaLead(lead.origem) || !!adReferral;
    let motivo = "origem";

    // Camada 2 — classificador. Só entra se a origem não provou nada.
    if (!liberar) {
      const { count: msgCount } = await supabaseAdmin
        .from("mensagens")
        .select("*", { count: "exact", head: true })
        .eq("lead_id", lead.id);

      if ((msgCount ?? 0) > MAX_MSGS_PARA_CLASSIFICAR) {
        // Conversa longa e ainda não classificada: para de gastar Gemini a cada
        // mensagem e deixa a decisão pro humano no painel.
        console.log(`🔕 [Lead gate] ${phone} com ${msgCount} msgs sem classificação — aguardando decisão manual.`);
        if (lead.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
        return;
      }

      const veredito = await classificarLead(userMessage ?? "");
      liberar = liberaAutomatico(veredito);
      motivo = `classificador (lead=${veredito.lead} conf=${veredito.confianca})`;
      if (!liberar) {
        console.log(`🔕 [Lead gate] ${phone} não classificado como lead — ${motivo}. Mensagem salva, IA muda.`);
        if (lead.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
        return;
      }
    }

    await supabaseAdmin.from("leads").update({ ia_liberada: true }).eq("id", lead.id);
    (lead as any).ia_liberada = true;
    console.log(`✅ [Lead gate] ${phone} liberado por ${motivo} — IA assume a conversa.`);
  }

  // Tique azul + "digitando..." — fire-and-forget, só DEPOIS do stand-by (4) e do
  // gate lead-only (4a): o typing_indicator promete uma resposta. Antes ele saía
  // pra toda mensagem, e na coexistência no celular do dono (Bonitão, 05/11) o
  // contato em atendimento humano via "digitando..." que nunca virava mensagem —
  // e a conversa aparecia lida sem o dono ter aberto.
  // Só no canal Meta: o tenant de Avisa tem credencial Meta gravada (sobra da
  // coexistência) e isso disparava uma chamada perdida POR MENSAGEM, sempre
  // devolvendo "API access blocked".
  if (!useAvisa && !viaInstagram && job.messageId && metaCreds.phoneNumberId && metaCreds.accessToken) {
    markMetaRead(job.messageId, metaCreds).catch(() => {});
  }

  // ── 4b. Guarda anti-loop (robô/lead-fantasma repetindo a MESMA coisa) ────────
  // Leads de Meta Ads às vezes são bots que despejam "Oi" sem parar; sem trava, a IA
  // respondia a cada um → dezenas de mensagens pro mesmo número (inútil + risco de
  // ban do canal do tenant, igual ao 463). Só dispara com mensagem CURTA/trivial
  // repetida ≥5x + IA já tendo respondido ≥5x (bar alta = zero falso-positivo em
  // conversa real; cliente de verdade não manda a mesma coisinha 5 vezes). Ao
  // detectar: trava o lead (em_atendimento_humano) + alerta o gerente e para.
  if (lead?.id && userMessage) {
    const normLoop = (s: string) =>
      (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const alvoLoop = normLoop(userMessage);
    if (alvoLoop && alvoLoop.length <= 12) {
      const { data: recentesLoop } = await supabaseAdmin
        .from("mensagens")
        .select("remetente, content")
        .eq("lead_id", lead.id)
        .order("created_at", { ascending: false })
        .limit(14);
      const rowsLoop = recentesLoop ?? [];
      const clienteIguais = rowsLoop
        .filter((m) => m.remetente === "usuario")
        .filter((m) => normLoop(m.content) === alvoLoop).length;
      const iaRespostas = rowsLoop.filter((m) => m.remetente === "agente").length;
      if (clienteIguais >= 5 && iaRespostas >= 5) {
        await supabaseAdmin.from("leads").update({
          em_atendimento_humano: true,
          instrucao_pendente: `Possível robô/lead-fantasma repetindo "${userMessage.slice(0, 20)}" — IA travada p/ não entrar em loop.`,
          instrucao_pendente_desde: new Date().toISOString(),
        }).eq("id", lead.id);
        const gerenteLoopWa = (garageConfig?.whatsapp || "").replace(/\D/g, "");
        if (gerenteLoopWa) {
          await sendAlert(gerenteLoopWa, `🔁 Lead ${phone} parece robô (repetiu "${(userMessage || "").slice(0, 20)}" várias vezes). Pausei a IA nesse contato — confere no chat se é real.`).catch(() => {});
        }
        await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
        console.warn(`🔁 [Loop guard] Lead ${phone} repetindo "${(userMessage || "").slice(0, 30)}" (${clienteIguais}x) — IA travada.`);
        return;
      }
    }
  }

  // ── 4c. Consolidação de rajada de mensagens ──────────────────────────────────
  // Cliente que manda 2+ msgs em sequência rápida ("Bom dia" / "Acho que não" /
  // "Pretendo passar ai hj pra ver") dispara um JOB POR MENSAGEM. Sem isto, cada
  // job chama o Gemini isoladamente usando SÓ a sua própria mensagem como "turno
  // atual" — mas o histórico que ele lê (passo 9) já pode conter mensagens de
  // jobs seguintes, que chegaram e foram salvas enquanto este esperava a vez no
  // lock. O modelo recebe um histórico "do futuro" com uma mensagem antiga colada
  // depois dele e se confunde: foi o que gerou 3 respostas fora de ordem pra
  // Carmatti em 03/09 (uma repetiu "qual seu nome e de qual cidade" no meio de
  // negociação avançada, ignorando a pergunta real do cliente).
  //
  // Fix: relê do banco quais mensagens do cliente ainda não têm resposta do
  // agente depois delas.
  //   - Se a mensagem QUE ESTE JOB salvou não está mais nessa lista, é porque
  //     outro job (mais lento a sair da fila do lock) já vai cobri-la — este
  //     desiste: não chama Gemini, não envia nada, evita a resposta duplicada/
  //     fora de ordem.
  //   - Se está, usa TODAS as pendentes juntas como turno atual — uma resposta
  //     só, coerente, em vez de uma por mensagem.
  //
  // `idsConsolidadosNaRajada` é consultado no passo 9: se o histórico vier do
  // fallback Supabase (cache Redis frio), essas mensagens já estão na tabela e
  // apareceriam DE NOVO ali, duplicando o turno atual montado aqui.
  let idsConsolidadosNaRajada: Set<string> | null = null;
  let rajadaSoColeta = false;
  if (lead?.id && mensagemUsuarioId) {
    const { data: ultimoAgente } = await supabaseAdmin
      .from("mensagens")
      .select("created_at")
      .eq("lead_id", lead.id)
      .eq("remetente", "agente")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let pendentesQuery = supabaseAdmin
      .from("mensagens")
      .select("id, content, created_at")
      .eq("lead_id", lead.id)
      .eq("remetente", "usuario")
      .order("created_at", { ascending: true });
    if (ultimoAgente?.created_at) {
      pendentesQuery = pendentesQuery.gt("created_at", ultimoAgente.created_at);
    }
    const { data: pendentes } = await pendentesQuery;
    let listaPendentes = pendentes ?? [];

    let minhaMensagemAindaPendente = listaPendentes.some((m) => m.id === mensagemUsuarioId);
    // Fala do agente depois da minha mensagem nem sempre a respondeu: se ela chegou
    // enquanto outro job mandava fotos, aquele job não a viu (ver passo 12d) e a
    // deixou marcada no Redis. Nesse caso continua pendente — junto com as demais.
    if (!minhaMensagemAindaPendente) {
      const naoRespondidas = await lerNaoRespondidas(tenantUserId, lead.id);
      if (naoRespondidas.includes(mensagemUsuarioId)) {
        const { data: forcadas } = await supabaseAdmin
          .from("mensagens")
          .select("id, content, created_at")
          .in("id", naoRespondidas)
          .order("created_at", { ascending: true });
        const jaNaLista = new Set(listaPendentes.map((m) => m.id));
        listaPendentes = [...(forcadas ?? []).filter((m) => !jaNaLista.has(m.id)), ...listaPendentes];
        minhaMensagemAindaPendente = true;
        await limparNaoRespondidas(tenantUserId, lead.id);
        console.log(`🧵 [Rajada] Mensagem de ${phone} chegou durante envio de mídia e ficou sem resposta — respondo agora (${listaPendentes.length} msg).`);
      }
    }
    // O outro job AINDA está mandando as fotos (o lock de 30s expirou no meio): depois
    // da minha mensagem só tem mídia, nenhum texto. Ele não vai responder a minha —
    // o turno dele foi fechado antes dela chegar. Espera ele terminar o texto de
    // acompanhamento e responde a minha depois. Caso real (APROVE 17/10, 10:12:22
    // UTC): "vcs fazem troca também" desistiu como "coberta" e nunca foi respondida.
    if (!minhaMensagemAindaPendente) {
      const { data: minha } = await supabaseAdmin
        .from("mensagens").select("created_at").eq("id", mensagemUsuarioId).maybeSingle();
      const agenteDepois = async () => {
        const { data } = await supabaseAdmin
          .from("mensagens").select("media_url")
          .eq("lead_id", lead.id).eq("remetente", "agente")
          .gt("created_at", minha!.created_at);
        return data ?? [];
      };
      let depois = minha ? await agenteDepois() : [];
      if (depois.length > 0 && depois.every((m) => m.media_url)) {
        console.log(`⏳ [Rajada] Mensagem de ${phone} chegou no meio de um envio de mídia — espero o envio terminar pra responder.`);
        for (let i = 0; i < 12 && depois.every((m) => m.media_url); i++) {
          await new Promise((r) => setTimeout(r, 5000));
          depois = await agenteDepois();
        }
        const { data: aPartirDaMinha } = await supabaseAdmin
          .from("mensagens").select("id, content, created_at")
          .eq("lead_id", lead.id).eq("remetente", "usuario")
          .gte("created_at", minha!.created_at)
          .order("created_at", { ascending: true });
        listaPendentes = aPartirDaMinha ?? [];
        minhaMensagemAindaPendente = listaPendentes.some((m) => m.id === mensagemUsuarioId);
        // o job das fotos marca esta mensagem como não respondida no passo 12d; já está sendo tratada aqui
        if (minhaMensagemAindaPendente) await limparNaoRespondidas(tenantUserId, lead.id);
      }
    }
    if (!minhaMensagemAindaPendente) {
      // Exceção: dado da coleta de financiamento. O 10d responde e SAI antes do
      // 13d (checagem tardia), então a mensagem que chegou enquanto ele digitava
      // não era relida por ninguém. Carmatti, 05/10: CPF às 14:30:09 e data às
      // 14:30:22 — o job do CPF respondeu "só falta a data" às 14:30:27 e o job
      // da data se achou "já coberto". A coleta mora no Redis e é incremental:
      // processar esta mensagem sozinha é seguro.
      const coletaAberta = garageConfig?.modo_repasse ? null : await lerColeta(tenantUserId, lead.id);
      const dadoColeta = coletaAberta
        ? extrairDadosFinanciamento(semBlocosDeContexto(userMessage || ""), {
            temEntrada: !!coletaAberta.entrada,
            soFaltaEntrada: !!(coletaAberta.cpf && coletaAberta.nascimento && coletaAberta.nome && !coletaAberta.entrada),
            faltaNome: !coletaAberta.nome,
          })
        : null;
      if (dadoColeta && (dadoColeta.cpf || dadoColeta.nascimento || dadoColeta.entrada || dadoColeta.nome)) {
        rajadaSoColeta = true;
        console.log(`🧵 [Rajada] Mensagem de ${phone} traz dado da coleta de financiamento — processo só ela.`);
      } else {
        console.log(`⏭️ [Rajada] Mensagem de ${phone} já coberta por outro job em andamento — não processo isoladamente.`);
        await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
        return;
      }
    }
    if (!rajadaSoColeta && listaPendentes.length > 1) {
      userMessage = listaPendentes.map((m) => m.content).filter(Boolean).join("\n");
      idsConsolidadosNaRajada = new Set(listaPendentes.map((m) => m.id));
      console.log(`🧵 [Rajada] ${listaPendentes.length} mensagens consolidadas num turno só para ${phone}`);
    }
  }

  // ── 5. Config da Garagem ────────────────────────────────────────────────────
  const nomeEmpresa = garageConfig?.nome_fantasia || garageConfig?.nome_empresa || "nossa loja";
  // "" = a loja não quer nome próprio (a IA fala como equipe); só ausente cai no genérico.
  const nomeAgente = (garageConfig?.nome_agente ?? "Assistente").trim();
  const enderecoGaragem = garageConfig?.endereco || "";
  const enderecoComplemento = garageConfig?.endereco_complemento || "";
  // Cidade COM estado: "São José do Rio Preto - SP". Só com a cidade, o cliente
  // perguntou "sua loja é aqui em São Paulo mesmo?" e a IA respondeu "Não" —
  // Rio Preto é SP; ele se referia ao estado (APROVE 18/09).
  const cidadeGaragem = [garageConfig?.cidade, garageConfig?.estado].filter(Boolean).join(" - ");
  const telefoneLojaDisplay = garageConfig?.telefone_loja || "";
  // urlVitrine() (lib/repasse) dá prioridade ao domínio próprio do tenant. O
  // agente montava a URL na mão e mandava sempre autozap.digital/vitrine/{slug}
  // — o Marcos tem marcosrepasse.com.br e o link do concorrente ia pro cliente
  // dele. O proxy reescreve dominio/{id} → /vitrine/{slug}/{id}, então o link
  // por carro funciona igual nos dois.
  const vitrineUrl = urlVitrine(garageConfig);

  // ── 6. Buscar veículo principal atual do lead ───────────────────────────────
  let veiculoPrincipal: Vehicle | null = null;

  // Se o lead veio via anúncio Meta com veiculo_id resolvido, vincula imediatamente
  if (lead && adVeiculoId && !lead.veiculo_id) {
    await supabaseAdmin.from("leads").update({ veiculo_id: adVeiculoId, origem: "meta_ads", origem_anuncio_id: adReferral?.ad_id ?? null }).eq("id", lead.id);
    (lead as any).veiculo_id = adVeiculoId;
    console.log(`📢 [Ad referral] lead ${lead.id} vinculado ao veículo ${adVeiculoId}`);
  }

  if (lead?.veiculo_id) {
    // Aceita qualquer status exceto VENDIDO — carros RESERVADOS, em REPASSE ou outros
    // ainda devem ser tratados como o foco do lead (o anúncio pode estar ativo).
    const { data: vp } = await supabaseAdmin
      .from("veiculos")
      .select("*")
      .eq("id", lead.veiculo_id)
      .eq("user_id", tenantUserId)
      .neq("status_venda", "VENDIDO")
      .single();
    if (vp) {
      veiculoPrincipal = vp as Vehicle;

      // 🔍 VALIDAÇÃO CRUZADA contra origem_mensagem do lead:
      // Só faz sentido na PRIMEIRA mensagem do CLIENTE (cobrir o caso de vinculação
      // errada no momento da criação). Depois que o cliente tiver mandado >=2 msgs,
      // ele já pode ter trocado de carro deliberadamente — o veiculo_id atual é a
      // verdade, NÃO o origem_mensagem do anúncio original.
      //
      // Sem esse guard, leads que vieram de anúncio de Compass mas migraram para
      // Polo Track ficavam tendo o veiculoPrincipal resetado pro Compass toda
      // mensagem, jogando a conversa fora.
      //
      // Conta apenas remetente="usuario" para imunizar contra saudação automática
      // do agente ou mensagens internas — só msgs do cliente contam.
      const { count: clientMsgCount } = await supabaseAdmin
        .from("mensagens")
        .select("*", { count: "exact", head: true })
        .eq("lead_id", lead.id)
        .eq("remetente", "usuario");
      const isPrimeiraMensagem = (clientMsgCount ?? 0) <= 1;

      // Carro resolvido pelo próprio anúncio NESTE turno não é vínculo velho. O
      // título costuma ser genérico ("Converse conosco"), não bate com nada, e o
      // lead caía no primeiro carro parecido do estoque (Bonitão 23/11: anúncio
      // do Onix LT 2023 automático virou Onix Joy 2018 manual).
      if (isPrimeiraMensagem && adVeiculoId !== veiculoPrincipal.id) {
        const origemMsg: string = (lead as any).origem_mensagem ?? "";
        const origemMatch = origemMsg.match(/Lead do an[úu]ncio:\s*(.+)/i);
        if (origemMatch) {
          const adTitle = origemMatch[1].split(" — ")[0].trim();
          const adNorm = adTitle.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
          const marcaNorm = (veiculoPrincipal.marca ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
          const modeloNorm = (veiculoPrincipal.modelo ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
          const marcaWords = marcaNorm.split(/\s+/).filter(w => w.length >= 3);
          const modeloWords = modeloNorm.split(/\s+/).filter(w => w.length >= 4);
          const aindaValido = [...marcaWords, ...modeloWords].some(w => adNorm.includes(w));

          if (!aindaValido) {
            console.warn(`🔄 [veiculoPrincipal] Vinculação stale detectada na 1ª mensagem: "${veiculoPrincipal.marca} ${veiculoPrincipal.modelo}" não bate com anúncio "${adTitle}" — re-resolvendo`);
            await supabaseAdmin.from("leads").update({ veiculo_id: null }).eq("id", lead.id);
            (lead as any).veiculo_id = null;
            veiculoPrincipal = null;
          }
        }
      }
    } else {
      console.log(`⚠️ [veiculoPrincipal] Carro ${lead.veiculo_id} vendido — desvinculando lead`);
      await supabaseAdmin.from("leads").update({ veiculo_id: null }).eq("id", lead.id);
      (lead as any).veiculo_id = null;
    }
  }

  // ── 6a2. Código do anúncio — identidade, não semelhança ─────────────────────
  // O cliente CITOU um anúncio que carrega "🔖 Cód.: XXXXXX" (o webhook injeta
  // como "#XXXXXX" na frente do descritor). Isso aponta pra UM carro, então
  // manda em tudo — inclusive sobrescreve um veiculo_id já vinculado: citar o
  // anúncio é o gesto mais explícito que existe de "quero ESTE".
  //
  // Existia porque marca+modelo+ano não bastam: o Marcos tem dois "ONIX SEDAN
  // Plus LTZ 1.0 12V TB Flex Aut." 2025 (um branco, um preto) com `modelo`
  // idêntico — o agente mandou o branco pra quem perguntou do preto.
  //
  // Prefixo do UUID é único no tenant, mas a query exige match ÚNICO: se algum
  // dia colidir, cai no caminho antigo em vez de apontar pro carro errado.
  {
    const codMatch = userMessage.match(/\[(?:Contexto do link|Lead veio do anúncio):\s*"#([0-9A-Fa-f]{6})\b/);
    if (codMatch) {
      const cod = codMatch[1].toLowerCase();
      // Filtra em JS, não no SQL: `id` é uuid e o Postgres não tem ILIKE pra
      // uuid ("operator does not exist: uuid ~~* unknown"). O erro voltaria em
      // silêncio e o código nunca resolveria nada. São ~100 ids por tenant.
      const { data: idsTenant } = await supabaseAdmin
        .from("veiculos")
        .select("id")
        .eq("user_id", tenantUserId)
        .eq("status_venda", "DISPONIVEL");

      const casam = (idsTenant ?? []).filter((r: any) =>
        String(r.id).replace(/-/g, "").toLowerCase().startsWith(cod),
      );

      const { data: porCodigo } = casam.length === 1
        ? await supabaseAdmin.from("veiculos").select("*").eq("id", casam[0].id).limit(1)
        : { data: null as any[] | null };

      if (porCodigo?.length === 1) {
        const v = porCodigo[0] as Vehicle;
        if (veiculoPrincipal?.id !== v.id) {
          console.log(`🔖 [Código ${cod.toUpperCase()}] veículo resolvido: ${v.marca} ${v.modelo} ${(v as any).cor ?? ""} (${v.id})${veiculoPrincipal ? ` — sobrescreve ${veiculoPrincipal.id}` : ""}`);
        }
        veiculoPrincipal = v;
        if (lead && (lead as any).veiculo_id !== v.id) {
          await supabaseAdmin.from("leads").update({ veiculo_id: v.id }).eq("id", lead.id);
          (lead as any).veiculo_id = v.id;
        }
      } else {
        console.warn(`⚠️ [Código ${cod.toUpperCase()}] ${casam.length} carros casaram — ignorando o código e caindo na busca por texto`);
      }
    }
  }

  // ── 6a3. Post/story que o cliente mandou no direct ──────────────────────────
  // Lê do TEXTO do turno (já consolidado no 4c), não do job: numa rajada com dois
  // posts, cada um mantém o seu carro e o ÚLTIMO fica em foco. A situação
  // (vendido ou não) é relida aqui; a marca só guarda de qual carro é.
  const blocosMidia: BlocoResolvido[] = [];
  const carrosDosPosts: Vehicle[] = [];
  const vendidosDosPosts: { nome: string; preco: number | null }[] = [];
  if (viaInstagram && lead) {
    const lidos = lerBlocosMidia(userMessage);
    if (lidos.length) {
      const { data: idsLoja } = await supabaseAdmin
        .from("veiculos").select("id").eq("user_id", tenantUserId).limit(2000);
      for (const b of lidos) {
        const casam = b.codigo
          ? (idsLoja ?? []).filter((r: any) => String(r.id).replace(/-/g, "").toLowerCase().startsWith(b.codigo!))
          : [];
        const { data: vs } = casam.length === 1
          ? await supabaseAdmin.from("veiculos").select(COLUNAS_VEICULO_FICHA).eq("id", casam[0].id).eq("user_id", tenantUserId).limit(1)
          : { data: null as any[] | null };
        const v = (vs?.[0] ?? null) as unknown as Vehicle | null;
        const vendido = !!v && (v as any).status_venda === "VENDIDO";
        blocosMidia.push({ ...b, situacao: !v ? "sem_carro" : vendido ? "vendido" : "disponivel" });
        if (v && vendido) vendidosDosPosts.push({ nome: b.nome ?? `${v.marca} ${v.modelo}`, preco: Number(v.preco_sugerido) || null });
        else if (v && !carrosDosPosts.some((x) => x.id === v.id)) carrosDosPosts.push(v);
        veiculoPrincipal = v && !vendido ? v : null;
      }
      const foco = (veiculoPrincipal as Vehicle | null)?.id ?? null;
      if ((lead as any).veiculo_id !== foco) {
        await supabaseAdmin.from("leads").update({ veiculo_id: foco }).eq("id", lead.id);
        (lead as any).veiculo_id = foco;
      }
      console.log(`📎 [Post no direct] ${blocosMidia.map((b) => b.situacao).join(", ")} — foco ${foco ?? "nenhum"}`);
    }
  }

  // ── 6b. Resolução via contexto do link (CTWA sem ad_id em meta_campanhas) ────
  // Quando o lead não tem veículo vinculado mas a mensagem tem [Contexto do link: "..."],
  // extrai o NOME DO CARRO (título do anúncio) e busca no estoque.
  //
  // IMPORTANTE: usa SOMENTE a primeira parte do título (antes do " — ") para
  // evitar que palavras genéricas da descrição (câmbio, cor, flex, couro, etc.)
  // poluam a busca e tragam o carro errado como resultado.
  //
  // VALIDAÇÃO: rejeita falsos positivos onde a marca/modelo do resultado não
  // bate com o anúncio (ex: anúncio de Jeep Compass não pode resolver para Fiat Mobi).
  if (!veiculoPrincipal && !adVeiculoId) {
    const linkMatch = userMessage.match(/\[(?:Contexto do link|Lead veio do anúncio):\s*"([^"]+)"\]/);
    if (linkMatch) {
      // Pega só o título do anúncio (antes do " — " que separa título da descrição)
      const adTitle = linkMatch[1].split(" — ")[0].trim();
      const adVehicle = await findVehicleForMedia(adTitle, tenantUserId);
      if (adVehicle && lead) {
        // Validação: ao menos uma palavra significativa de marca ou modelo do resultado
        // deve aparecer no título do anúncio. Caso contrário é falso positivo.
        const normAd = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        const adNorm = normAd(adTitle);
        const marcaWords = normAd(adVehicle.marca ?? "").split(/\s+/).filter(w => w.length >= 3);
        const modeloWords = normAd(adVehicle.modelo ?? "").split(/\s+/).filter(w => w.length >= 4);
        const matchValido = [...marcaWords, ...modeloWords].some(w => adNorm.includes(w));

        if (matchValido) {
          veiculoPrincipal = adVehicle;
          await supabaseAdmin.from("leads").update({ veiculo_id: adVehicle.id }).eq("id", lead.id);
          (lead as any).veiculo_id = adVehicle.id;
          console.log(`📢 [Contexto link] veículo vinculado: ${adVehicle.marca} ${adVehicle.modelo} (${adVehicle.id})`);
        } else {
          console.warn(`⚠️ [Contexto link] Falso positivo descartado: "${adVehicle.marca} ${adVehicle.modelo}" não bate com anúncio "${adTitle}" — usando fallback relaxado`);
        }
      }
    }
  }

  // ── 6c. Recovery via origem_mensagem do lead (contexto do anúncio persistido) ───
  // Quando a Msg 1 (com ad context) e a Msg 2 (sem ad context) chegam como eventos
  // separados (comum em CTWA com LID), o headline do anúncio foi salvo em origem_mensagem.
  // Usa esse texto para resolver o veículo quando o lead não tem veiculo_id.
  // VALIDA o match assim como 6b — rejeita falsos positivos para deixar 6d resolver.
  if (!veiculoPrincipal && lead && !adVeiculoId && !blocosMidia.length && (lead as any).origem_mensagem) {
    const origemMsg: string = (lead as any).origem_mensagem;
    const origemMatch = origemMsg.match(/Lead do an[úu]ncio:\s*(.+)/i);
    if (origemMatch) {
      const adText = origemMatch[1].split(" — ")[0].trim();
      const adVehicle = await findVehicleForMedia(adText, tenantUserId);
      if (adVehicle) {
        const adNorm = adText.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        const marcaNorm = (adVehicle.marca ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        const modeloNorm = (adVehicle.modelo ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        const marcaWords = marcaNorm.split(/\s+/).filter(w => w.length >= 3);
        const modeloWords = modeloNorm.split(/\s+/).filter(w => w.length >= 4);
        const matchValido = [...marcaWords, ...modeloWords].some(w => adNorm.includes(w));

        if (matchValido) {
          veiculoPrincipal = adVehicle;
          await supabaseAdmin.from("leads").update({ veiculo_id: adVehicle.id }).eq("id", lead.id);
          (lead as any).veiculo_id = adVehicle.id;
          console.log(`📢 [Recovery origem_mensagem] veículo vinculado: ${adVehicle.marca} ${adVehicle.modelo} (${adVehicle.id})`);
        } else {
          console.warn(`⚠️ [Recovery origem_mensagem] Falso positivo descartado: "${adVehicle.marca} ${adVehicle.modelo}" não bate com "${adText}" — usando fallback relaxado`);
        }
      }
    }
  }

  // ── 6d. Fallback agressivo — busca relaxada para leads de anúncio ───────────
  // Todos os steps anteriores (6a–6c) usam `status_venda = DISPONIVEL`.
  // Se o veículo está RESERVADO, VENDIDO ou tem o nome cadastrado de forma
  // diferente do headline do anúncio, NENHUM step consegue resolver.
  // Este fallback:
  //   1. Ignora status_venda (carro pode estar reservado mas ainda anunciado)
  //   2. Busca por ILIKE em marca, modelo e versao com cada palavra do headline
  //   3. Só ativa para leads de anúncio (adReferral presente)
  const isLeadDeAnuncio = !!(adReferral?.headline) || userMessage.includes("[Lead veio do anúncio:");
  if (!veiculoPrincipal && lead && isLeadDeAnuncio) {
    const adTextRaw = adReferral?.headline
      ?? userMessage.match(/\[(?:Contexto do link|Lead veio do anúncio):\s*"([^"]+)"\]/)?.[1]
      ?? (lead as any).origem_mensagem?.replace(/^Lead do anúncio:\s*/i, "")
      ?? "";
    const adTextNorm = adTextRaw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    // Lista expandida de palavras gen\u00e9ricas que NUNCA s\u00e3o nomes de carro
    // (c\u00e2mbio, cor, combust\u00edvel, features) \u2014 sem isso, "flex" ou "branco" do an\u00fancio
    // matcham qualquer carro com Flex no modelo, escolhendo o ve\u00edculo errado.
    const GENERIC_AD_WORDS = new Set([
      "novo", "nova", "semi", "usado", "usada", "carro", "veiculo",
      "confira", "fotos", "foto", "video", "oferta", "preco", "desconto",
      "oportunidade", "imperdivel", "aproveite", "disponivel",
      // C\u00e2mbio
      "automatico", "automatica", "manual", "cambio", "automatizado", "cvt", "tiptronic",
      // Cor (lista comum)
      "branco", "branca", "preto", "preta", "prata", "prateado", "vermelho", "vermelha",
      "azul", "cinza", "amarelo", "verde", "marrom", "dourado", "bege",
      // Combust\u00edvel
      "flex", "gasolina", "etanol", "diesel", "gnv", "eletrico", "hibrido",
      // Features comuns em descri\u00e7\u00e3o
      "couro", "midia", "bancos", "computador", "bordo", "camera", "rodas",
      "liga", "leve", "farol", "drl", "unico", "dono", "tirado", "revisado",
      "concessionaria", "completo", "vistoriado", "garantia",
      // Unidades / pre\u00e7o
      "km", "quilometros", "vista", "reais", "parcelas", "entrada",
      // Conectivos
      "com", "sem", "para", "por", "uma", "dois", "duas", "tres",
    ]);

    // Marcas conhecidas (mercado brasileiro) \u2014 usado como BRAND BOOST
    const KNOWN_BRANDS = new Set([
      "fiat", "jeep", "vw", "volkswagen", "chevrolet", "gm", "hyundai", "kia",
      "toyota", "honda", "renault", "peugeot", "ford", "nissan", "mitsubishi",
      "citroen", "suzuki", "jac", "byd", "audi", "bmw", "mercedes", "volvo",
      "land", "rover", "jaguar", "mini", "dodge", "ram", "chery", "geely",
      "lifan", "omoda", "jaecoo", "gwm", "haval", "porsche", "subaru", "tesla",
      "caoa", "troller", "iveco",
    ]);

    const adWords: string[] = adTextNorm
      .replace(/[.,!?()\[\]{}"'`\-\/]/g, " ")
      .split(/\s+/)
      .map((w: string) => w.replace(/[^a-z0-9]/g, "")) // sanitiza p/ interpolação no filtro .or() (anti-injeção PostgREST)
      .filter((w: string) => w.length >= 3)
      .filter((w: string) => !GENERIC_AD_WORDS.has(w))
      .filter((w: string) => !/^\d+$/.test(w) || (w.length === 4 && parseInt(w) >= 1990 && parseInt(w) <= 2035)); // s\u00f3 anos v\u00e1lidos

    // Identifica a marca mencionada no an\u00fancio (se houver) \u2014 sinal mais forte
    const adBrand = adWords.find((w: string) => KNOWN_BRANDS.has(w));

    if (adWords.length > 0) {
      const orClauses = adWords.map((w: string) =>
        `marca.ilike.%${w}%,modelo.ilike.%${w}%,versao.ilike.%${w}%`
      ).join(",");

      const { data: veiculosRelaxados } = await supabaseAdmin
        .from("veiculos")
        .select("*")
        .eq("user_id", tenantUserId)
        .or(orClauses)
        .limit(10);

      if (veiculosRelaxados && veiculosRelaxados.length > 0) {
        const scored = veiculosRelaxados.map(v => {
          const vNorm = `${v.marca ?? ""} ${v.modelo ?? ""} ${v.versao ?? ""}`
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
          const marcaNorm = (v.marca ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
          const hits = adWords.filter((w: string) => vNorm.includes(w)).length;
          // Boost de marca: +500 se a marca do an\u00fancio aparece na marca do ve\u00edculo
          // Isso supera qualquer outro sinal \u2014 evita Jeep do an\u00fancio resolver para Fiat
          const brandBoost = adBrand && marcaNorm.includes(adBrand) ? 500 : 0;
          // Boost de status: apenas +10 para desempatar \u2014 n\u00e3o pode dominar a marca
          const statusBoost = (v as any).status_venda === "DISPONIVEL" ? 10 : 0;
          return { vehicle: v as Vehicle, score: hits + brandBoost + statusBoost };
        }).sort((a, b) => b.score - a.score);

        const melhorMatch = scored[0];
        if (melhorMatch.score > 0) {
          veiculoPrincipal = melhorMatch.vehicle;
          await supabaseAdmin.from("leads").update({ veiculo_id: melhorMatch.vehicle.id }).eq("id", lead.id);
          (lead as any).veiculo_id = melhorMatch.vehicle.id;
          console.log(`📢 [Ad fallback relaxado] veículo vinculado: ${melhorMatch.vehicle.marca} ${melhorMatch.vehicle.modelo} (score=${melhorMatch.score}, status=${(melhorMatch.vehicle as any).status_venda})`);
        }
      }

      if (!veiculoPrincipal) {
        console.warn(`⚠️ [Ad fallback] Nenhum veículo encontrado para headline: "${adTextRaw}" — palavras: [${adWords.join(", ")}]`);
      }
    }
  }

  // ── 7. Busca Híbrida ────────────────────────────────────────────────────────
  // IMPORTANTE: remove o prefixo "[Contexto do link: ...]" ou "[Lead veio do anúncio: ...]"
  // antes da busca — o anúncio é resolvido nos steps 6a–6d. Manter o texto aqui
  // poluiria a busca com palavras genéricas (câmbio, cor, flex, couro) que matcham
  // qualquer carro do estoque e trazem resultados incorretos como top.
  // Com post/story, o nome do carro na marca não é fala do cliente: buscar por ele
  // trocaria o foco pelo carro do OUTRO post.
  const userMessageForSearch = blocosMidia.length || (viaInstagram && semUrlDeRede(userMessage) !== userMessage.replace(/\s+/g, " ").trim())
    ? (semUrlDeRede(semBlocosDeContexto(userMessage)) || "informações")
    : userMessage
    .replace(/^\[(?:Contexto do link|Lead veio do anúncio):[^\]]*\]\s*\n?/m, "")
    .trim() || userMessage; // fallback: se sobrar vazio, usa o original
  // Mensagens de mídia ("Foto", "Video") são intencionalmente curtas — não tratar como msgCurta
  const isMidiaRequest = /^(foto|fotos|video|vídeo|imagem)s?$/i.test(userMessageForSearch.trim());
  const msgCurta = !isMidiaRequest && userMessageForSearch.trim().length < 8;
  const { topVeiculos, clientePediuCarroDiferente, hitsTextuais } = await hybridVehicleSearch(
    userMessageForSearch,
    tenantUserId,
    veiculoPrincipal,
    msgCurta
  );

  console.log("🚗 Hybrid Search result:", {
    tokens: userMessage.slice(0, 50),
    topCount: topVeiculos.length,
    top: topVeiculos[0] ? `${topVeiculos[0].marca} ${topVeiculos[0].modelo}` : "nenhum",
    clientePediuCarroDiferente,
  });

  // Cliente descrevendo o carro DELE (troca) não está pedindo outro carro da loja.
  // Caso real (APROVE, 09/10, Rafael): vendo o Compass, perguntou "Vcs pegam cruze
  // 2013 LTZ na troca" — "LTZ" casou com a S10 LTZ do pátio, o foco migrou pra
  // S10 e as fotos que saíram depois foram dela. Com carro já em foco, mensagem
  // de troca não muda o foco.
  const descreveCarroDeTroca =
    /\b(na|pra|para|de|em|como)\s+troca\b|\bno\s+neg[oó]cio\b|\bmeu\s+(carro|ve[ií]culo)\b|\bminha\s+(moto|caminhonete|camionete|picape)\b|\b(eu\s+)?tenho\s+uma?\s+(?!interesse|d[úu]vida|pergunta)\S|\bdou\s+(o\s+meu|a\s+minha|meu|minha)\b/i
      .test(userMessageForSearch);
  if (descreveCarroDeTroca && veiculoPrincipal && clientePediuCarroDiferente) {
    console.log(`🔄 [Troca] "${userMessageForSearch.slice(0, 50)}" descreve o carro do cliente — foco mantido em ${veiculoPrincipal.marca} ${veiculoPrincipal.modelo}`);
  }

  // Atualiza veiculo_id do lead se mudou + sincroniza veiculoPrincipal local
  if (lead && clientePediuCarroDiferente && topVeiculos[0] && !(descreveCarroDeTroca && veiculoPrincipal)) {
    // Só troca veiculoPrincipal se o MODELO do novo carro está explicitamente na mensagem.
    // Evita que "tem foto do Honda?" troque Honda City por Honda HR-V só porque HR-V
    // apareceu primeiro na busca textual por marca.
    const novoVeiculo = topVeiculos[0];
    const msgNormSwitch = (blocosMidia.length ? userMessageForSearch : userMessage).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
    // Só palavra que identifica o carro: "flex" do nome da Fiorino batia com o
    // cliente descrevendo a S10 DELE ("branca, flex, manual") — APROVE 20/10.
    const modeloWordsNovo = (novoVeiculo.modelo ?? "")
      .normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
      .split(/\s+/).filter(palavraDistintivaDoModelo);
    const novoModeloMencionado = modeloWordsNovo.some(w => msgNormSwitch.includes(w));
    const marcaDiferente = !veiculoPrincipal || novoVeiculo.marca?.toLowerCase() !== veiculoPrincipal.marca?.toLowerCase();

    if (novoModeloMencionado || marcaDiferente) {
      await supabaseAdmin
        .from("leads")
        .update({ veiculo_id: novoVeiculo.id })
        .eq("id", lead.id);
      veiculoPrincipal = novoVeiculo;
    }
    // Se mesma marca mas modelo não mencionado → mantém veiculoPrincipal atual
  } else if (lead && !veiculoPrincipal && topVeiculos[0] && hitsTextuais.length > 0) {
    // Só vincula automaticamente se a busca TEXTUAL encontrou algo explícito na mensagem.
    // Resultados semânticos/fallback (hitsTextuais vazio) NÃO devem vincular — evita que
    // leads genéricos ("Tenho interesse", "Olá!") sejam associados a um carro aleatório.
    await supabaseAdmin
      .from("leads")
      .update({ veiculo_id: topVeiculos[0].id })
      .eq("id", lead.id);
    veiculoPrincipal = topVeiculos[0]; // sincroniza local — necessário para modeloContexto no textSearch
  }

  // ── 8. Contexto do Estoque para o Gemini ───────────────────────────────────
  // Quando não há carro vinculado E nenhum hit textual (ex: "Tenho interesse" sem contexto),
  // não passa nenhum carro — evita que o Gemini chute o primeiro do fallback semântico.
  const veiculosParaContexto = (!veiculoPrincipal && hitsTextuais.length === 0)
    ? []
    : topVeiculos;
  // Todos os carros disponíveis dos posts do turno vão pro contexto, com a ficha.
  const contextoComPosts = carrosDosPosts.length
    ? [...carrosDosPosts, ...veiculosParaContexto.filter((v) => !carrosDosPosts.some((x) => x.id === v.id))]
    : veiculosParaContexto;
  // Índice completo do estoque: serve como "fonte da verdade" quando o cliente
  // menciona um carro que a busca híbrida não trouxe (ex: cliente respondeu "Ok"
  // sobre um Polo Track que estava nas mensagens anteriores — sem o índice, o
  // agente assumiria que o Polo Track "não existe" e mentiria pro cliente).
  // Selo local ao turno: variável de módulo é compartilhada entre atendimentos
  // concorrentes e o texto de uma loja podia sair no contexto de outra.
  const { data: seloRow } = await supabaseAdmin
    .from("config_garage").select("marketing_oferta_selo").eq("user_id", tenantUserId)
    .order("created_at", { ascending: false }).limit(1);
  const selo = seloOferta((seloRow?.[0] as any)?.marketing_oferta_selo);
  const [contextBase, inventoryIndex] = await Promise.all([
    Promise.resolve(buildStockContext(contextoComPosts, veiculoPrincipal, selo)),
    buildInventoryIndex(tenantUserId),
  ]);
  const context = contextBase + inventoryIndex;
  console.log("🚗 CONTEXTO ENVIADO AO AGENTE:\n", context);

  // ── 9. Histórico da Conversa ──────────────────────────────────────────────────
  // Estratégia: Redis first → cache hit usa direto | cache miss → Supabase → cacheia resultado
  // Invalidação: ocorre no step 13 após salvar a resposta do agente
  //
  // Histórico inteligente: sempre inclui as 2 PRIMEIRAS mensagens (saudação + nome do cliente)
  // + as 13 MAIS RECENTES — para não perder contexto inicial em conversas longas.
  let historico: any[] = [];
  if (lead?.id) {
    const cached = await getCachedHistory(tenantUserId, lead.id);
    if (cached) {
      historico = cached;
      console.log(`⚡ [Redis] Cache hit de histórico para lead ${lead.id} (${cached.length} msgs)`);
    } else {
      // Cache miss — busca no Supabase: primeiras 2 + últimas 13 em paralelo
      // Puxa 40 recentes (não 13) porque uma rajada de mídia sozinha estoura a
      // janela: no envio de material completo saem 13 fotos + vídeo, e as 13
      // últimas linhas viravam TODAS "📷 Chevrolet S10" — o agente perdia de
      // vista as perguntas do cliente (lataria, pneus) e ficava repetitivo.
      // O corte pra 13 acontece DEPOIS de colapsar a rajada em uma linha só.
      const [{ data: primeiras }, { data: recentes }] = await Promise.all([
        supabaseAdmin
          .from("mensagens")
          .select("id, remetente, content, created_at, media_tipo")
          .eq("lead_id", lead.id)
          .order("created_at", { ascending: true })
          .limit(2),
        supabaseAdmin
          .from("mensagens")
          .select("id, remetente, content, created_at, media_tipo")
          .eq("lead_id", lead.id)
          .order("created_at", { ascending: false })
          .limit(40),
      ]);

      if (primeiras || recentes) {
        // Mescla: primeiras + recentes (revertidas para ordem cronológica), sem duplicatas
        const seenIds = new Set<string>();
        const merged: { remetente: string; content: string; media_tipo?: string | null }[] = [];

        // Exclui as mensagens já absorvidas no turno atual consolidado (passo 4c) —
        // senão apareceriam aqui DE NOVO, duplicando o que vai em `partsToGenerate`.
        for (const m of (primeiras ?? [])) {
          if (idsConsolidadosNaRajada?.has(m.id)) continue;
          if (!seenIds.has(m.id)) { seenIds.add(m.id); merged.push(m); }
        }
        for (const m of [...(recentes ?? [])].reverse()) {
          if (idsConsolidadosNaRajada?.has(m.id)) continue;
          if (!seenIds.has(m.id)) { seenIds.add(m.id); merged.push(m); }
        }

        const compacto = cortarHistorico(colapsarRajadaMidia(merged), 15);

        if (compacto.length > 0) {
          historico = compacto.map((m) => ({
            role: m.remetente === "usuario" ? "user" : "model",
            parts: [{ text: m.content }],
          }));
          // Cacheia para a próxima mensagem deste lead (TTL: 30min)
          await cacheHistory(tenantUserId, lead.id, historico);
          console.log(`💾 [Redis] Cache miss — histórico inteligente armazenado para lead ${lead.id} (${historico.length} msgs)`);
        }
      }
    }
  }

  // ── 10. Interceptores silenciosos ────────────────────────────────────────────
  // Strip do prefixo injetado pelo webhook ([Contexto do link:...] / [Lead veio do anúncio:...])
  // antes de checar gatilhos de foto/vídeo — evita que texto do anúncio ("Confira as fotos")
  // acione envio de mídia acidentalmente na primeira mensagem de um lead CTWA.
  // Também strip "[Cliente enviou foto(s) do veículo]" — é contexto interno para a IA,
  // não um pedido de foto do estoque. Sem isso, cada foto do cliente dispara envio de fotos do estoque.
  // O bloco do anúncio tem VÁRIAS linhas (a legenda inteira). A regex antiga
  // tirava só a 1ª, e o "💳 Financiamento com entrada" da legenda disparava o
  // stand-by de financiamento (15.c) em todo lead dos carrosséis (15/09).
  const mensagemClientePura = semBlocosDeContexto(userMessage)
    .replace(/\[Cliente enviou foto\(s\) do veículo\]/g, "")
    .trim();
  // mensagemLower só alimenta a decisão de mídia (passos 11/11b). A leitura da
  // imagem que o cliente mandou ("[Cliente enviou uma imagem: Banner…]", "[Cliente
  // mandou um PRINT de anuncio…]") é anotação do sistema: a palavra "imagem" dela
  // + qualquer "pode/tem/quer" do texto virava pedido de foto. Caso real: vendedor
  // da Parcelex mandou banner de campanha pro dono da Bonitão (05/11) e levou 9
  // fotos de um Taos. A legenda que o cliente escreveu fica (vem depois do bloco).
  const mensagemLower = mensagemClientePura
    .replace(/\[Cliente (?:enviou uma imagem|mandou um PRINT de anuncio)[\s\S]*?\]\s*/g, " ")
    .trim()
    .toLowerCase();
  // Usa o WhatsApp do gerente configurado no painel; fallback para variável de ambiente
  const _gerenteRaw = garageConfig?.whatsapp || process.env.NEXT_PUBLIC_ZAPI_PHONE;
  const gerentePhone = _gerenteRaw
    ? _gerenteRaw.replace(/\D/g, "").replace(/^(?!55)/, "55")
    : undefined;
  const _posvendaRaw = garageConfig?.whatsapp_posvenda || null;
  const posvendaPhone = _posvendaRaw
    ? _posvendaRaw.replace(/\D/g, "").replace(/^(?!55)/, "55")
    : gerentePhone;
  const _financeiroRaw = garageConfig?.whatsapp_financeiro || null;
  const financeiroPhone = _financeiroRaw
    ? _financeiroRaw.replace(/\D/g, "").replace(/^(?!55)/, "55")
    : gerentePhone;

  // ── 9b. Recovery de contexto do anúncio via histórico ──────────────────────
  // Quando o lead veio de CTWA (LID) e a 1ª mensagem foi processada sem veiculo_id
  // (ex: LID não resolveu na época), tenta recuperar o nome do carro da 1ª msg do histórico.
  if (!veiculoPrincipal && lead && historico.length > 0) {
    const primeiraMsgUser = historico.find((h: any) => h.role === "user");
    const textoInicial: string = primeiraMsgUser?.parts?.[0]?.text ?? "";
    const linkMatchHist = textoInicial.match(/\[(?:Contexto do link|Lead veio do anúncio):\s*"([^"]+)"\]/);
    if (linkMatchHist) {
      const adVehicle = await findVehicleForMedia(linkMatchHist[1], tenantUserId);
      if (adVehicle) {
        veiculoPrincipal = adVehicle;
        await supabaseAdmin.from("leads").update({ veiculo_id: adVehicle.id }).eq("id", lead.id);
        (lead as any).veiculo_id = adVehicle.id;
        console.log(`📢 [Histórico recovery] veículo vinculado: ${adVehicle.marca} ${adVehicle.modelo} (${adVehicle.id})`);
      }
    }
  }

  // ── 10a. Alerta ao gerente — carro não identificado após 2 trocas ────────────
  // Se o lead ainda não tem carro vinculado E não houve hit textual nesta mensagem
  // E já há pelo menos 2 trocas no histórico, o gerente precisa ajudar manualmente.
  // Só dispara uma vez (verifica instrucao_pendente antes de enviar).
  if (
    lead &&
    !veiculoPrincipal &&
    !vendidosDosPosts.length &&
    hitsTextuais.length === 0 &&
    historico.length >= 4 &&
    !(lead as any).instrucao_pendente &&
    gerentePhone
  ) {
    const instrucao = "Cliente não conseguiu identificar o veículo de interesse após 2 trocas de mensagem. Por favor, assuma o atendimento.";
    await supabaseAdmin.from("leads").update({ instrucao_pendente: instrucao, instrucao_pendente_desde: new Date().toISOString() }).eq("id", lead.id);
    const nomeLead = lead.nome || phone;
    await sendAlertComLink(
      gerentePhone,
      `❓ *AGENTE PRECISA DE INSTRUÇÃO*\n\n` +
      `👤 Cliente: ${nomeLead}\n` +
      `📱 Número: +${phone}\n\n` +
      `💬 Dúvida: ${instrucao}\n\n` +
      `👉 Responda a esta mensagem com a instrução para o agente continuar.`,
      phone
    ).catch((err: any) => console.error("❌ Alerta carro-não-identificado não entregue:", err?.message));
    console.log(`❓ [Alerta gerente] carro não identificado para lead ${lead.id} após ${historico.length} msgs`);
  }


  // ── 10. PÓS-VENDA / GARANTIA → hard-stop + stand-by automático ───────────────
  // Cliente que JÁ comprou e relata defeito não é venda — a IA NUNCA deve tentar
  // vender nem pedir "modelo e ano". Encaminha pro humano e entra em stand-by.
  // Usa só o texto digitado pelo cliente — strip do contexto injetado
  // ([Contexto do link:...], [Lead veio do anúncio:...]) para evitar falsos
  // positivos com specs do veículo (ex: "Câmbio Automático" na ficha).
  // A leitura da imagem (que agora traz o texto transcrito do boleto/documento)
  // também sai: "garantia" ou "defeito" escrito num documento não é reclamação.
  const textoClientePosvenda = semBlocosDeContexto(userMessage)
    .replace(/\[Cliente (?:enviou uma imagem|mandou um PRINT de anuncio)[\s\S]*?\]/g, " ")
    .trim().toLowerCase();

  // Gatilhos FORTES — defeito inequívoco. Disparam pós-venda sozinhos.
  const gatilhosDefeito = [
    "deu problema", "deu pane", "quebrou", "defeito", "parou de funcionar",
    "não liga", "nao liga", "não pega", "nao pega", "não dá partida", "nao da partida",
    "vazando", "vazamento", "motor travou", "travou o motor", "fundiu",
    "câmbio com problema", "cambio com problema", "freio falhando", "freio não", "freio nao",
    "acidente", "bati o carro", "recall", "superaquec", "fervendo", "fumaça", "fumaca",
    "fazendo barulho", "fazendo um barulho", "um barulho", "barulho no motor",
    "barulhão", "barulhao", "barulho estranho", "motor batendo", "batendo no motor",
  ];
  // Replay dos 5 disparos de ago–nov/2026: NENHUM era pós-venda. Três vieram de
  // cliente descrevendo o carro DELE pra troca/venda ("não tem defeito", "revisões
  // na concessionária, mantendo a garantia") ou de outro sentido da palavra ("meu
  // carro de garantia no empréstimo") — e o lead quente caía em stand-by sem
  // ninguém responder (APROVE 31/10: Tracker na troca por T-Cross, 5 dias no vácuo).
  // 1) Negação do defeito não é defeito: tira antes de procurar gatilho.
  const textoDefeito = textoClientePosvenda
    // "sem qualquer defeito" (Carmatti 65e6beab, 29/11, Yaris oferecido na troca).
    .replace(/\b(sem|nenhum|zero|n[ãa]o\s+tem|n[ãa]o\s+tem\s+nenhum|nunca\s+teve|nunca\s+deu)\s+((?:nenhum|nem\s+um|qualquer|um|s[óo]|algum)\s+)*(?:tipo\s+de\s+)?defeitos?/g, " ")
    .replace(/\b(nunca|n[ãa]o)\s+(me\s+)?deu\s+(nenhum\s+)?problemas?/g, " ")
    // "não liga"/"não pega" são prefixo de "não ligar"/"não pegar" ("mandar
    // mensagem, não ligar"): só valem como palavra inteira.
    .replace(/n[ãa]o\s+(liga|pega)(?=[a-zà-ú])/g, " ")
    // "mas não pega outro carro no negócio?", "vc não pega só p quitar": troca, não defeito.
    .replace(/\b(?:voc[êe]s?|vcs?)\s+n[ãa]o\s+pega\b/g, " ")
    .replace(/n[ãa]o\s+pega(?=\s+(?:outro|um\s+carro|meu|minha|carro|moto|na\s+troca|no\s+neg[óo]cio))/g, " ")
    // Defeito do CELULAR do cliente não é do carro: "não dá pra ver no anúncio
    // que o celular quebrou a tela" virou pós-venda e a IA saiu da conversa
    // (Bonitão 19/11, lead do Sentra que só perguntava a cidade).
    .replace(/\b(celular|telefone|aparelho|smartphone|iphone|zap|whats(app)?)\b(?:(?!carro|motor|c[aâ]mbio|ve[ií]culo|freio|pneu)[^.?!\n]){0,25}\b(quebr\w*|defeito|n[ãa]o\s+liga|travou|deu\s+problema)\b/g, " ")
    .replace(/\bquebr\w*\s+(?:a\s+tela\s+d[oa]\s+|o\s+|a\s+|meu\s+|minha\s+)*(celular|telefone|aparelho|smartphone|iphone)\b/g, " ");
  const temDefeito = gatilhosDefeito.some((g) => textoDefeito.includes(g));

  // "garantia"/"oficina"/"concessionária" são ambíguos: pergunta de compra
  // ("tem garantia de fábrica?") vs reclamação ("vou acionar a garantia").
  // Só tratam como pós-venda com sinal de posse E sem cara de pergunta de compra.
  const mencionaGarantia = /\b(garantia|oficina|concession[áa]ria)\b/.test(textoClientePosvenda);
  const sinalPosse = /\b(meu|minha|comprei|compramos|peguei|pegamos|levei|levar|come[çc]ou|acontecendo|aconteceu|t[áa]\s|est[áa]\s)\b/.test(textoClientePosvenda);
  const perguntaDeCompra = /\b(tem|tem de|possui|qual|quanto|quantos?|inclui|coberto|cobre|de f[áa]brica)\b/.test(textoClientePosvenda);
  // 2) Cliente falando do carro que quer DAR na troca / vender, ou "garantia" de
  // empréstimo, usa as mesmas palavras sem ser reclamação de carro comprado aqui.
  // Descrever um carro (km, revisões, dono) também é o cliente falando do carro
  // dele, não reclamando: "garantia de cinco anos, fez quatro revisão… tá com
  // sessenta mil km" (APROVE 09/11, HB20 oferecido na troca da Hilux).
  const descreveCarro =
    /\b(quil[ôo]metros?|km|rodad[oa]s?|revis(ão|ao|ões|oes)|revisad[oa]|[úu]nico\s+dono|dono|ipva|chave\s+reserva|manual\s+e\s+chave)\b/.test(textoClientePosvenda);
  const falaDoCarroDeTroca =
    /\b(em|na|de|pra|para)\s+troca\b|\btrocar\b|\b(voc[êe]s?|vcs?)\s+(pega[mr]?|aceita[mr]?|compra[mr]?|avalia[mr]?)\s+(um|uma|o\s+meu|a\s+minha|meu|minha|carro)\b|\bquanto\s+(voc[êe]s?|vcs?)?\s*(paga[mr]?|d[áã]o?|avalia[mr]?)\s+(se|n[oa]|por|pel[oa]|em)\b(?![^.?!]*(consert|mec[âa]nic|oficina|pe[çc]a))|\bpega[mr]?\s+(carro|meu|minha)\b|\bvend(endo|er)\b|\bvendo\s+(o|a|meu|minha)\b|\bavalia(r|[çc][ãa]o)\b|\bempr[ée]stimo\b/.test(textoClientePosvenda);
  // 3) A conversa recente é sobre o carro de troca do cliente: a mensagem solta
  // não diz isso, mas o agente acabou de pedir fotos "do seu HB20" pra avaliar.
  const recenteConversa = historico.slice(-4)
    // sem o bloco do anúncio: a legenda "aceitamos seu usado na troca" não é conversa
    .map((h: any) => semBlocosDeContexto(String(h?.parts?.[0]?.text ?? ""))).join(" \n ").toLowerCase();
  const conversaDeTroca =
    /\btroca\b|\btrocar\b|pr[ée][\s-]?avalia|\bavalia[çc][ãa]o\b|\bavaliar\b|fotos?\s+d[oa]\s+seu|dar\s+no\s+neg[óo]cio/.test(recenteConversa);
  // Quem comprou AQUI e voltou com problema diz isso; aí vale mesmo no meio de troca.
  const compreiNaLoja = /\bcompr(ei|amos)\b[^.?!]{0,40}\b(a[íi]|com\s+voc[êe]s|na\s+loja|de\s+voc[êe]s|nessa\s+loja)\b/.test(textoClientePosvenda);
  const contextoDeTroca = (conversaDeTroca || falaDoCarroDeTroca) && !compreiNaLoja;
  const garantiaPosvenda = mencionaGarantia && sinalPosse && !perguntaDeCompra
    && !falaDoCarroDeTroca && !descreveCarro && !contextoDeTroca;

  // Defeito do carro que o cliente quer DAR na troca ("tem um barulho na suspensão")
  // também não é pós-venda.
  const isPosvenda = (temDefeito && !contextoDeTroca) || garantiaPosvenda;

  if (isPosvenda && lead) {
    console.log(`🔴 [Pós-venda] ${phone} — defeito/garantia detectado → IA em stand-by: "${textoClientePosvenda.slice(0, 80)}"`);

    // Resposta acolhedora — NÃO vende, NÃO pede dados, encaminha pro humano
    const respPosvenda = "Poxa, sinto muito pelo transtorno! 😟 Já estou passando seu caso para a nossa gerência, que vai te dar todo o suporte com isso. Em breve alguém da equipe fala com você por aqui, tá? 🙏";
    await sendText(phone, respPosvenda);
    await supabaseAdmin.from("mensagens").insert({
      lead_id: lead.id, content: respPosvenda, remetente: "agente",
    });

    // Marca PROBLEMA + stand-by (impede o Gemini de rodar e sobrescrever pra QUENTE)
    await supabaseAdmin
      .from("leads")
      .update({ status: "PROBLEMA", em_atendimento_humano: true })
      .eq("id", lead.id);

    if (posvendaPhone) {
      const posvBody = `🔴 *ALERTA PÓS-VENDA!*\n\n👤 ${lead.nome || phone}\n📱 Número: +${phone}\n💬 "${userMessage.slice(0, 120)}"\n⚠️ Cliente relatou problema/garantia. IA em stand-by — assuma o atendimento.`;
      await sendAlertComLink(posvendaPhone, posvBody, phone).catch(() => {});
    }

    if (lead?.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 10b. Cliente já comprou/troquei/resolvi → stand-by automático ─────────
  // Detecta frases como "já comprei", "já troquei", "já resolvi", "já fechei",
  // "já peguei outro" e coloca o agente em stand-by para evitar resposta robótica.
  // Só frase inequívoca: "comprei um Civic" é o cliente contando do carro dele
  // (ver lib/conversa-encerrada.ts).
  if (clienteEncerrouConversa(textoClientePosvenda) && lead) {
    console.log(`⏭️ [real-time] ${phone} — cliente encerrou conversa: "${textoClientePosvenda.slice(0, 80)}"`);

    // Mensagem respeitosa de encerramento
    const despedida = "Tudo certo, qualquer coisa estamos aqui. Valeu!";
    await sendText(phone, despedida);
    await supabaseAdmin.from("mensagens").insert({
      lead_id: lead.id, content: despedida, remetente: "agente",
    });

    // Coloca em stand-by e marca ciclo de follow-up como encerrado
    await supabaseAdmin.from("leads").update({
      em_atendimento_humano: true,
      followup_count: 2,
    }).eq("id", lead.id);

    // Alerta gerente / pós-venda
    if (posvendaPhone) {
      const alertBody = `📋 *CONVERSA ENCERRADA*\n\n👤 ${lead.nome || phone}\n📱 Número: +${phone}\n💬 "${textoClientePosvenda.slice(0, 100)}"\n⚠️ Cliente informou que já resolveu. Agente em stand-by.`;
      await sendAlertComLink(posvendaPhone, alertBody, phone).catch(() => {});
    }

    if (lead?.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 10c. Cliente enviou FOTOS → pré-avaliação de troca ───────────────────────
  // Quando o cliente manda fotos do carro dele, a avaliação é com humano. Em vez de
  // deixar o Gemini responder (e pedir "qual dia"), damos um retorno fixo de que já
  // encaminhamos pro setor de avaliação, avisamos o gerente/avaliador e colocamos
  // em stand-by. O debounce de 45s garante 1 resposta + 1 alerta por sessão de fotos.
  if (lead?.id && (job.imageThumbnail || fotoBase64) && !printDeAnuncio) {
    // A IA NÃO sai mais da conversa aqui. Antes o lead ia pra atendimento humano
    // e, se o gerente não assumia, o cliente ficava falando sozinho — caso real
    // (APROVE, 09/10, Ananias): mandou as fotos do Corsa às 22:16, escreveu mais
    // duas mensagens e no dia seguinte "Viu carrinho? Tá respondendo bem? Fala
    // comigo." sem resposta nenhuma. Agora o gerente é avisado, a IA diz que
    // avisa quando tiver a resposta e segue atendendo.
    const jaAguardaAvaliacao = /pr[ée]-avalia[çc][ãa]o de troca/i.test(String((lead as any).instrucao_pendente ?? ""));
    const respFoto = jaAguardaAvaliacao
      ? "Recebi mais essas! 📸 Já juntei com as outras pro nosso avaliador."
      : "Recebi suas fotos! 📸 Já passei pro nosso avaliador e assim que ele me retornar eu te aviso por aqui. Enquanto isso, se tiver alguma dúvida, é só falar. 😊";
    await sendText(phone, respFoto);
    await supabaseAdmin.from("mensagens").insert({
      lead_id: lead.id, content: respFoto, remetente: "agente",
    });

    await supabaseAdmin.from("leads").update({
      instrucao_pendente: carroDaFotoDoCliente
        ? `Cliente enviou fotos de um ${carroDaFotoDoCliente} para pré-avaliação de troca.`
        : "Cliente enviou fotos do veículo para pré-avaliação de troca.",
      instrucao_pendente_desde: (lead as any).instrucao_pendente_desde ?? new Date().toISOString(),
    }).eq("id", lead.id);

    // Um alerta por avaliação pendente — o segundo lote de fotos não avisa de novo.
    if (gerentePhone && !jaAguardaAvaliacao) {
      const veiculoLabelFoto = veiculoPrincipal ? `\n🚗 Interesse: ${veiculoPrincipal.marca} ${veiculoPrincipal.modelo}` : "";
      await sendAlertComLink(gerentePhone,
        `📸 *Fotos para avaliação*\n\n👤 ${lead.nome || phone}\n📱 Número: +${phone}${veiculoLabelFoto}` +
        `${carroDaFotoDoCliente ? `\n🔄 Na troca: ${carroDaFotoDoCliente}` : ""}` +
        `\n\n👉 Cliente enviou fotos do carro para pré-avaliação de troca. Ele está aguardando o retorno — a IA segue atendendo enquanto isso. Assuma a conversa para passar a avaliação.`,
        phone
      ).catch(() => {});
    }

    console.log(`📸 [Pré-avaliação] ${phone} — fotos recebidas, ${jaAguardaAvaliacao ? "avaliação já pendente (sem novo alerta)" : "alerta disparado (entrega: ver [Alerta])"}, IA segue atendendo`);
    if (lead?.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 10d. Financiamento → coleta entrada, CPF e data de nascimento ────────────
  // A IA não fala de condição de crédito (ver lib/financiamento-coleta): quem
  // escreve a resposta são modelos fixos. O Gemini entra só pra LER a mensagem
  // (lib/financiamento-entender) — classificar e extrair — porque regex sozinha
  // respondia pergunta com lista de dados e abria coleta em frase que só citava
  // "financeira".
  // Detectou o assunto → pede os três dados. Coleta aberta → cada mensagem com
  // dado é absorvida e só o que falta é cobrado. Completou → vai pro
  // gerente/financeiro e o lead entra em atendimento humano. Travou (3 turnos
  // sem dado novo, pergunta que não sabemos responder, ou a resposta sairia
  // igual à anterior) → também vai pro gerente, com o que já tem.
  // Mensagem que não é do assunto segue o fluxo normal com a coleta aberta.
  // Fora do modo repasse: lá o cliente é lojista e não financia.
  if (lead?.id && !skipSend && !garageConfig?.modo_repasse && mensagemClientePura) {
    // Descrição de mídia ("[Cliente enviou uma imagem: Recibo de pagamento de
    // financiamento…]") é anotação do sistema, não fala do cliente.
    const coletaAtual = await lerColeta(tenantUserId, lead.id);
    // Com a coleta ABERTA, o CPF e a data de nascimento que estão numa IMAGEM
    // (boleto, documento, bilhete escrito à mão) contam como se o cliente
    // tivesse digitado. Só esses dois: CPF passa pelo dígito verificador, e a
    // data só vale se a imagem falar de nascimento (boleto tem vencimento).
    // Valor da imagem NÃO vira entrada (o total do boleto não é entrada).
    // Caso real: APROVE 09/11, Paulo do Civic mandou 3 imagens com o CPF da
    // esposa e a IA pediu "digite o CPF" quatro vezes.
    let dadosDaImagem = "";
    // Print da CNH digital: o próprio app esconde nome e CPF com asteriscos
    // ("CPF 422.***.***-35"). O cliente acha que mandou tudo ("Tá tudo aqui") e a
    // IA só repetia a lista de dados (Bonitão 19/11) — e o Gemini chegou a
    // devolver o nome mascarado pro cliente. Avisa que não dá pra ler.
    let imagemMascarada = false;
    if (coletaAtual) {
      const textoImagem = [...mensagemClientePura.matchAll(/texto na imagem: "([^"]*)"/g)].map((m) => m[1]).join(" ");
      imagemMascarada = /\d{3}\.\*{2,}\.\*{2,}-?\d{0,2}|[A-Za-zÀ-ú]\*{4,}/.test(textoImagem);
      if (textoImagem) {
        const lido = extrairDadosFinanciamento(textoImagem, {});
        const nasc = /nasc|anivers/i.test(textoImagem) ? lido.nascimento : undefined;
        dadosDaImagem = [lido.cpf, nasc].filter(Boolean).join(" ");
        if (dadosDaImagem) console.log(`💳 [Financiamento] ${phone} — dado lido na imagem: ${lido.cpf ? "CPF" : ""}${nasc ? " nascimento" : ""}`);
      }
    }
    const textoFin = `${mensagemClientePura.replace(/\[[^\]]*\]/g, " ")} ${dadosDaImagem}`.replace(/\s+/g, " ").trim();
    const gatilhoFin = !!textoFin && falaDeFinanciamento(textoFin);
    const AVISO_MASCARA = "Esse print da CNH digital esconde o nome e o CPF (aparecem com asteriscos), então não consigo ler daqui. 🙈 ";
    const pedirMascarado = imagemMascarada && !!coletaAtual && !dadosDaImagem;

    // Só o print, sem texto: responde aqui mesmo, pedindo o que falta digitado.
    if (pedirMascarado && !textoFin && coletaAtual) {
      const rotuloM: Record<string, string> = {
        entrada: "💰 quanto pretende dar de *entrada*", nome: "👤 o *nome completo*",
        cpf: "📄 o *CPF*", nascimento: "🎂 a *data de nascimento*",
      };
      const faltaM = faltando(coletaAtual).map((k) => rotuloM[k] ?? k);
      const respM = AVISO_MASCARA + `Me manda digitado aqui, por favor:\n${faltaM.join("\n")}`;
      await sendText(phone, respM);
      await supabaseAdmin.from("mensagens").insert({ lead_id: lead.id, content: respM, remetente: "agente" });
      await invalidateHistory(tenantUserId, lead.id).catch(() => {});
      await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
      console.log(`💳 [Financiamento] ${phone} — print com dados mascarados, pedi digitado`);
      return;
    }

    if (textoFin && (coletaAtual || gatilhoFin)) {
      const ultimaAgenteFin: string =
        historico.filter((h: any) => h.role === "model").slice(-1)[0]?.parts?.[0]?.text ?? "";
      // CPF e nascimento já na mão: a última mensagem do agente pediu SÓ a entrada.
      const soFaltaEntrada = !!(coletaAtual?.cpf && coletaAtual?.nascimento && coletaAtual?.nome && !coletaAtual?.entrada);
      const leituraRegex = extrairDadosFinanciamento(textoFin, {
        soFaltaEntrada,
        temEntrada: !!coletaAtual?.entrada,
        // Só com a coleta aberta: fora dela, "Paulo Adamantina" é nome + cidade.
        faltaNome: !!coletaAtual && !coletaAtual.nome,
      });
      const [entendimento, outroAssuntoLido] = await Promise.all([
        entenderFinanciamento({
          mensagem: textoFin,
          ultimaMsgAgente: ultimaAgenteFin,
          coleta: coletaAtual,
        }),
        outroAssuntoDaMensagem(textoFin),
      ]);
      const decisao = decidirTurno({
        textoFin,
        coletaAtual,
        ultimaMsgAgente: ultimaAgenteFin,
        gatilho: gatilhoFin,
        recusaPorRegex: recusaFinanciamento(textoFin),
        leituraRegex,
        entendimento,
      });

      if (decisao.acao === "desistiu") {
        if (coletaAtual) await encerrarColeta(tenantUserId, lead.id);
        console.log(`💳 [Financiamento] ${phone} — cliente não quer financiar${coletaAtual ? ", coleta encerrada" : ""}; segue pro fluxo normal`);
      } else if (decisao.acao !== "seguir") {
        const coleta = decisao.coleta;
        const destinoFin = financeiroPhone || gerentePhone;
        const veiculoFinTxt = veiculoPrincipal
          ? `${veiculoPrincipal.marca} ${veiculoPrincipal.modelo}${veiculoPrincipal.ano ? ` ${veiculoPrincipal.ano}` : ""}`
          : null;
        let respFin: string;
        let outroAssuntoFin: string | null = null;

        // Nome completo da coleta vale mais que o primeiro nome que a IA anotou.
        const nomeClienteFin = coleta.nome || lead.nome || "Cliente";

        if (decisao.acao === "completa") {
          if (coleta.nome && (!lead.nome || coleta.nome.toLowerCase().startsWith(String(lead.nome).toLowerCase()))) {
            await supabaseAdmin.from("leads").update({ nome: coleta.nome }).eq("id", lead.id);
          }
          // Tenant com simulação automática (CredPro): desde 07/11 a Júlia
          // PERGUNTA ao gerente se consulta nos bancos (lib/gerente-acoes) e,
          // com o resultado, se pode mandar pro cliente. Nada sai sozinho.
          // Sem simulação disponível (desligado, sem banco, sem carro) ou
          // pergunta não entregue → fluxo antigo: dados crus pro gerente.
          const simDisp = await simulacaoDisponivel({
            tenant: tenantUserId, phone, veiculoId: veiculoPrincipal?.id, coleta,
          }).catch((e) => ({ ok: false as const, motivo: String(e?.message ?? e) }));
          const dadosFinTxt =
            `👤 ${nomeClienteFin}\n📱 +${phone}${veiculoFinTxt ? `\n🚗 Interesse: ${veiculoFinTxt}` : ""}` +
            `\n\n💰 Entrada: ${coleta.entrada}${coleta.nome ? "" : "\n👤 Nome completo: pedido ao cliente (vem na conversa)"}\n📄 CPF: ${coleta.cpf}\n🎂 Nascimento: ${coleta.nascimento}`;
          let perguntaFin: string | null = null;
          if (simDisp.ok && destinoFin) {
            perguntaFin = await perguntarAoGerente({
              tenant: tenantUserId,
              leadId: lead.id,
              clientePhone: phone,
              tipo: "simular_financiamento",
              payload: { veiculoId: veiculoPrincipal?.id ?? null, coleta },
              texto: `💳 *Financiamento — ${nomeClienteFin}*\n\n${dadosFinTxt}\n\n🔎 Quer que eu consulte nos bancos cadastrados? Te mostro o resultado antes de mandar pro cliente.`,
              botoes: ["Sim, consultar", "Não, eu faço"],
              destino: destinoFin,
            }).catch(() => null);
          }
          respFin = TEXTO_COLETA_COMPLETA + (coleta.nome ? "" : PEDIDO_NOME_FINAL);
          jobLigouHumano = true;
          await supabaseAdmin.from("leads").update({
            em_atendimento_humano: true,
            status: "QUENTE",
            instrucao_pendente: `Financiamento — fazer simulação. Entrada: ${coleta.entrada} · Nome: ${coleta.nome ?? "pedido ao cliente"} · CPF: ${coleta.cpf} · Nascimento: ${coleta.nascimento}`,
            instrucao_pendente_desde: new Date().toISOString(),
          }).eq("id", lead.id);
          await encerrarColeta(tenantUserId, lead.id);

          // Cloud API com o gerente fora da janela de 24h: modelo transacional
          // próprio ("simulacao_financiamento", UTILITY) — o genérico
          // alerta_gerente a Meta reclassificou como MARKETING (caro e com
          // limite de frequência). Falhou → cadeia normal do sendAlertComLink.
          let finViaTemplate = false;
          if (destinoFin) await setGerenteFoco(tenantUserId, phone).catch(() => {});
          if (perguntaFin) {
            console.log(`💳 [Financiamento] ${phone} — coleta completa, perguntei ao gerente se consulta nos bancos (ação ${perguntaFin})`);
          } else if (destinoFin && !useAvisa && !(await gerenteNaJanela(tenantUserId))) {
            finViaTemplate = await sendMetaTemplate(destinoFin, "simulacao_financiamento", [
              garageConfig?.nome_fantasia || garageConfig?.nome_empresa || "loja",
              // O modelo aprovado não tem campo de nome: vai junto do telefone
              // ("Cliente: +5517… (Adriana Souza)") pra não precisar de outra aprovação.
              coleta.nome ? `${phone} (${coleta.nome})` : phone,
              veiculoFinTxt ?? "não informado",
              coleta.entrada!, coleta.cpf!, coleta.nascimento!,
            ], metaCreds);
          }
          if (!perguntaFin && destinoFin && !finViaTemplate) {
            await sendAlertComLink(destinoFin,
              `💳 *Financiamento — dados pra simulação*\n\n${dadosFinTxt}` +
              `\n\n👉 Faça a simulação e responda o cliente. A IA está em stand-by nesse lead.`,
              phone
            ).catch(() => {});
          }
          if (!perguntaFin) console.log(`💳 [Financiamento] ${phone} — coleta completa (sem simulação automática: ${simDisp.ok ? "pergunta não entregue" : simDisp.motivo}), alerta disparado (entrega: ver [Alerta]), IA em stand-by`);
        } else {
          const { falta, pergunta: perguntaFin } = decisao;
          if (decisao.acao === "escalar") {
            respFin = TEXTO_COLETA_ESCALADA;
            const rotulo: Record<string, string> = { entrada: "entrada", nome: "nome completo", cpf: "CPF", nascimento: "data de nascimento" };
            const jaTem = [
              coleta.entrada ? `Entrada: ${coleta.entrada}` : null,
              coleta.nome ? `Nome: ${coleta.nome}` : null,
              coleta.cpf ? `CPF: ${coleta.cpf}` : null,
              coleta.nascimento ? `Nascimento: ${coleta.nascimento}` : null,
            ].filter(Boolean).join(" · ") || "nada ainda";
            const faltaTxt = falta.map((k) => rotulo[k] ?? k).join(", ");
            const ultimaCli = textoFin.slice(0, 160);
            jobLigouHumano = true;
            await supabaseAdmin.from("leads").update({
              em_atendimento_humano: true,
              status: "QUENTE",
              instrucao_pendente:
                `Financiamento — a coleta automática não fechou. Já tem: ${jaTem}. Falta: ${faltaTxt}. Última mensagem: "${ultimaCli}"`,
              instrucao_pendente_desde: new Date().toISOString(),
            }).eq("id", lead.id);
            await encerrarColeta(tenantUserId, lead.id);
            if (destinoFin) {
              await sendAlertComLink(destinoFin,
                `💳 *Financiamento — cliente precisa de você*\n\n👤 ${nomeClienteFin}\n📱 +${phone}${veiculoFinTxt ? `\n🚗 Interesse: ${veiculoFinTxt}` : ""}` +
                `\n\nEle quer simular, mas a coleta automática não fechou.` +
                `\n✅ Já informou: ${jaTem}\n⏳ Falta: ${faltaTxt}\n💬 Última mensagem: "${ultimaCli}"` +
                `\n\n👉 Assuma a conversa. A IA está em stand-by nesse lead.`,
                phone
              ).catch(() => {});
            }
            console.log(`💳 [Financiamento] ${phone} — coleta travou (semProgresso=${coleta.semProgresso}, pergunta=${perguntaFin ?? "-"}), passou pro gerente`);
          } else {
            respFin = (pedirMascarado ? AVISO_MASCARA : "") + decisao.resposta;
            // A mesma mensagem perguntou outra coisa ("tem Palio?", "é automático?"):
            // a coleta responde a parte dela e o Gemini responde o resto logo em
            // seguida. Antes a pergunta sumia (Bonitão 19-20/11: "tem Palio ou
            // Astra 2010, sem entrada?" → só "Anotei a entrada").
            outroAssuntoFin = outroAssuntoLido;
            await salvarColeta(tenantUserId, lead.id, coleta);
            console.log(`💳 [Financiamento] ${phone} — coleta ${coletaAtual ? "em andamento" : "iniciada"}, falta: ${falta.join(", ")}${perguntaFin ? `, pergunta=${perguntaFin}` : ""}`);
          }
        }

        await sendText(phone, respFin);
        await supabaseAdmin.from("mensagens").insert({
          lead_id: lead.id, content: respFin, remetente: "agente",
        });
        await invalidateHistory(tenantUserId, lead.id).catch(() => {});
        if (outroAssuntoFin) {
          console.log(`💳 [Financiamento] ${phone} — coleta respondida; segue pro Gemini com o outro assunto: "${outroAssuntoFin}"`);
          userMessage = `${userMessage}
[SISTEMA: a parte de financiamento desta mensagem JÁ foi respondida na mensagem anterior. Responda SÓ isto, curto: ${outroAssuntoFin}. Não fale de financiamento, entrada, CPF, simulação nem peça dados.]`;
          historico.push({ role: "model", parts: [{ text: respFin }] });
        } else {
          await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
          return;
        }
      }
    }
  }

  // Este job só passou do 4c porque trazia dado pra coleta de financiamento. Se
  // o 10d não o consumiu, a mensagem já foi respondida por outro job: para aqui.
  if (rajadaSoColeta && lead?.id) {
    await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 11. Enviar Foto ─────────────────────────────────────────────────────────
  // Detecção robusta de pedido de foto:
  // 1. Verbo de intenção (radicais cobrem conjugações: manda/mandar/mandou, envia/enviar/enviou…)
  // 2. + palavra foto/fotos/imagem/imagens
  // 3. NÃO casa exclusões (comentários sobre foto já vista, pedido de documento, etc.)
  //
  // Bug anterior: regex usava `\b(envia)\b` que falha em "enviar fotos" porque a→r
  // não tem word boundary. Cliente pedia "Consegue me enviar fotos" 4× e o sistema
  // ignorava. Agora aceita radicais com sufixo opcional (`envi[aoui]r?`).
  const temIntencaoFoto =
    (/\b(mand[aoui]r?|envi[aoui]r?|pass[aoui]r?|most[rt][aoui]r?|consegu[ei]|consigo|pod[ei]r?[ia]?|poderia|posso|prec[ei]s[aoi]|quer[oei]a?|queri[ae]|gostari[ae]|t[êe]m?|tem como|d[áa]\s+pra|d[áa]\s+para|posso ver|quero ver|ver as|cad[eê]|onde\s+est[aá]|me\s+v[eê])\b/i
      .test(mensagemLower) &&
    /\b(foto|fotos|imagem|imagens)\b/i.test(mensagemLower)) ||
    // "vê umas fotos dessa van pra mim?" — "vê" acentuado não fecha \b (o \b do
    // JS é ASCII) e o pedido passava batido; a IA só perguntou "quer ver as
    // fotos?" e no dia seguinte o follow-up perguntou de novo (APROVE 20/10).
    /(^|[\s,])v[eê]\s+(umas?|as|algumas?|a)\s+(foto|fotos|imagem|imagens)\b/i.test(mensagemLower);
  // "Somente foto", "só as fotos", "pode ser foto" (resposta a "quer ver as fotos
  // ou agendar visita?") — antes só valia "foto" sozinho e a IA respondeu "as
  // fotos estão a caminho" sem nada sair (APROVE 27/10, 556796111874).
  const mensagemSoFoto =
    /^(?:s[oó]|somente|apenas|pode\s+ser|prefiro|quero)?\s*(?:as?\s+|umas?\s+)?(foto|fotos|imagem|imagens)\s*(?:mesmo|por\s+enquanto|primeiro)?[.!?]*$/.test(mensagemLower.trim()) ||
    // Cliente avisando que a foto prometida não chegou é pedido de foto, não
    // assunto pra "vou checar com a equipe" (mesmo caso, 28/10 08:11).
    /\bn[ãa]o\s+(?:me\s+)?(?:chegou|chegaram|veio|vieram|recebi)\b[^.!?\n]{0,30}\b(foto|fotos|imagem|imagens)\b/.test(mensagemLower);
  const gatilhosFoto = [
    "manda foto", "tem foto", "tem imagem",
    "manda a foto", "manda as foto", "me manda a foto", "me envia a foto", "envia a foto",
    "envia as foto", "me passa a foto", "me passa as foto",
    "mandar foto", "mandar fotos", "enviar foto", "enviar fotos",
    "preciso de foto", "preciso de fotos", "queria foto", "queria fotos",
    "gostaria de foto", "gostaria de fotos",
    // "material" é como o GARAGEIRO pede foto+vídeo — não fala "foto", fala
    // "manda o material". Sem isso o passo 11 nem rodava e o Gemini prometia
    // envio que nunca acontecia (caso Marcos 10/08 08:04: "Manda o material" →
    // "Certo, estou te enviando as fotos e o vídeo" → nada saiu).
    "material", "manda tudo", "me manda tudo", "envia tudo", "me envia tudo", "quero tudo",
  ];
  // "quero ver" e "ver o carro" removidos — são frases de visita presencial, não pedido de foto
  const exclusoesFoto = [
    "documento", "crlv", "nota fiscal", "laudo", "manual", "revisão",
    "historico", "histórico", "comprovante", "licenciamento",
    "pessoalmente", "na loja", "em pessoa", "ir lá", "vou lá", "visitar",
    // comentários sobre foto já vista — não é pedido de envio
    "gostei", "essa foto", "nessa foto", "aquela foto", "essa imagem", "pelo foto",
    // tirar foto na loja (cliente perguntando se PODE tirar uma foto)
    "tirar foto", "tirar uma foto", "tirei foto",
    // "material" virou gatilho ("manda o material"), mas garageiro também usa a
    // palavra pra estofado — "qual o material do banco?" é pergunta, não pedido.
    "qual o material", "qual material", "que material", "material do banco", "material dos banco",
  ];

  // ── 11b. Enviar Vídeo ───────────────────────────────────────────────────────
  const gatilhosVideo = [
    "vídeo", "video", "ver o video", "manda o video", "tem video",
    "filmagem", "ver o vídeo", "manda o vídeo", "tem vídeo",
    "manda o vídeo", "envia o vídeo", "envia o video", "me manda o video", "me manda o vídeo",
  ];

  // Confirmação ("sim/pode/ok/quero sim/manda aí") é válida somente se a msg anterior
  // do cliente OU do agente mencionou foto/vídeo.
  //
  // Bug anterior: regex `^(sim|quero|...)$` exigia match exato. "Quero sim" tem 2 palavras
  // → falhava. Cliente Denize disse "Quero sim" depois do agente perguntar "Quer ver as fotos?"
  // e o sistema não enviou foto. Gemini alucinou "Aqui estão!" sem mídia.
  //
  // Fix: aceitar mensagem CURTA (≤ 6 palavras) que contenha palavra positiva E não tenha
  // palavra interrogativa (que indicaria mudança de assunto, ex: "Quero saber o preço").
  // "preciso" saiu da lista de positivas em 17/09: é palavra de NECESSIDADE, não
  // de consentimento. "Só preciso da estrada pra trabalho" (6 palavras, passava no
  // limite) virava confirmação e, como o agente tinha citado foto antes, disparou
  // um despejo de 18 fotos do carro errado. Quem quer mídia diz sim/manda/pode.
  const msgConfirmacao = (() => {
    const msg = userMessage.trim();
    const palavras = msg.split(/\s+/);
    if (palavras.length > 6) return false; // msgs longas não são confirmação simples
    // Aceita variações com letras repetidas no final ("Simm", "Mandaa", "Okkk", "Issoo")
    // que são comuns em chat informal. Antes "Simm" não casava com \bsim\b porque
    // "mm" quebra a word boundary depois de "sim". Agora aceita repetição.
    // Caso real: Valdene (5516999778070) disse "Simm" depois de "Quer ver as fotos?"
    // e o sistema não enviou.
    const temPositiva = /\b(s[ií]m+|envi[ae]+|envia+r|mand[ae]+|manda+r|enviar+|pod[ei]+|quer[oei]+a?|queri[ae]+|gostari[ae]+|vai+|clar[oa]+|ok+|okay+|isso+|bora+|aham+|uhum+|positivo+|cert[oa]+|t[áa]\s*bom|com\s+certeza|por\s+favor|please)\b/i.test(msg);
    const temInterrogativa = /\b(quanto|qual|como|onde|por\s*qu[eê]|porqu[eê]|porque|quando|cad[eê]|aceita|tem\s+como|d[áa]\s+pra)\b/i.test(msg) || msg.includes("?");
    // "Vou te mandar" NAO e "me manda": e o CLIENTE avisando que VAI enviar as
    // fotos DO CARRO DELE (troca). Casava em `manda+r`, virava confirmacao e,
    // como o agente tinha acabado de pedir fotos do carro dele, o sistema
    // despejou 11 fotos da Saveiro da LOJA em cima do cliente. Caso real
    // (APROVE 21/09, 5518996731212): ele respondeu "Voces me mandaram as fotos
    // da saveiro". Quem pede midia usa imperativo ("manda", "pode mandar");
    // sujeito em 1a pessoa ("vou te mandar", "ja te mando", "mandei") e o oposto.
    const clienteVaiEnviar =
      /\b(vou|vou te|estou|ja|j[aá])\s+(te\s+)?(mandar|mando|enviar|envio|passar|passo)\b/i.test(msg) ||
      /\bte\s+(mando|envio|mandei|enviei)\b/i.test(msg) ||
      /\b(mandei|enviei|mandando|enviando)\b/i.test(msg);
    if (clienteVaiEnviar) return false;
    return temPositiva && !temInterrogativa;
  })();
  // Strip prefixo de anúncio também da mensagem anterior (evita falso clientePediuFotoAntes
  // quando a msg CTWA anterior tinha "fotos" no texto do link, ex: "Confira as fotos do HR-V")
  const ultimaMsgClienteRaw = historico.filter((h: any) => h.role === "user").slice(-2, -1)[0]?.parts?.[0]?.text ?? "";
  const ultimaMsgCliente = semBlocosDeContexto(ultimaMsgClienteRaw).trim().toLowerCase();
  const clientePediuFotoAntes = gatilhosFoto.some((g) => ultimaMsgCliente.includes(g));
  const clientePediuVideoAntes = gatilhosVideo.some((g) => ultimaMsgCliente.includes(g));

  // Agente ofereceu foto/vídeo nas últimas mensagens? ("Quer ver as fotos?", "Posso mandar o vídeo?")
  // Cobre o caso: agente oferece → cliente responde "Sim" → clientePediuFotoAntes seria false
  // Varre as últimas 3 msgs do agente (não só a última) pois após envio de fotos a msg mais recente
  // pode ser uma legenda como "📷 Polo Track" que não contém a palavra "foto".
  const ultimasMsgsAgente = historico
    .filter((h: any) => h.role === "model")
    .slice(-3)
    .map((h: any) => h.parts?.[0]?.text ?? "")
    .join(" ");
  const agenteMencionouFoto  = /\b(foto|fotos|imagem|imagens)\b/i.test(ultimasMsgsAgente);
  const agenteMencionouVideo = /\bv[íi]deo\b/i.test(ultimasMsgsAgente);

  // Desambiguação foto×vídeo na confirmação ("sim/manda"): se a ÚLTIMA mensagem do
  // agente ofereceu VÍDEO (e não foto), a confirmação é pra VÍDEO — não deve cair na
  // foto só porque "foto" apareceu em alguma das 3 últimas msgs.
  // (bug recorrente: agente oferece vídeo, cliente diz "sim", sistema manda foto.)
  const ultimaMsgAgenteSozinha = historico.filter((h: any) => h.role === "model").slice(-1)[0]?.parts?.[0]?.text ?? "";
  const ultimaOfertaVideo = /\bv[íi]deo\b/i.test(ultimaMsgAgenteSozinha);
  const ultimaOfertaFoto  = /\b(foto|fotos|imagem|imagens)\b/i.test(ultimaMsgAgenteSozinha);
  const confirmacaoVideo  = ultimaOfertaVideo && !ultimaOfertaFoto;

  // "Sim" só vira pedido de foto se a ÚLTIMA fala do agente falava de foto.
  // Olhar as 3 últimas pegava oferta velha: o agente ofereceu fotos do Uno,
  // depois listou "Palio, Gol e KTM" sem falar em foto, a cliente respondeu
  // "Sim" e saíram 17 fotos do Gol (APROVE, 09/10). Legenda de mídia ("📷 Gol
  // (3/17)", "🎥 ...", "Ver na vitrine...") não conta como fala.
  const ultimaFalaAgente = historico
    .filter((h: any) => h.role === "model")
    .map((h: any) => String(h.parts?.[0]?.text ?? ""))
    .filter((t: string) => t.trim() && !/^\s*(📷|🎥|Ver na vitrine)/.test(t))
    .slice(-1)[0] ?? "";
  // Agente PEDINDO as fotos do carro do cliente não é oferta de foto do estoque.
  // "Pode me enviar fotos dele para uma pré-avaliação?" → "Sim" despejou 13
  // fotos + vídeo de uma S10 em quem só ia mandar as fotos do Cruze dele
  // (APROVE, 09/10, Rafael). "me envia/manda" = pra mim; oferta é "te envio",
  // "quer ver as fotos?".
  const agentePediuFotoDoCliente =
    /\bme\s+(envi|mand|pass)\w*\s+(as\s+|umas\s+|algumas\s+)?fotos?\b/i.test(ultimaFalaAgente) ||
    /\bfotos?\s+d[oa]\s+(seu|sua|teu|tua)\b/i.test(ultimaFalaAgente) ||
    /\baguard\w*\s+(as\s+)?fotos?\b/i.test(ultimaFalaAgente) ||
    /pr[ée]-avalia[çc][ãa]o/i.test(ultimaFalaAgente);
  const ultimaFalaOfereceuFoto =
    /\b(foto|fotos|imagem|imagens)\b/i.test(ultimaFalaAgente) && !agentePediuFotoDoCliente;
  // Replay de 30 dias (APROVE + Carmatti): de 117 confirmações vagas que
  // dispararam fotos, 26 respondiam outra coisa — "Ok" pro endereço, "OK
  // obrigado", "Amanhã falo com vc ok", "Me manda a localização".
  // Imperativo de envio ("manda do Voyage pra mim") segue valendo com a oferta
  // em qualquer das 3 últimas falas — desde que não peça outra coisa.
  const pedeEnvioDeMidia =
    /\b(mand[ae]|envi[ae]|mostr[ae])\b/i.test(userMessage) &&
    !/(localiza|endere[çc]|proposta|simula|valor|pre[çc]o|contato|n[úu]mero|telefone|ficha|tabela|parcela)/i.test(userMessage);
  const confirmouOfertaDeFoto = ultimaFalaOfereceuFoto || (pedeEnvioDeMidia && agenteMencionouFoto);

  // Continuação implícita: "e da ranger?", "e o gol?", "e a strada?" após pedido de foto anterior
  // O cliente não repete a palavra "foto" mas está claramente continuando o pedido anterior
  // Exclusão: se a mensagem contém palavra de vídeo ("e tem vídeo?"), NÃO é continuação de foto
  const continuacaoFoto =
    clientePediuFotoAntes &&
    /^(e\b|e\s+(a|o|da|do|de|dos|das|tem)\b)/i.test(userMessage.trim()) &&
    !gatilhosVideo.some(g => mensagemLower.includes(g));

  // Detecta pedido de fotos de MÚLTIPLOS carros ("dos dois", "de ambos", "de cada um").
  // NÃO usar "deles"/"delas": na fala brasileira viram singular o tempo todo
  // ("a cabine delas" = "a cabine dela") e causavam falso positivo — o sistema
  // mandava a capa de 4 carros diferentes quando o cliente pedia fotos de UM só.
  // Caso real (Carmatti/Waldemir): "ver como é a cabine delas" → enviou Strada +
  // Saveiro + Palio + Voyage. Os gatilhos abaixo são inequívocos de plural.
  const pedindoFotosMultiplos = /\b(dos dois|das duas|de ambos|de todos|de cada|de cada um|de todos eles|os dois|as duas)\b/i.test(mensagemLower);

  // Cliente pede PARTE ESPECÍFICA do carro (interna, externa, motor, painel, etc).
  // Inclui variações coloquiais: "interna" (cliente Gabriel disse), "interno",
  // "internos", "intern", "fotos de dentro", etc.
  // Caso real: Gabriel (5517991046403) — agente perguntou "Quer ver alguma parte
  // específica?" → cliente: "Interna dele vcs tem ?" → sistema não enviou.
  // ...mas cliente DESCREVENDO o carro dele pra troca cita as mesmas partes:
  // "Pega Strada hard working 2019, interna preta, banco no couro, pneus novos"
  // virou pedido de foto (interna/banco/pneus) e saíram 16 fotos da Fiorino da
  // loja (APROVE 20/10, Luiz). Pedido de parte é curto ou pergunta; descrição de
  // troca fala "pega/aceita/meu/minha/tenho" ou é um parágrafo afirmativo.
  const descrevendoCarroDele =
    /\b(pega|pegam|pegaria|aceita|aceitam|aceitaria|troca|trocam|meu|minha|tenho|possuo|dou\s+(o|a|meu|minha))\b/i.test(mensagemLower) ||
    (mensagemLower.split(/\s+/).length > 15 && !mensagemLower.includes("?"));
  const pedindoParteCarro = !descrevendoCarroDele && /\b(intern[ao]s?|interior|por\s+dentro|de\s+dentro|painel|bancos?|porta-malas?|bagageiro|porta\s+malas?|motor|de\s+lado|por\s+tr[aá]s|tras[ei]ra|de\s+frente|frente|farol|far[oó]is|rod[ao]s?|pneus?|c[aâ]mbio|cambio|volante|teto|capo|cap[oô])\b/i.test(mensagemLower);

  // Pergunta sobre o ESTADO de uma peça ≠ pedido de foto dela. "Como está o
  // motor? Tem mto retoque?" casava em pedindoParteCarro (por "motor") e, com o
  // agente tendo mencionado fotos, virava despejo de 15 fotos + vídeo + ficha.
  // Reclamação real do Marcos 08/08: "Perguntei sobre retoque vc me enviou as
  // fotos ?????". Quem quer ver pede pra ver; quem pergunta "como está" quer texto.
  // ⚠️ Sem \b em volta de trecho acentuado: o \b do JS é ASCII, então "está " e
  // "é " NÃO produzem boundary e a regex falhava justamente em "Como está os
  // pneus?" e "Motor é bom?". \b só onde as bordas são ASCII.
  const perguntaSobreEstado =
    /(como\s+(est[áa]|ta|t[áa])|est[áa]\s+(bom|ruim|ok|inteiro)|[ée]\s+bom|t[áa]\s+bom|tem\s+(muito|mto|algum|alguma)|\bprecisa\b|\bfunciona\b|\bbate\b|\bbarulho\b|\bvazamento\b|\bconsumo\b|\bquantos?\b|\bqual\b)/i
      .test(mensagemLower);

  // A IA ofereceu reenviar ("se não chegaram, me avisa que mando as fotos de novo").
  const querFotoDeNovo =
    /mando\s+(?:as\s+fotos\s+)?de\s+novo/i.test(ultimaMsgAgenteSozinha) &&
    (/n[ãa]o\s+(?:chegou|chegaram|recebi|apareceu|apareceram|carregou|carregaram|abriu|abriram|veio|vieram)|de\s+novo|\bmanda|reenvi/i.test(mensagemLower) ||
      /^n[ãa]o[\s!.]*$/i.test(mensagemLower));

  const clientePediuFoto =
    querFotoDeNovo ||
    (temIntencaoFoto || mensagemSoFoto || gatilhosFoto.some((g) => mensagemLower.includes(g)) ||
      // Não ativar por confirmação vaga ("Ok/Sim") se há instrucao_pendente: o "Ok" pode
      // ser apenas um acuse de "entendi, vou aguardar" e não consentimento para mídia.
      (msgConfirmacao && (clientePediuFotoAntes || confirmouOfertaDeFoto) && !lead?.instrucao_pendente && !confirmacaoVideo) || continuacaoFoto ||
      // Cliente pediu parte específica E agente mencionou foto recentemente → envia foto
      // (a menos que ele esteja perguntando o ESTADO da peça, não pedindo pra ver)
      (pedindoParteCarro && agenteMencionouFoto && !perguntaSobreEstado)) &&
    !exclusoesFoto.some((e) => mensagemLower.includes(e));

  let fotoEnviada = false;
  // Pediu foto, mas o pacote desse carro já foi há pouco: NÃO é "sem foto" (APROVE 70fcc691, 30/11).
  let fotosJaEnviadasAntes = false;
  // Fotos + vídeo completos (item abaixo) já são o padrão pra todo tenant desde
  // que o pedido do Marcos Repasse foi generalizado. `envio_material_completo`
  // agora só controla o extra específico dele: mandar a FICHA do carro em
  // texto depois da mídia (ver bloco "11c" mais abaixo).
  const materialCompleto = garageConfig?.envio_material_completo === true;
  let veiculoDaFoto: Vehicle | null = null;

  if (clientePediuFoto) {
    // Pedido de múltiplos: envia fotos de todos os veículos do contexto
    // Foto: veiculoPrincipal tem prioridade sobre hitsTextuais — a menos que o cliente
    // pediu explicitamente um carro diferente (clientePediuCarroDiferente = true).
    // Isso evita que adjetivos de cor ("prata é mais bonito") triggem o carro errado.
    // Lógica de seleção do veículo para foto:
    // Prioridade:
    //   1. Veículo nomeado na mensagem encontrado no contexto atual (topVeiculos + veiculoPrincipal)
    //   2. Busca direta no DB sem context boost (findVehicleForMedia)
    //   3. hitsTextuais[0] da busca principal
    //   4. veiculoPrincipal (carro em foco)
    let veiculosParaFoto: Vehicle[];
    if (pedindoFotosMultiplos) {
      // "os dois" = os que o AGENTE acabou de oferecer. topVeiculos vem da busca
      // pelo texto do cliente, que aqui não nomeia carro nenhum — e devolvia os 4
      // primeiros do estoque.
      const ofertados = ultimaMsgAgenteSozinha
        ? await veiculosCitadosNoTexto(ultimaMsgAgenteSozinha, tenantUserId)
        : [];
      if (ofertados.length >= 2) {
        console.log(`📸 [Foto] Vários — carros que o agente ofereceu: ${ofertados.map(v => `${v.marca} ${v.modelo}`).join(" | ")}`);
      }
      veiculosParaFoto = (ofertados.length >= 2 ? ofertados : topVeiculos).slice(0, 4);
    } else {
      // 1. Tenta achar o carro mencionado dentro dos veículos já em contexto
      const msgNorm = mensagemClientePura
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

      const veiculosContexto = [
        ...topVeiculos,
        ...(veiculoPrincipal && !topVeiculos.some(v => v.id === veiculoPrincipal!.id)
          ? [veiculoPrincipal] : []),
      ];

      const toNorm = (s: string) =>
        s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

      // Detecta ano mencionado na mensagem (1990-2035)
      // Crucial para "tem fotos desse 2023?" quando o agente ofereceu Polo 2023/2024 e Polo 2025/2026
      const yearMatch = msgNorm.match(/\b((?:19|20)\d{2})\b/);
      const yearToken = yearMatch ? yearMatch[1] : null;

      // Scoring ponderado, imune a inconsistência de cadastro entre marca/modelo:
      //
      //   - Concatena marca + modelo + versao em uma string única e usa palavras
      //     DEDUPLICADAS para evitar viés de quem cadastrou "Polo" 2x no banco vs
      //     quem cadastrou só 1x. Ex: lojista A salva marca=POLO TRACK, modelo=Track
      //     1.0; lojista B salva marca=VW, modelo=Polo Track 1.0 — antes B ganhava
      //     mais pontos só por capricho de cadastro.
      //
      //   - Ano: tenta campo numérico (ano/ano_modelo) primeiro; se não bater, faz
      //     fallback no texto do nome completo — cobre casos em que o lojista
      //     digitou o ano só no modelo/versão e deixou o campo numérico vazio.
      //
      //   - Boost leve do veiculoPrincipal (+5) só serve como tiebreaker para
      //     referências vagas ("desse"). Não rouba match de modelo (+50).
      const scoreVeiculo = (v: Vehicle): number => {
        let score = 0;
        const nomeCompleto = toNorm(
          `${v.marca ?? ""} ${v.modelo ?? ""} ${(v as any).versao ?? ""}`,
        );

        // Ano: campo numérico → fallback no texto
        if (yearToken) {
          const anoModelo = String((v as any).ano_modelo ?? v.ano ?? "");
          const ano = String(v.ano ?? "");
          if (anoModelo === yearToken || ano === yearToken) {
            score += 100;
          } else if (nomeCompleto.includes(yearToken)) {
            score += 100;
          }
        }

        // MARCA vale menos que MODELO. Com peso unificado, "tô atrás de um carro
        // da Hyundai" somava 50 (o piso) e levava um Hyundai qualquer: a Joice
        // veio do anúncio do HB20X Premium 2015 e recebeu as fotos do HB20
        // Comfort 2024 (APROVE 18/09). Marca sozinha agora fica ABAIXO do piso —
        // continua servindo de desempate, não de seleção.
        const palavrasModelo = new Set(
          toNorm(`${v.modelo ?? ""} ${(v as any).versao ?? ""}`)
            .split(/\s+/)
            .filter((w) => w.length >= 3),
        );
        const palavrasMarca = new Set(
          toNorm(v.marca ?? "")
            .split(/\s+/)
            .filter((w) => w.length >= 3 && !palavrasModelo.has(w)),
        );
        // Palavra curta (3-4 letras) só conta inteira: sem isso "aut" casava com
        // "automático" e "gol" com "golf" — match de graça em qualquer frase.
        const bateNaMsg = (w: string) =>
          w.length >= 5
            ? msgNorm.includes(w)
            : new RegExp(`(^|[^a-z0-9])${w}([^a-z0-9]|$)`).test(msgNorm);
        for (const w of palavrasModelo) {
          if (bateNaMsg(w)) score += 50;
        }
        for (const w of palavrasMarca) {
          if (bateNaMsg(w)) score += 20;
        }

        if (veiculoPrincipal && v.id === veiculoPrincipal.id) score += 5;
        return score;
      };

      const scoredContexto = veiculosContexto
        .map(v => ({ v, score: scoreVeiculo(v) }))
        // PISO 50 = pelo menos UMA palavra do nome (ou o ano) apareceu na mensagem.
        // Com `> 0` o boost de +5 do veiculoPrincipal (que e so criterio de desempate)
        // bastava pra ele "ganhar" sozinho — entao TODA mensagem sem nome de carro
        // parava aqui no carro velho e os passos 2 e 3 abaixo nunca rodavam. Era isso
        // que fazia a IA mandar foto de outro carro desde sempre. Caso real (APROVE,
        // 16/09, Thalita): agente ofereceu a Strada Ranch, cliente disse "Tem foto?",
        // log "Selecionado por match de nome (score=5)" -> Strada Freedom do anuncio.
        .filter(({ score }) => score >= 50)
        .sort((a, b) => b.score - a.score);

      const veiculoNomeado = scoredContexto[0]?.v;

      if (veiculoNomeado) {
        console.log(`📸 [Foto] Selecionado por match de nome (score=${scoredContexto[0].score}): ${veiculoNomeado.marca} ${veiculoNomeado.modelo} (id: ${veiculoNomeado.id})`);
        veiculosParaFoto = [veiculoNomeado];
      } else {
        // 2. Busca direta no DB — só quando a mensagem nomeia um carro específico
        // Usa apenas o texto digitado pelo cliente (sem contexto de anúncio injetado)
        // para evitar que tokens do link preview identifiquem o carro errado em mensagens vagas
        const msgSemContexto = semBlocosDeContexto(userMessage).trim();
        const midiaBruta = msgSemContexto ? await findVehicleForMedia(msgSemContexto, tenantUserId) : null;
        // Sem esta trava, mensagem que não cita carro nenhum ainda voltava com um:
        // "Tá bom" -> Fox e "Só preciso da estrada pra trabalho" -> Tucson (17/09),
        // 18 fotos do carro errado em cada uma.
        const midiaNomeada = midiaBruta && modeloBateNoTexto(midiaBruta.modelo, msgSemContexto) ? midiaBruta : null;
        // Dois do mesmo modelo: "manda as fotos do gol" com o Gol MSI do anúncio em
        // foco devolvia o Gol Trendline 2015 (o primeiro que a busca acha) — APROVE
        // 20/10. Se o carro em foco bate no texto tão bem quanto, fica o carro em foco.
        const veiculoMidia =
          midiaNomeada && veiculoPrincipal && midiaNomeada.id !== veiculoPrincipal.id &&
          palavrasDoModeloNoTexto(veiculoPrincipal.modelo, msgSemContexto) >=
            palavrasDoModeloNoTexto(midiaNomeada.modelo, msgSemContexto)
            ? veiculoPrincipal
            : midiaNomeada;

        // 3. Pedido de foto que não nomeia carro ("sim", "tem fotos?") — a pista de
        // qual carro está viva só no que o PRÓPRIO AGENTE ofereceu por último, não
        // no texto do cliente (que não nomeia nada). Sem isso cai direto no
        // veiculoPrincipal, que só migra pro carro novo DEPOIS que uma foto dele é
        // enviada (linha ~2828 abaixo) — ou seja, fica sempre um passo atrasado.
        // Caso real (APROVE, 03/09): agente ofereceu "fotos do Jeep Renegade",
        // cliente respondeu "Sim", sistema mandou foto do KWID Zen (carro do
        // anúncio original, ainda gravado como veiculoPrincipal).
        // Busca no BANCO INTEIRO (não em `veiculosContexto`) por dois motivos:
        // 1) `hybridVehicleSearch` some cedo pra mensagem puramente conversacional
        //    ("sim" é CONVERSATIONAL_ONLY) e devolve só `[veiculoPrincipal]` como
        //    topVeiculos — ou seja, o Renegade que o agente citou nem chega a
        //    entrar em `veiculosContexto` pra essa mensagem.
        // 2) `findVehicleForMedia` já tem fuzzy-correction de typo testada — não
        //    reinventar isso aqui.
        // 16/09: a MESMA armadilha aparece sem confirmação vaga nenhuma. O cliente
        // recusou o carro do anúncio ("Gostaria de mais novo"), o agente ofereceu o
        // HB20 Comfort 2024 e ele perguntou "Tem fotos?" — que não é msgConfirmacao
        // (tem "?") e não nomeia carro — e saíram as 11 fotos do HB20X 2015, o carro
        // que ele tinha acabado de recusar. Todo pedido de foto que não nomeia carro
        // tem a pista viva só na oferta do agente, seja ele "sim" ou "tem fotos?".
        // Antes de procurar carro na fala do agente, tira o que e do CLIENTE.
        // "Manda as fotos da SUA Saveiro pra gente avaliar" fala do carro da
        // troca — mas a loja tinha uma Saveiro no patio, a busca achou a do
        // estoque e o cliente recebeu 11 fotos de um carro que nunca pediu
        // (APROVE 21/09). Possessivo de 2a pessoa ("sua/seu/tua/teu") so
        // aparece quando o agente fala do carro dele; oferta da loja nunca usa.
        const ofertaAgenteTexto = ultimaMsgAgenteSozinha
          .replace(/\b(seu|sua|seus|suas|teu|tua|teus|tuas)\s+[^\s]+(\s+[^\s]+)?/gi, " ");
        const ofertaBruta = (!veiculoMidia && ofertaAgenteTexto.trim())
          ? await findVehicleForMedia(ofertaAgenteTexto, tenantUserId)
          : null;
        // ...com uma trava: findVehicleForMedia casa por token solto (ano, cor,
        // "automático"), e numa frase inteira do agente isso devolve carro errado —
        // "HB20X Premium 1.6 automático 2015, branco" devolvia o Renegade Longitude
        // 2015 (medido). Só aceita se uma palavra do MODELO achado está na frase.
        const ofertaValida =
          ofertaBruta && modeloBateNoTexto(ofertaBruta.modelo, ofertaAgenteTexto)
            ? ofertaBruta
            : null;
        // COR desempata antes de tudo: com duas Toro Freedom 2022 no pátio, uma
        // branca (a do anúncio, em foco) e uma prata, o cliente disse "não queria
        // branco" e a IA ofereceu "outra Toro Freedom 2022 prata" — mas as fotos
        // que saíram foram as da branca (APROVE 21/09, Osmar).
        const corOfertada = corNoTexto(ofertaAgenteTexto);
        let veiculoPorCor: Vehicle | null = null;
        if (corOfertada && ofertaAgenteTexto.trim()) {
          const citados = await veiculosCitadosNoTexto(ofertaAgenteTexto, tenantUserId);
          const daCor = citados.filter((v) => corNoTexto((v as any).cor) === corOfertada);
          if (daCor.length === 1) {
            veiculoPorCor = daCor[0];
            console.log(`📸 [Foto] Cor "${corOfertada}" citada pelo agente — usando ${veiculoPorCor.marca} ${veiculoPorCor.modelo} (${(veiculoPorCor as any).cor})`);
          }
        }
        // Oferta ambígua: "Quer ver as fotos do Gol?" com DOIS Gol no estoque.
        // findVehicleForMedia devolvia o primeiro que achava (Trendline 2015) e o
        // cliente recebeu 17 fotos do carro errado — o do anúncio e da conversa
        // era o Gol MSI 2022, que é o veiculoPrincipal (APROVE 18/09, Cristiane).
        // Se o carro em foco bate na frase do agente pelo menos tão bem quanto o
        // achado, fica o carro em foco. Oferta de carro diferente (Renegade com
        // KWID em foco, 03/09) ou mais específica ("Strada Ranch" com Strada
        // Freedom em foco, 16/09) segue ganhando.
        // PREÇO e ANO também desempatam irmãos do mesmo modelo. Duas Master 2.3 dCi
        // Furgão (2017 e 2022), agente: "A Master 2022 está por R$ 149.990… Quer
        // fotos?", cliente: "me manda foto" — empate de nome, ganhou o carro em foco
        // (a 2017 do anúncio) e saíram 9 fotos da van de 500 mil km (APROVE 17/10).
        let veiculoPorAnoPreco: Vehicle | null = null;
        if (!veiculoPorCor && ofertaAgenteTexto.trim()) {
          const citados = await veiculosCitadosNoTexto(ofertaAgenteTexto, tenantUserId);
          if (citados.length >= 2) {
            const anosNoTexto = new Set(ofertaAgenteTexto.match(/\b(?:19|20)\d{2}\b/g) ?? []);
            const precoNoTexto = (v: any) => {
              const p = Number(v.preco_sugerido);
              return p > 0 && ofertaAgenteTexto.includes(p.toLocaleString("pt-BR", { maximumFractionDigits: 0 }));
            };
            const anoNoTexto = (v: any) =>
              anosNoTexto.has(String(v.ano_modelo ?? "")) || anosNoTexto.has(String(v.ano ?? ""));
            const porPreco = citados.filter(precoNoTexto);
            const porAno = citados.filter(anoNoTexto);
            veiculoPorAnoPreco = porPreco.length === 1 ? porPreco[0] : porAno.length === 1 ? porAno[0] : null;
            if (veiculoPorAnoPreco) {
              const v = veiculoPorAnoPreco as any;
              console.log(`📸 [Foto] ${porPreco.length === 1 ? "Preço" : "Ano"} citado pelo agente separa ${citados.length} ${v.modelo} — usando o ${v.ano_modelo ?? v.ano} (id: ${v.id})`);
            }
          }
        }
        const veiculoOfertaAgente = veiculoPorCor ?? veiculoPorAnoPreco ??
          (ofertaValida && veiculoPrincipal && ofertaValida.id !== veiculoPrincipal.id &&
          palavrasDoModeloNoTexto(veiculoPrincipal.modelo, ofertaAgenteTexto) >=
            palavrasDoModeloNoTexto(ofertaValida.modelo, ofertaAgenteTexto)
            ? veiculoPrincipal
            : ofertaValida);

        if (veiculoMidia) {
          console.log(`📸 [Foto] Selecionado por findVehicleForMedia: ${veiculoMidia.marca} ${veiculoMidia.modelo} (id: ${veiculoMidia.id})`);
        } else if (veiculoOfertaAgente) {
          console.log(`📸 [Foto] Pedido sem carro nomeado — usando o carro que o agente ofereceu por último: ${veiculoOfertaAgente.marca} ${veiculoOfertaAgente.modelo} (id: ${veiculoOfertaAgente.id})`);
        } else if (veiculoPrincipal) {
          console.log(`📸 [Foto] Usando veiculoPrincipal: ${veiculoPrincipal.marca} ${veiculoPrincipal.modelo} (id: ${veiculoPrincipal.id})`);
        } else {
          console.warn(`📸 [Foto] Nenhum veículo identificado para envio de foto — veiculoPrincipal=null, topVeiculos=${JSON.stringify(topVeiculos.map(v => `${v.marca} ${v.modelo}`))}`);
        }
        veiculosParaFoto = veiculoMidia
          ? [veiculoMidia]
          : veiculoOfertaAgente
            ? [veiculoOfertaAgente]
            : veiculoPrincipal
              ? [veiculoPrincipal]
              : [];
      }
    }

    // Detecta se cliente pediu TODAS — usado só pra ajustar a legenda da última foto
    // (ver captionUltima abaixo), não mais pro limite — ver comentário do MAX abaixo.
    const pedindoTodasFotos = /\b(todas?\s+(?:as\s+)?fotos?|manda\s+todas?|pode\s+mandar\s+todas?|quero\s+(?:ver\s+)?todas?|quero\s+ver\s+tudo|ver\s+tudo|me\s+manda\s+todas?)\b/i.test(mensagemLower);

    // Pediu foto = leva TUDO de uma vez, sem conta-gotas — generalizado pra
    // todos os tenants o pedido original do Marcos Repasse (envio_material_completo).
    // Teto de 30 só como sanidade. Com um limite fixo menor e um carro de 17
    // fotos, o agente mandava 15 e ainda dizia "tenho mais 2" — e na mensagem
    // seguinte "foi tudo que temos". O Marcos cobrou a contradição; o mesmo
    // valeria pra qualquer tenant.
    const MAX_FOTOS_POR_VEICULO = 30;

    for (const v of veiculosParaFoto) {
      // Se pedindoFotosMultiplos (vários carros), envia só a capa de cada um.
      // Se for um único carro, envia até MAX_FOTOS_POR_VEICULO fotos.
      const todasFotosRaw: string[] = pedindoFotosMultiplos
        ? [v.capa_marketing_url ?? (v as any).fotos?.[0]].filter(Boolean) as string[]
        : [
            // Capa de marketing primeiro (melhor foto)
            ...(v.capa_marketing_url ? [v.capa_marketing_url] : []),
            ...((v as any).fotos ?? []).filter((f: string) => f !== v.capa_marketing_url),
          ].filter(Boolean);

      if (todasFotosRaw.length === 0) continue;

      // Busca quais fotos JÁ FORAM ENVIADAS pra esse lead/veículo (evita repetir)
      let fotosJaEnviadas = new Set<string>();
      let ultimoEnvioFotoMs = 0;
      if (lead?.id && !pedindoFotosMultiplos) {
        const { data: msgsComMidia } = await supabaseAdmin
          .from("mensagens")
          .select("media_url, created_at")
          .eq("lead_id", lead.id)
          .eq("remetente", "agente")
          .eq("media_tipo", "foto")
          .not("media_url", "is", null);
        fotosJaEnviadas = new Set((msgsComMidia ?? []).map((m: any) => m.media_url).filter(Boolean));
        for (const m of msgsComMidia ?? []) {
          if (!todasFotosRaw.includes((m as any).media_url)) continue;
          const t = new Date((m as any).created_at).getTime();
          if (t > ultimoEnvioFotoMs) ultimoEnvioFotoMs = t;
        }
      }

      // "Manda tudo" é tudo mesmo, na ordem original — MAS se o lead já recebeu
      // o pacote inteiro desse carro, não repete: era isso que fazia cada
      // pergunta seguinte virar outro despejo de fotos. Sem fotos novas, o
      // Gemini responde em texto (que é o que ele queria).
      // Só vale pra pedido logo em seguida: horas depois, "manda foto dele" é o
      // cliente voltando à conversa e as fotos já sumiram lá em cima. Sem isso a
      // IA respondia "vou confirmar as fotos com o pátio" e avisava o gerente à
      // toa (Bonitão 20/11, Sentra: pacote enviado às 20:57, pedido de novo às 08:26).
      const fotosNaoEnviadas = todasFotosRaw.filter(f => !fotosJaEnviadas.has(f));
      const envioRecente = Date.now() - ultimoEnvioFotoMs < 2 * 3600_000;
      // "Não chegou" / "manda de novo" reenvia mesmo em cima.
      const pediuFotoDeNovo = querFotoDeNovo || /\b(?:de novo|novamente|outra vez|reenvi\w+)\b|n[ãa]o\s+(?:chegou|chegaram|recebi|apareceu|apareceram|carregou|carregaram|abriu|abriram)/i.test(mensagemLower);
      if (fotosNaoEnviadas.length === 0 && fotosJaEnviadas.size > 0 && envioRecente && !pediuFotoDeNovo) {
        fotosJaEnviadasAntes = true;
        console.log(`📷 [foto] ${v.marca} ${v.modelo}: pacote completo já enviado a esse lead — não repete.`);
        continue;
      }
      const poolFotos = todasFotosRaw;
      const reenviando = fotosNaoEnviadas.length === 0 && fotosJaEnviadas.size > 0;

      const fotosParaEnviar = poolFotos.slice(0, MAX_FOTOS_POR_VEICULO);
      const temMaisFotos = poolFotos.length > MAX_FOTOS_POR_VEICULO;

      if (reenviando) {
        console.log(`🔁 [foto] Todas as ${todasFotosRaw.length} fotos do ${v.marca} ${v.modelo} já foram enviadas — reenviando.`);
      } else {
        console.log(`📷 [foto] Enviando ${fotosParaEnviar.length}/${todasFotosRaw.length} fotos do ${v.marca} ${v.modelo} (já enviadas: ${fotosJaEnviadas.size})`);
      }

      // Caption da última foto — pensada pra evitar duplicação com a resposta do Gemini
      // que vem DEPOIS. Por isso é mais sucinta. O Gemini complementa naturalmente.
      const carUrl = vitrineUrl ? `${vitrineUrl}/${v.id}` : null;
      const totalFotos = todasFotosRaw.length;
      const restamFotos = poolFotos.length - fotosParaEnviar.length;

      let captionUltima: string | undefined;
      if (reenviando) {
        // Já mandou todas antes — sem caption pra evitar "tenho mais X" mentiroso
        captionUltima = undefined;
      } else if ((pedindoTodasFotos || materialCompleto) && restamFotos === 0) {
        // Cliente pediu TODAS e enviamos tudo — caption simples, sem pergunta extra
        captionUltima = undefined;
      } else if (restamFotos > 0 && !pedindoTodasFotos) {
        // Tem mais fotos disponíveis E cliente não pediu todas — convida pra pedir
        captionUltima = `Tenho mais ${restamFotos} ${restamFotos === 1 ? "foto" : "fotos"} dele. Quer ver alguma parte específica?`;
      } else if (restamFotos === 0 && carUrl && totalFotos > 4) {
        // Mandamos tudo + vitrine como referência (só pra carros com >4 fotos)
        captionUltima = `Ver na vitrine completa: ${carUrl}`;
      }
      // Caso padrão: sem caption — Gemini gera texto livre depois

      for (let i = 0; i < fotosParaEnviar.length; i++) {
        const isUltima = i === fotosParaEnviar.length - 1;
        const caption = isUltima ? captionUltima : undefined;
        try {
          const entregue = await sendImage(phone, fotosParaEnviar[i], caption);
          if (!entregue) {
            // Não grava em `mensagens`: foto que não saiu não pode aparecer no
            // painel como enviada. Aborta o resto do álbum — se a 1ª não foi,
            // as outras 14 também não vão, e cada tentativa é uma chamada.
            console.error(
              `🚨 [foto] Envio NÃO confirmado (${i + 1}/${fotosParaEnviar.length}) de ${v.marca} ${v.modelo} para ${phone} — abortando o álbum`,
            );
            break;
          }
          fotoEnviada = true;
          // Registra a foto no histórico do chat para exibição no painel
          if (lead) {
            try {
              await supabaseAdmin.from("mensagens").insert({
                lead_id: lead.id,
                // Numerado: 13 linhas idênticas "📷 Chevrolet S10" viravam um
                // paredão ilegível no painel (conversa do Lucas 08/08).
                content: caption ?? `📷 ${nomeCarroLimpo(v)} (${i + 1}/${fotosParaEnviar.length})`,
                remetente: "agente",
                media_url: fotosParaEnviar[i],
                media_tipo: "foto",
              });
            } catch (e: any) {
              console.warn("⚠️ Falha ao registrar foto no chat:", e?.message);
            }
          }
        } catch (e) {
          console.warn(`⚠️ Falha ao enviar foto de ${v.marca} ${v.modelo}:`, e);
        }
      }
      if (fotoEnviada && !veiculoDaFoto) veiculoDaFoto = v;
    }

    // Atualiza veiculo_id do lead para o carro principal enviado (primeiro da lista se único)
    if (fotoEnviada && !pedindoFotosMultiplos && veiculosParaFoto[0] && lead && veiculosParaFoto[0].id !== veiculoIdAnterior) {
      await supabaseAdmin.from("leads").update({ veiculo_id: veiculosParaFoto[0].id }).eq("id", lead.id);
    }
  }

  // ── 11b. Enviar Vídeo ───────────────────────────────────────────────────────
  const clientePediuVideo =
    gatilhosVideo.some((g) => mensagemLower.includes(g)) ||
    // Mesmo guard de foto: não disparar por "Ok/Sim" se há instrucao_pendente ativa.
    (msgConfirmacao && (clientePediuVideoAntes || agenteMencionouVideo) && !clientePediuFoto && !lead?.instrucao_pendente) ||
    // Quem pediu foto leva o vídeo junto no mesmo turno, se o carro tiver —
    // generalizado do pedido original do Marcos Repasse pra todos os tenants
    // (ver MAX_FOTOS_POR_VEICULO acima).
    (fotoEnviada && !pedindoFotosMultiplos);

  let videoEnviado = false;

  // O vídeo do carro vai UMA vez por lead. Sem isso, cada "Ok"/"tá bom" depois
  // de a IA ter oferecido o vídeo mandava ele de novo (APROVE 18/09, Toro:
  // "Vou aguardar tá bom" → vídeo, "Ok" → o mesmo vídeo outra vez). Reenvia só
  // se o cliente pedir de novo com todas as letras.
  const pediuVideoDeNovo = /\b(de novo|novamente|outra vez|reenvi\w*|manda\w* (o )?v[ií]deo)\b|n[aã]o (chegou|abriu|carregou|abre|consigo ver)/i.test(mensagemLower);
  const videoJaEnviado = async (v: any): Promise<boolean> => {
    if (!lead?.id || pediuVideoDeNovo) return false;
    const { data } = await supabaseAdmin
      .from("mensagens")
      .select("id")
      .eq("lead_id", lead.id)
      .eq("remetente", "agente")
      .eq("media_tipo", "video")
      .eq("content", `🎥 ${nomeCarroLimpo(v)}`)
      .limit(1);
    if (data?.length) {
      console.log(`🎥 [vídeo] ${nomeCarroLimpo(v)} já foi enviado a esse lead — não repete.`);
      return true;
    }
    return false;
  };

  if (clientePediuVideo) {
    // Vídeo: veiculoPrincipal tem prioridade absoluta para mensagens vagas.
    // Se o cliente pediu um carro diferente, usa findVehicleForMedia (nunca hitsTextuais).
    const msgSemContextoVideo = semBlocosDeContexto(userMessage).trim();
    // O vídeo tem que ser do MESMO carro cujas fotos acabaram de sair — senão
    // "manda foto do Onix" mandaria o vídeo do carro em foco, que pode ser outro.
    const veiculoParaVideo = veiculoDaFoto ?? (clientePediuCarroDiferente
      ? (msgSemContextoVideo ? (await findVehicleForMedia(msgSemContextoVideo, tenantUserId)) ?? veiculoPrincipal : veiculoPrincipal)
      : veiculoPrincipal);

    if (veiculoParaVideo && !(await videoJaEnviado(veiculoParaVideo))) {
      // Prioridade: reel de marketing (já otimizado) → vídeo bruto
      const videoUrlRaw = (veiculoParaVideo as any).video_marketing_url ?? (veiculoParaVideo as any).video_url ?? null;

      // "Um momento..." só quando a compressão vai mesmo rodar agora.
      const videoUrl = await ensureCompressedVideo(videoUrlRaw, veiculoParaVideo.id, () => sendText(phone, "Um momento..."));
      console.log(`🎥 vídeo enviado ao Meta: ${videoUrl} (marketing=${!!(veiculoParaVideo as any).video_marketing_url})`);
      if (videoUrlRaw && !videoUrl) {
        // Vídeo grande demais pra mandar aqui: link da vitrine + aviso ao gerente.
        const carUrlPesado = vitrineUrl ? `${vitrineUrl}/${veiculoParaVideo.id}` : null;
        if (carUrlPesado) await sendText(phone, `O vídeo é pesado pra mandar aqui. Dá pra ver nesse link: ${carUrlPesado}`);
        await sendAlert(
          gerentePhone ?? "",
          `⚠️ O vídeo do ${nomeCarroLimpo(veiculoParaVideo)} é grande demais pra enviar no WhatsApp. O cliente +${phone} recebeu o link da vitrine. Suba uma versão menor do vídeo.`,
        ).catch(() => {});
      }
      if (videoUrl) {
        try {
          const entregue = await sendVideo(phone, videoUrl, undefined);
          if (!entregue) {
            // NÃO grava em `mensagens`: mídia que não saiu não pode aparecer no
            // painel como enviada. Manda o link da vitrine pro cliente conseguir
            // ver o vídeo de qualquer jeito, e avisa o gerente.
            console.warn(`⚠️ [vídeo] Não entregue a ${phone} (${videoUrl}) — nada gravado no chat.`);
            const carUrlFallback = vitrineUrl ? `${vitrineUrl}/${veiculoParaVideo.id}` : null;
            if (carUrlFallback) {
              await sendText(phone, `O vídeo é pesado pra mandar aqui. Dá pra ver nesse link: ${carUrlFallback}`);
            }
            // Barrado porque a loja assumiu não é falha de entrega.
            if (!gerenteAssumiuCache) await sendAlert(
              gerentePhone ?? "",
              `⚠️ Vídeo do ${nomeCarroLimpo(veiculoParaVideo)} não foi entregue no WhatsApp (arquivo grande demais ou formato recusado). Cliente +${phone}.`,
            ).catch(() => {});
          } else {
          videoEnviado = true;
          // Registra o vídeo no histórico do chat para exibição no painel
          if (lead) {
            try {
              await supabaseAdmin.from("mensagens").insert({
                lead_id: lead.id,
                content: `🎥 ${nomeCarroLimpo(veiculoParaVideo)}`,
                remetente: "agente",
                media_url: videoUrl,
                media_tipo: "video",
              });
            } catch (e: any) {
              console.warn("⚠️ Falha ao registrar vídeo no chat:", e?.message);
            }
          }

          // Mensagem de texto junto ao vídeo para não deixar mídia órfã
          const carUrl = vitrineUrl ? `${vitrineUrl}/${veiculoParaVideo.id}` : null;
          const textoVideo = carUrl
            ? `Se quiser ver todos os detalhes: ${carUrl}`
            : null;
          if (textoVideo) await sendText(phone, textoVideo);

          if (lead && veiculoParaVideo.id !== veiculoIdAnterior) {
            await supabaseAdmin
              .from("leads")
              .update({ veiculo_id: veiculoParaVideo.id })
              .eq("id", lead.id);
          }
          } // fim do else (vídeo entregue)
        } catch (e) {
          console.warn("⚠️ Falha ao enviar vídeo:", e);
        }
      }
    }
  }

  // ── 11c. Ficha do carro (só no modo material completo) ──────────────────────
  // Fecha o pacote: depois das fotos e do vídeo, uma mensagem com a ficha. O
  // prompt padrão proíbe despejar ficha (regra do conta-gotas) — aqui é
  // deliberado e vale só pro tenant configurado.
  if (materialCompleto && fotoEnviada) {
    const vFicha = veiculoDaFoto ?? veiculoPrincipal;
    // A ficha saía junto de CADA disparo de mídia — o Marcos recebeu a mesma 3x
    // na mesma conversa. Manda uma vez por carro, por lead.
    let fichaJaEnviada = false;
    if (vFicha && lead?.id) {
      const { count } = await supabaseAdmin
        .from("mensagens")
        .select("*", { count: "exact", head: true })
        .eq("lead_id", lead.id)
        .eq("remetente", "agente")
        // `%` é o wildcard do Postgres. Até 10/08 estava `*${nome}%`, e `*` é
        // caractere LITERAL em ilike — o padrão nunca casou nada (conferido no
        // banco: `*Chevrolet ONIX%` → 0 linhas, `%Chevrolet ONIX%` → 161).
        // O guard "ficha uma vez por carro" nunca funcionou; a ficha era
        // reenviada a cada disparo de mídia. (O `*` vale em .or(), não aqui.)
        .ilike("content", `%${nomeCarroLimpo(vFicha)}%`);
      fichaJaEnviada = (count ?? 0) > 0;
    }
    if (vFicha && !fichaJaEnviada) {
      const f = vFicha as any;
      const anoFicha = f.ano && f.ano_modelo && f.ano !== f.ano_modelo
        ? `${f.ano}/${f.ano_modelo}`
        : (f.ano_modelo || f.ano || null);
      // A versão só entra se ainda não estiver no nome — "Toro Volcano" + versão
      // "Volcano 2.0 Diesel" saía como "Toro Volcano Volcano 2.0 Diesel".
      const nomeBase = nomeCarroLimpo(vFicha);
      const versaoNova = String(f.versao ?? "").trim();
      const primeiraPalavraVersao = versaoNova.split(/\s+/)[0]?.toLowerCase() ?? "";
      const versaoParaTitulo = versaoNova && !nomeBase.toLowerCase().includes(primeiraPalavraVersao)
        ? ` ${versaoNova}`
        : "";
      const linhas = [
        `*${nomeBase}${versaoParaTitulo}*`,
        anoFicha ? `Ano: ${anoFicha}` : null,
        f.quilometragem_estimada != null ? `Km: ${Number(f.quilometragem_estimada).toLocaleString("pt-BR")}` : null,
        f.cor ? `Cor: ${f.cor}` : null,
        f.cambio ? `Câmbio: ${f.cambio}` : null,
        f.combustivel ? `Combustível: ${f.combustivel}` : null,
        f.preco_sugerido ? `Valor: R$ ${Number(f.preco_sugerido).toLocaleString("pt-BR")}` : null,
      ].filter(Boolean);
      if (linhas.length > 1) {
        try {
          await sendText(phone, linhas.join("\n"));
          if (lead) {
            await supabaseAdmin.from("mensagens").insert({
              lead_id: lead.id,
              content: linhas.join("\n"),
              remetente: "agente",
            }).then(() => {}, () => {});
          }
        } catch (e) {
          console.warn("⚠️ Falha ao enviar ficha do carro:", e);
        }
      }
    }
  }

  // Se enviou mídia, passa o label para o Gemini gerar texto de acompanhamento
  // (sem return — Gemini continua e gera uma frase curta junto com a mídia)
  let midiaSendadaLabel: string | null = null;
  if (fotoEnviada || videoEnviado) {
    const tipo = fotoEnviada && videoEnviado ? "Fotos e vídeo" : fotoEnviada ? "Fotos" : "Vídeo";
    // O rótulo é do carro cujas fotos SAÍRAM, não do carro em foco. Caso real
    // (APROVE, 09/10): em foco estava o Uno, as fotos enviadas foram do Gol
    // Trendline (o que o agente tinha acabado de citar) e o texto saiu "Confere
    // aí as fotos do Uno!". Na pergunta seguinte ("que carro é esse?") a IA
    // repetiu "Uno 2021, R$ 47.990" pra quem estava olhando um Gol.
    const veiculoDaMidia = veiculoDaFoto ?? veiculoPrincipal;
    // Com o ANO: sem ele, com duas Master no pátio, o modelo não sabia se as
    // fotos eram da que o cliente pediu e respondeu "deixa eu checar as fotos da
    // Master 2022 com a equipe" logo depois de mandar 9 fotos (APROVE 17/10).
    const anoDaMidia = (veiculoDaMidia as any)?.ano_modelo ?? veiculoDaMidia?.ano;
    const veiculoLabel = veiculoDaMidia
      ? `${veiculoDaMidia.marca} ${veiculoDaMidia.modelo}${anoDaMidia ? ` ${anoDaMidia}` : ""}`
      : null;
    midiaSendadaLabel = veiculoLabel ? `${tipo} do ${veiculoLabel}` : tipo;
    console.log(`✅ Mídia enviada para ${phone} — Gemini vai gerar texto de acompanhamento.`);
  }

  // ── 12. Gemini — Geração de Resposta ────────────────────────────────────────
  // LID não resolvido: salva lead/mensagem no DB (feito acima) mas não gera
  // resposta nem envia — número real ainda não está disponível.
  if (skipSend) {
    console.log(`⏸ [LID skip] ${phone} — lead salvo, aguardando número real para responder`);
    return;
  }

  const nomeCliente = lead?.nome || null;
  let aiResponse = "";
  // Cliente só confirmou ("Ok", "blz", "obrigado") e o Gemini, duas vezes, não
  // achou nada a dizer: o certo é ficar calado. Antes caía no fallback "pode
  // repetir sua última mensagem?" — pedido de repetição pra um "Ok" (APROVE 18/09).
  let silenciarConfirmacao = false;
  let geminiIndisponivel = false; // blindagem: Gemini fora (circuit/cota) → handoff humano, não queima o lead
  let resumo = "";
  let temperatura: Temperatura = "FRIO";
  let alertaGerenteJaEnviado = false; // dedup: evita alerta duplicado (Gemini + keyword)
  let propostaNesteTurno = false;

  // Determina saudação correta com base na hora de Brasília (timezone explícito — robusto em qualquer runtime)
  const horaBrasilia = parseInt(new Date().toLocaleString("pt-BR", { hour: "numeric", hour12: false, timeZone: "America/Sao_Paulo" }), 10);
  // Se o cliente cumprimentou, devolve o MESMO cumprimento: às 04:25 ele disse
  // "Bom dia" e o agente respondeu "Boa noite!" (APROVE, 06/10). O relógio só
  // decide quando ele não disse nenhum.
  const saudacaoDoCliente =
    /\bbom dia\b/i.test(mensagemClientePura) ? "Bom dia" :
    /\bboa tarde\b/i.test(mensagemClientePura) ? "Boa tarde" :
    /\bboa noite\b/i.test(mensagemClientePura) ? "Boa noite" :
    null;
  const saudacaoHoraria =
    saudacaoDoCliente ??
    (horaBrasilia >= 5 && horaBrasilia < 12 ? "Bom dia" :
    horaBrasilia >= 12 && horaBrasilia < 18 ? "Boa tarde" :
    "Boa noite");

  // Cidade com nome de gente. O agente pergunta "com quem eu falo e de qual
  // cidade?", o cliente responde "Valentim gentil" (município de SP) e o modelo
  // grava "Valentim" como nome e pergunta a cidade de novo. A lista do IBGE
  // resolve o que o modelo não sabe de cabeça.
  const perguntouCidade = /\bcidade\b/i.test(ultimaMsgAgenteSozinha);
  const cidadeDita = perguntouCidade ? cidadeNaResposta(mensagemClientePura, phone) : null;
  const notaCidade = !cidadeDita ? "" : cidadeDita.forte
    ? `\n[SISTEMA: "${cidadeDita.nome}" é um MUNICÍPIO de ${cidadeDita.uf}, mesmo estado do telefone do cliente. É a CIDADE dele, não o nome. NÃO pergunte a cidade de novo; se ainda não sabe o nome, pergunte só o nome. Use nome_cliente_extraido = null.]`
    : cidadeDita.nomeAntes
    ? `\n[SISTEMA: o cliente respondeu nome e cidade: "${cidadeDita.nomeAntes}" é o NOME dele e "${cidadeDita.nome}" (${cidadeDita.uf}) é a CIDADE. Ele NÃO perguntou de laudo nem de vistoria. Cumprimente pelo nome e siga; não pergunte nome nem cidade de novo.]`
    : `\n[SISTEMA: "${cidadeDita.nome}" também é nome de município (${cidadeDita.uf}). Você perguntou nome e cidade: a menos que seja claramente nome de pessoa, trate como a CIDADE e pergunte só o nome.]`;
  // Rajada consolidada (passo 4c): o cliente mandou várias mensagens seguidas
  // e o modelo tendia a responder só a última. Caso real (APROVE, 29/11):
  // "Como está o veículo" / "Condições" / "Faz 95 mil pra ver ele" → resposta
  // só sobre o preço; as duas primeiras perguntas ficaram no vácuo.
  const linhasRajada = mensagemClientePura.split("\n").map((l) => l.trim()).filter(Boolean);
  const notaRajada = (idsConsolidadosNaRajada?.size ?? 0) > 1 && linhasRajada.length > 1
    ? `\n[SISTEMA: o cliente mandou ${linhasRajada.length} mensagens seguidas, todas sem resposta: ${linhasRajada.map((l) => `"${l.slice(0, 80)}"`).join(", ")}. Responda TODAS as perguntas, na ordem, numa resposta só (curta, uma frase por assunto). Não ignore nenhuma.]`
    : "";
  if (cidadeDita) console.log(`🏙️ [Cidade] "${mensagemClientePura.slice(0, 40)}" bate com o município ${cidadeDita.nome}/${cidadeDita.uf} (forte=${cidadeDita.forte})`);

  // HORÁRIO DE FUNCIONAMENTO é uma string composta ("Seg a Sex das 8h às 18h,
  // Sab das 8h às 12h") e sem dizer qual dia é HOJE o modelo tem que adivinhar
  // qual trecho vale — e adivinha errado: Carmatti, quinta-feira, respondeu
  // "hoje abrimos até as 12h" (horário de sábado) com o campo configurado
  // corretamente. `long` já sai em português com "America/Sao_Paulo".
  const diaSemanaAtual = new Date().toLocaleDateString("pt-BR", {
    weekday: "long",
    timeZone: "America/Sao_Paulo",
  });

  const situacaoDaLoja = situacaoLoja(garageConfig?.horario_funcionamento);

  try {
    const systemInstruction = buildSystemInstruction({
      nomeAgente,
      nomeEmpresa,
      saudacaoHoraria,
      enderecoGaragem,
      enderecoComplemento,
      cidadeGaragem,
      telefoneLojaDisplay,
      vitrineUrl,
      nomeCliente,
      context,
      instrucaoPendente: (lead as any)?.instrucao_pendente,
      clientePediuFoto: clientePediuFoto && !fotoEnviada && !fotosJaEnviadasAntes,
      fotosJaEnviadas: clientePediuFoto && !fotoEnviada && fotosJaEnviadasAntes,
      clientePediuVideo: clientePediuVideo && !videoEnviado,
      midiaSendada: midiaSendadaLabel,
      tomVenda: garageConfig?.tom_venda,
      instrucoesAdicionais: viaInstagram
        ? [garageConfig?.instrucoes_adicionais, instrucaoCanalSocial(canalSocial ?? "instagram")].filter(Boolean).join("\n\n")
        : garageConfig?.instrucoes_adicionais,
      ofertaEspecial: garageConfig?.oferta_especial,
      horarioFuncionamento: garageConfig?.horario_funcionamento,
      diaSemanaAtual,
      calendario: calendarioDoAgente(),
      situacaoLoja: situacaoDaLoja.texto,
      modoRepasse: garageConfig?.modo_repasse,
      enderecoConviteAtivo: garageConfig?.endereco_convite_ativo,
      agenteAutonomo: garageConfig?.agente_autonomo,
    });

    const partsToGenerate: any[] = [{ text: userMessage + notaCidade + notaRajada + notaDosBlocos(blocosMidia) }];
    if (audioData) partsToGenerate.unshift({ inlineData: audioData });

    const historicoCorigido = fixHistoryLoops(historico, context);
    const chatRequest = {
      contents: [...historicoCorigido, { role: "user", parts: partsToGenerate }],
      systemInstruction,
      generationConfig: { responseMimeType: "application/json", responseSchema: AGENTE_RESPONSE_SCHEMA, ...thinkingDoAgente() },
    };

    // Circuit breaker: se Gemini acumulou falhas recentes, responde imediatamente
    // sem nem tentar a chamada — poupa timeout e cota desperdiçada
    if (await circuitIsOpen("gemini")) {
      console.warn("⚡ Circuit breaker ABERTO para Gemini — handoff humano (sem chamar API)");
      geminiIndisponivel = true;
    } else {
    let result;
    try {
      result = await geminiFlashSales.generateContent(chatRequest);
      await circuitRecordSuccess("gemini");
    } catch (primaryError: any) {
      if (primaryError?.status === 429) {
        console.warn(`⚠️ ${GEMINI_MODEL} atingiu spending cap, tentando fallback ${GEMINI_FALLBACK_MODEL}...`);
        try {
          result = await geminiFlashFallback.generateContent(chatRequest);
          await circuitRecordSuccess("gemini");
        } catch (fallbackError: any) {
          if (fallbackError?.status === 429) {
            console.error("❌ Todos os modelos Gemini indisponíveis (spending cap) — handoff humano");
            geminiIndisponivel = true;
            // Instrumentado: 429 nos DOIS modelos = agente cego pro tenant
            // inteiro. Até agora isso só existia no log da Vercel, que rotaciona.
            await logWebhookError({
              tenantUserId, phone, etapa: "gemini_indisponivel",
              erro: `429 no ${GEMINI_MODEL} E no fallback ${GEMINI_FALLBACK_MODEL} — provável cota/billing`,
            }).catch(() => {});
          } else {
            await circuitRecordFailure("gemini");
            await logWebhookError({ tenantUserId, phone, etapa: "gemini", erro: fallbackError }).catch(() => {});
            throw fallbackError;
          }
        }
      } else {
        await circuitRecordFailure("gemini");
        await logWebhookError({ tenantUserId, phone, etapa: "gemini", erro: primaryError }).catch(() => {});
        throw primaryError;
      }
    }

    if (result) {
      let jsonResponseText = "";
      try {
        jsonResponseText = result.response.text();
        let parsed = lerRespostaAgente(jsonResponseText);

        // Veio texto puro (o 3.5 Flash-Lite às vezes ignora o formato): tenta 1x
        // pegar o JSON completo (temperatura, foco, precisa_instrucao). Se ainda
        // vier texto, a frase em si é a resposta — melhor que "pode repetir".
        if (parsed?._textoPuro) {
          console.warn(`⚠️ [Gemini] resposta veio em TEXTO PURO (sem JSON) — re-gerando 1x: ${jsonResponseText.slice(0, 160)}`);
          try {
            const retry = await geminiFlashSales.generateContent(chatRequest);
            const retryParsed = lerRespostaAgente(retry.response.text());
            if (!retryParsed?._textoPuro && retryParsed?.resposta && String(retryParsed.resposta).trim()) {
              parsed = retryParsed;
              console.log("✅ Retry trouxe JSON válido");
            } else {
              console.warn("⚠️ [Gemini] retry também sem JSON — usando o texto puro como resposta ao cliente");
            }
          } catch (e) {
            console.warn("⚠️ [Gemini] retry do texto puro falhou — usando o texto puro:", String(e).slice(0, 120));
          }
        }

        // Retry 1x se o Gemini devolveu JSON sem texto em "resposta" (glitch ocasional de
        // formato — o modelo está vivo, só engasgou). Evita mandar mensagem de erro ao cliente.
        if (!parsed?.resposta || !String(parsed.resposta).trim()) {
          console.warn("⚠️ Gemini retornou resposta vazia — re-gerando 1x");
          try {
            const retry = await geminiFlashSales.generateContent(chatRequest);
            const retryParsed = lerRespostaAgente(retry.response.text());
            if (retryParsed?.resposta && String(retryParsed.resposta).trim()) {
              parsed = retryParsed;
              console.log("✅ Retry trouxe resposta válida");
            }
          } catch (e) {
            console.warn("⚠️ Retry de resposta vazia falhou:", String(e).slice(0, 120));
          }
        }

        if (
          (!parsed?.resposta || !String(parsed.resposta).trim()) &&
          /^(ok+|okay|blz|beleza|t[aá]\s*(bom|certo)?|certo|show|valeu|vlw|obrigad[oa]|obg|brigad[oa]|joia|j[oó]ia|fechou|combinado|perfeito|entendi|beleza entao|beleza então|[👍🙏👌✅]+)[\s!.]*$/iu.test(mensagemClientePura)
        ) {
          silenciarConfirmacao = true;
        }

        // Mídia acabou de sair e o modelo não quis complementar: não é falha, é
        // turno resolvido. Sem isso o cliente recebia as fotos e, em seguida,
        // "pode repetir sua última mensagem?" (5 casos em 29/11, 3 tenants).
        const fallbackVazio = fotoEnviada || videoEnviado
          ? "Confere aí!"
          : "Desculpa, pode repetir sua última mensagem? Quero te ajudar certinho.";
        aiResponse =
          String(parsed?.resposta ?? "").trim() || (silenciarConfirmacao ? "" : fallbackVazio);

        // Strip emojis: o prompt proíbe mas o Gemini ignorava em ~22% das msgs.
        // Safety net pós-Gemini remove qualquer Extended_Pictographic (😊, 😉, 🚀, etc).
        aiResponse = aiResponse.replace(/\p{Extended_Pictographic}/gu, "").replace(/\s{2,}/g, " ").trim();
        if (parsed.temperatura && ["FRIO", "MORNO", "QUENTE"].includes(parsed.temperatura)) {
          temperatura = parsed.temperatura;
        }
        resumo = parsed.resumo || "";

        // Mandou por engano (Carmatti 29/11, City 2020: "Apertei no lugar errado"
        // → IA perguntou "Qual sua dúvida sobre o City?"). Não é lead: FRIO, e se
        // o modelo ainda insistiu com pergunta, troca pela resposta pronta. O
        // cron de follow-up encerra o ciclo pelo mesmo detector.
        if (mandouPorEngano(mensagemClientePura)) {
          temperatura = "FRIO";
          resumo = `Cliente avisou que mandou por engano: "${mensagemClientePura.slice(0, 80)}"`;
          if (/\?/.test(aiResponse)) {
            console.log(`🙅 [Engano] ${phone} — modelo insistiu ("${aiResponse.slice(0, 80)}") → resposta pronta`);
            aiResponse = RESPOSTA_ENGANO;
          } else {
            console.log(`🙅 [Engano] ${phone} — cliente mandou por engano, resposta curta mantida`);
          }
        }

        // Contraproposta / pedido de desconto = lead QUENTE, sem depender do
        // Gemini. Caso real (APROVE, 29/11, Master 2017): "Faz 95 mil pra ver
        // ele" saiu MORNO e o gerente não soube. QUENTE dispara o briefing ao
        // vendedor/gerente (passo 14); se o lead já era QUENTE, avisa abaixo.
        if (propostaDoCliente(mensagemLower)) {
          console.log(`💰 [Proposta] ${phone} — "${mensagemLower.slice(0, 80)}" → QUENTE (Gemini disse ${temperatura})`);
          temperatura = "QUENTE";
          if (!resumo || !/propo|desconto|valor/i.test(resumo)) {
            resumo = `Cliente fez proposta/pediu desconto: "${mensagemClientePura.slice(0, 120)}"${resumo ? ` · ${resumo}` : ""}`;
          }
          propostaNesteTurno = true;
        }

        // Promessa de crédito / troca de carro financiado (ver lib/trava-credito)
        const trava = travaCredito({
          clienteAgora: mensagemClientePura,
          clienteAntes: historico
            .filter((h: any) => h?.role === "user")
            .map((h: any) => semBlocosDeContexto(String(h?.parts?.[0]?.text ?? ""))),
          resposta: aiResponse,
        });
        if (trava) {
          console.log(`🛑 [Crédito] ${phone} — promessa bloqueada: "${aiResponse.slice(0, 120)}"`);
          aiResponse = trava.resposta;
          const jaTem = typeof parsed.precisa_instrucao === "string" && parsed.precisa_instrucao.trim() && parsed.precisa_instrucao.toLowerCase() !== "null";
          parsed.precisa_instrucao = jaTem ? `${parsed.precisa_instrucao} · ${trava.instrucao}` : trava.instrucao;
        }

        // Afirmações sem base (lib/trava-afirmacoes, lib/horario-loja). Roda antes
        // do foco e da agenda, que leem aiResponse.
        try {
          const juntaInstrucao = (nova: string) => {
            const jaTem = typeof parsed.precisa_instrucao === "string" && parsed.precisa_instrucao.trim() && parsed.precisa_instrucao.toLowerCase() !== "null";
            parsed.precisa_instrucao = jaTem ? `${parsed.precisa_instrucao} · ${nova}` : nova;
          };
          const falas = historico.map((h: any) => ({ role: h?.role, texto: semBlocosDeContexto(String(h?.parts?.[0]?.text ?? "")), bruto: String(h?.parts?.[0]?.text ?? "") }));
          const [estoqueTrava, humanas] = await Promise.all([
            lead || /\d/.test(aiResponse)
              ? supabaseAdmin.from("veiculos")
                  .select("id, marca, modelo, versao, cor, motor, ano, ano_modelo, preco_sugerido, preco_de, quilometragem_estimada, cambio, status_venda")
                  .eq("user_id", tenantUserId).neq("status_venda", "VENDIDO").then((r) => r.data ?? [])
              : Promise.resolve([] as any[]),
            lead
              ? supabaseAdmin.from("mensagens").select("content").eq("lead_id", lead.id).eq("enviado_por_humano", true)
                  .order("created_at", { ascending: false }).limit(20).then((r) => (r.data ?? []).map((m: any) => String(m.content ?? "")))
              : Promise.resolve([] as string[]),
          ]);

          const travado = await aplicarTravas({
            resposta: aiResponse,
            focoId: typeof parsed.veiculo_id_foco === "string" && parsed.veiculo_id_foco !== "null" ? parsed.veiculo_id_foco : null,
            clienteAgora: mensagemClientePura, userMessageBruta: userMessage, falas, estoque: estoqueTrava, humanas,
            textosDaLoja: [garageConfig?.instrucoes_adicionais, garageConfig?.oferta_especial],
            instrucaoPendente: (lead as any)?.instrucao_pendente,
            principal: veiculoPrincipal,
            carregado: (id) => topVeiculos.find((v) => v.id === id) ?? (veiculoPrincipal?.id === id ? veiculoPrincipal : null),
            buscarVeiculo: async (id) => {
              if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
              const { data } = await supabaseAdmin.from("veiculos")
                .select("id, vistoria_cautelar, observacoes_vistoria, transcricao_vendedor, historico_manutencao, historico_sinistros, restricoes_veiculo, passou_leilao, procedencia, segundo_dono, qtd_proprietarios, estado_pneus, opcionais")
                .eq("id", id).eq("user_id", tenantUserId).maybeSingle();
              return data;
            },
            situacao: situacaoDaLoja,
            cidadeForte: cidadeDita?.forte ? cidadeDita.nome : null,
            midiaNoTurno: { foto: fotoEnviada, video: videoEnviado },
            fotosJaEnviadas: clientePediuFoto && !fotoEnviada && !videoEnviado && fotosJaEnviadasAntes,
            midiaDoCarro: async (carro: any) => {
              if (!lead || !carro) return { foto: false, video: false };
              const { data } = await supabaseAdmin.from("mensagens").select("media_tipo, media_url, content")
                .eq("lead_id", lead.id).eq("remetente", "agente").in("media_tipo", ["foto", "video"])
                .order("created_at", { ascending: false }).limit(200);
              const urls = new Set([carro.capa_marketing_url, ...(carro.fotos ?? [])].filter(Boolean));
              return {
                foto: (data ?? []).some((m: any) => m.media_tipo === "foto" && urls.has(m.media_url)),
                video: (data ?? []).some((m: any) => m.media_tipo === "video" && m.content === `🎥 ${nomeCarroLimpo(carro)}`),
              };
            },
            midiaJaEnviada: async () => {
              if (!lead) return { foto: false, video: false };
              const { data } = await supabaseAdmin.from("mensagens").select("media_tipo")
                .eq("lead_id", lead.id).eq("remetente", "agente").in("media_tipo", ["foto", "video"]).limit(200);
              const tem = (t: string) => (data ?? []).some((m: any) => m.media_tipo === t);
              return { foto: tem("foto"), video: tem("video") };
            },
          });
          // Log por id do lead: telefone de cliente não vai pra log.
          for (const l of travado.log) console.warn(`🛑 [Trava] lead ${lead?.id ?? "?"} — ${l}`);
          aiResponse = travado.resposta;
          if (travado.focoId) parsed.veiculo_id_foco = travado.focoId;
          for (const instr of travado.instrucoes) juntaInstrucao(instr);
        } catch (e) {
          console.warn("⚠️ [travas] falharam (resposta original mantida):", String(e).slice(0, 160));
        }

        // ── SHADOW MODE (Fase 2) — mede, NÃO executa ─────────────────────────
        // O modelo passou a declarar em `acoes` o que o cliente está pedindo.
        // Aqui só comparamos com o que as 18 regras de regex do passo 11
        // decidiram, e gravamos a divergência. O comportamento em produção
        // continua 100% do regex — a virada acontece depois, com dado medido.
        try {
          const idsContexto = new Set<string>([
            ...topVeiculos.map((v) => v.id),
            ...(veiculoPrincipal ? [veiculoPrincipal.id] : []),
          ]);
          const decisaoModelo = lerAcoes((parsed as any).acoes, idsContexto);
          const decisaoRegex = {
            foto: clientePediuFoto,
            video: clientePediuVideo,
            veiculoId: veiculoDaFoto?.id ?? veiculoPrincipal?.id ?? null,
          };
          const div = compararDecisoes(decisaoRegex, decisaoModelo, userMessage);
          if (div.houve) {
            console.log(
              `🕶️ [shadow] divergência — regex{foto:${decisaoRegex.foto},video:${decisaoRegex.video}} × modelo{foto:${decisaoModelo.foto},video:${decisaoModelo.video}} | ${div.detalhe}`,
            );
            await registrarShadow(tenantUserId, lead?.id ?? null, div);
          }
        } catch (e) {
          console.warn("⚠️ [shadow] comparação falhou (não afeta o cliente):", String(e).slice(0, 120));
        }

        // Atualiza veiculo_id do lead com base no foco identificado pelo Gemini
        // Valida o UUID contra o banco antes de aplicar (evita alucinações e cross-tenant)
        const veiculoIdFoco = parsed.veiculo_id_foco;
        const isValidUuidFormat =
          typeof veiculoIdFoco === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(veiculoIdFoco);
        // Permite troca se o carro estava no contexto enviado ao Gemini (topVeiculos).
        // Isso cobre tanto hits textuais quanto semânticos ("mas vi um prata", "e aquele?")
        // sem risco de alucinação — carro que não estava no contexto continua bloqueado.
        const novoCarroEmContexto = topVeiculos.some((v) => v.id === veiculoIdFoco);
        // ...ou se a própria resposta cita o PREÇO desse carro: ele só estava no
        // ÍNDICE do estoque, mas o agente está falando dele com dado real. Duas
        // Master Furgão (2017 do anúncio, 2022 pedida): a busca do "2022" trouxe só a
        // 2017, o modelo respondeu "a 2022 está por R$ 149.990" e trocou o foco —
        // bloqueado; no "me manda foto" seguinte saíram as fotos da 2017 (APROVE 17/10).
        let precoDoNovoNaResposta = false;
        if (!novoCarroEmContexto && isValidUuidFormat && veiculoIdAnterior && veiculoIdFoco !== veiculoIdAnterior) {
          const { data: novo } = await supabaseAdmin
            .from("veiculos").select("preco_sugerido")
            .eq("id", veiculoIdFoco).eq("user_id", tenantUserId).maybeSingle();
          const p = Number(novo?.preco_sugerido);
          precoDoNovoNaResposta = p > 0 && aiResponse.includes(p.toLocaleString("pt-BR", { maximumFractionDigits: 0 }));
        }
        const permiteTraca = novoCarroEmContexto || !veiculoIdAnterior || precoDoNovoNaResposta;
        // Post/story manda no foco do turno, a menos que o cliente cite outro carro.
        const focoDoPost = blocosMidia.length > 0 && !clientePediuCarroDiferente;
        if (focoDoPost) {
          console.log(`📎 [Post no direct] foco mantido no último post (Gemini disse ${String(veiculoIdFoco).slice(0, 8)})`);
        } else if (isValidUuidFormat && lead && veiculoIdFoco !== veiculoIdAnterior && permiteTraca) {
          const { data: veiculoFocoValidado } = await supabaseAdmin
            .from("veiculos")
            .select("id")
            .eq("id", veiculoIdFoco)
            .eq("user_id", tenantUserId)
            .neq("status_venda", "VENDIDO")
            .maybeSingle();
          if (veiculoFocoValidado) {
            console.log(`🎯 Gemini identificou foco validado: ${veiculoIdFoco} (anterior: ${veiculoIdAnterior})`);
            await supabaseAdmin.from("leads").update({ veiculo_id: veiculoIdFoco }).eq("id", lead.id);
            // Atualiza referência local para uso nas etapas seguintes (agenda, transbordo)
            const focoLocal = topVeiculos.find((v) => v.id === veiculoIdFoco);
            if (focoLocal) veiculoPrincipal = focoLocal;
          } else {
            console.warn(`⚠️ veiculo_id_foco inválido ou de outro tenant rejeitado: ${veiculoIdFoco}`);
          }
        } else if (isValidUuidFormat && lead && veiculoIdFoco !== veiculoIdAnterior && !permiteTraca) {
          console.log(`🔒 veiculo_id_foco bloqueado (carro não estava no contexto enviado ao Gemini): ${veiculoIdFoco}`);
        }

        const nomeRaw = parsed.nome_cliente_extraido;
        const semAcentoMin = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
        // "Valentim" extraído de "Valentim gentil": pedaço do nome da cidade.
        const nomeEhCidade = !!cidadeDita?.forte && typeof nomeRaw === "string" &&
          semAcentoMin(cidadeDita.nome).includes(semAcentoMin(nomeRaw));
        if (nomeEhCidade) console.log(`🏙️ [Cidade] nome "${nomeRaw}" descartado — é parte do município ${cidadeDita!.nome}`);
        if (nomeRaw && nomeRaw.toLowerCase() !== "null" && lead && !nomeCliente && !nomeEhCidade) {
          await supabaseAdmin.from("leads").update({ nome: nomeRaw }).eq("id", lead.id);
          // Atualiza agenda existente — substitui "Lead 1010" ou "(17) 99114-1010" pelo nome real
          // sem precisar do gerente editar manualmente.
          const { data: agendasExistentes } = await supabaseAdmin
            .from("agenda")
            .select("id, titulo, descricao")
            .eq("lead_id", lead.id)
            .eq("created_by", "ia")
            .gte("data_hora", new Date().toISOString());
          if (agendasExistentes && agendasExistentes.length > 0) {
            for (const ag of agendasExistentes) {
              const novoTituloAg = (ag.titulo || "").replace(
                /Visita - (Lead \d{4}|\(\d{2}\) \d{4,5}-\d{4})/,
                `Visita - ${nomeRaw}`
              );
              if (novoTituloAg !== ag.titulo) {
                await supabaseAdmin.from("agenda").update({ titulo: novoTituloAg }).eq("id", ag.id);
                console.log(`📅 Agenda ${ag.id} renomeada — cliente revelou nome: ${nomeRaw}`);
              }
            }
          }
        }

        // Instrução pendente: agente sinalizou dúvida → alerta o gerente
        // Cumprimento puro (imagem de bom dia ou "bom dia" escrito) não gera
        // alerta nem mexe na pendência: o gerente já foi avisado do que está
        // pendente, e limpar aqui apagaria a avaliação de troca em aberto.
        const cumprimentoPuro = turnoSoSaudacao || ehSoCumprimento(userMessage);
        if (cumprimentoPuro && parsed.precisa_instrucao && String(parsed.precisa_instrucao).toLowerCase() !== "null") {
          console.log(`🙏 [Cumprimento] ${phone} — precisa_instrucao ignorado (${String(parsed.precisa_instrucao).slice(0, 80)})`);
        }
        const precisaInstrucao = cumprimentoPuro ? null : parsed.precisa_instrucao;
        if (precisaInstrucao && typeof precisaInstrucao === "string" && precisaInstrucao.toLowerCase() !== "null" && lead) {
          console.log(`❓ Agente precisa de instrução: ${precisaInstrucao}`);
          // Pedido de financiamento ainda aberto: a dúvida nova NÃO pode apagar
          // os dados do pedido nem tirá-lo da cobrança (o cron só olha instrução
          // que começa com "Financiamento"). Caso real (APROVE, 16/10, Anderson):
          // perguntado se recebeu a simulação, disse "Não"; a IA gravou "Cliente
          // não recebeu a simulação" por cima da entrada e a cobrança parou ali.
          // Mantém o prefixo e os dados, e o relógio recomeça: em 30 min o
          // gerente é cobrado de novo, já com a entrada do cliente.
          const instrAnterior = String((lead as any).instrucao_pendente ?? "");
          const instrucaoNova = /^Financiamento/i.test(instrAnterior)
            ? `Financiamento — cliente cobrou: ${precisaInstrucao} · ${instrAnterior.replace(/^Financiamento\s*—\s*(cliente cobrou:[^·]*·\s*)?/i, "").replace(/\s*·\s*\[Cobrança[\s\S]*$/, "")}`.slice(0, 1500)
            : precisaInstrucao;
          await supabaseAdmin
            .from("leads")
            .update({ instrucao_pendente: instrucaoNova, instrucao_pendente_desde: new Date().toISOString() })
            .eq("id", lead.id);

          if (gerentePhone) {
            const nomeLead = nomeCliente || phone;
            const veiculoFoco = veiculoPrincipal ?? topVeiculos[0] ?? null;
            const veiculoAlert = veiculoFoco
              ? `${veiculoFoco.marca} ${veiculoFoco.modelo}`
              : "veículo em negociação";
            await sendAlertComLink(
              gerentePhone,
              `❓ *AGENTE PRECISA DE INSTRUÇÃO*\n\n` +
              `👤 Cliente: ${nomeLead}\n` +
              `📱 Número: +${phone}\n` +
              `🚗 Veículo: ${veiculoAlert}\n\n` +
              `💬 Dúvida: ${precisaInstrucao}\n\n` +
              `👉 Responda a esta mensagem com a instrução para o agente continuar.`,
              phone
            ).catch((err: any) => console.error("❌ precisa_instrucao não entregue ao gerente:", err?.message?.slice(0, 300)));
            alertaGerenteJaEnviado = true;
          }
        }

        // Se havia instrução pendente e foi usada, limpa
        if ((lead as any)?.instrucao_pendente && !precisaInstrucao && !cumprimentoPuro) {
          await supabaseAdmin
            .from("leads")
            .update({ instrucao_pendente: null, instrucao_pendente_desde: null })
            .eq("id", lead.id);
        }
      } catch {
        console.error("❌ Falha ao parsear JSON do Gemini:", jsonResponseText);
        aiResponse = "Desculpa, pode repetir sua última mensagem? Quero te ajudar certinho.";
      }
    }
    } // fim do else do circuit breaker
  } catch (aiError) {
    console.error("❌ ERRO FATAL NO GEMINI:", aiError);
    aiResponse =
      "Desculpa, pode repetir sua última mensagem? Quero te ajudar certinho.";
  }

  if (silenciarConfirmacao) {
    console.log(`🤐 [Confirmação] "${mensagemClientePura}" de ${phone} sem nada a responder — IA fica calada`);
    return;
  }

  // ── 12-bis. BLINDAGEM: Gemini indisponível → handoff humano (não queima o lead) ──
  // Disparado quando o circuit breaker está aberto OU ambos os modelos Gemini caem em
  // 429 (cota/billing). Em vez de mandar "instabilidade técnica" e abandonar o cliente,
  // acolhe com uma mensagem neutra, coloca o lead em atendimento humano e alerta o
  // gerente para assumir. O lead pago não se perde mesmo com a IA fora do ar.
  if (geminiIndisponivel) {
    const msgAcolhimento = "Oi! Recebi sua mensagem aqui 😊 Já passei pro nosso time — em instantes alguém te responde por aqui.";
    await sendText(phone, msgAcolhimento).catch(() => {});
    if (lead?.id) {
      await supabaseAdmin.from("mensagens").insert({ lead_id: lead.id, content: msgAcolhimento, remetente: "agente" });
      await supabaseAdmin.from("leads").update({ em_atendimento_humano: true }).eq("id", lead.id);
      if (gerentePhone && !alertaGerenteJaEnviado) {
        const nomeLeadGd = (lead as any).nome || `Lead ${phone.slice(-4)}`;
        const veiculoLabelGd = veiculoPrincipal ? `\n🚗 Interesse: ${veiculoPrincipal.marca} ${veiculoPrincipal.modelo}` : "";
        await sendAlertComLink(
          gerentePhone,
          `🤖 *Assistente fora do ar — assuma o lead*\n\n👤 Cliente: ${nomeLeadGd}\n📱 Número: +${phone}${veiculoLabelGd}\n\n💬 "${rawMessage.slice(0, 200)}"\n\n⚠️ A IA está indisponível (cota/instabilidade) e já avisou o cliente que alguém responde em seguida. Assuma a conversa para não perder o lead.`,
          phone
        ).catch(() => {});
        alertaGerenteJaEnviado = true;
      }
      await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    }
    console.warn(`🛟 [Blindagem Gemini] Handoff humano para ${phone} — gerente notificado, lead em stand-by`);
    return;
  }

  // ── 12b. GUARDA ANTI-MENTIRA DE ESTOQUE ─────────────────────────────────────
  // Última linha de defesa: se o agente afirmar "não temos X" mas X existir no
  // estoque disponível do tenant, substitui a resposta por uma neutra. Evita
  // perder leads que perguntam por carro real que a busca híbrida não trouxe.
  //
  // Detecta apenas quando a negação está NA MESMA SENTENÇA do modelo — evita
  // falso positivo quando o agente menciona um carro como alternativa de outro
  // que de fato não temos (ex: "Não temos Onix, mas temos um Polo Track novo").
  const denialPatternSentence = /n[ãa]o\s+(?:est[áa]|temos|tenho|tem|h[áa])(?:\s+(?:mais|dispon[íi]vel|em\s+estoque|no\s+p[áa]tio|atualmente|no\s+momento))?/i;
  // Negar um DETALHE nao e negar o carro. Medido em 30 dias: 63 substituicoes
  // em 42 conversas (os dois tenants), 15 delas repetindo a frase 2x ou mais e
  // 8 clientes que pararam de responder logo depois. Quase todas eram o cliente
  // pedindo uma variante que a loja nao tem — "Vc Cobalt preto", "quero uma
  // touring", "eu queria o 2023", "Strada cabine estendida", "S10 LTZ flex" —
  // e o agente respondendo CERTO. A guarda jogava a resposta boa fora.
  const qualificadorDeVariante = new RegExp(
    "\\b(" +
      RADICAIS_COR.join("|") + "|" +
      "flex|diesel|gasolina|gnv|h[íi]brid|el[ée]tric|" +
      "autom[áa]tic|manual|c[âa]mbio|cambio|vers[ãa]o|versao|" +
      "cabine|estendida|simples|dupla|4x4|4x2|turbo|aspirad|" +
      "zero\\s*km|0\\s*km|novo|nova|seminovo|" +
      "(?:19|20)\\d{2}" +
    ")",
    "i",
  );
  if (denialPatternSentence.test(aiResponse)) {
    try {
      const { data: estoqueDisp } = await supabaseAdmin
        .from("veiculos")
        .select("marca, modelo")
        .eq("status_venda", "DISPONIVEL")
        .eq("user_id", tenantUserId);

      if (estoqueDisp && estoqueDisp.length > 0) {
        const stripAccents = (s: string) =>
          s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

        // Quebra a resposta em sentenças. Apenas sentenças com negação são suspeitas.
        const sentencas = aiResponse.split(/(?<=[.!?\n])\s+/);
        let falsoNegativo: { marca: string; modelo: string; sentenca: string } | null = null;

        for (const sent of sentencas) {
          if (!denialPatternSentence.test(sent)) continue;
          // "Não temos essa versão flex" / "não temos preto" / "não temos 2023":
          // a negação é do detalhe, não do carro. Deixa passar.
          if (qualificadorDeVariante.test(sent)) {
            console.log(`🛡️ [Guarda] Negação de variante, não do carro — resposta mantida: "${sent.slice(0, 120)}"`);
            continue;
          }
          // "Não temos Civic, MAS temos o Fit" e uma frase so: o que vem depois
          // do "mas" e oferta, nao negacao. Sem cortar aqui, o Fit (que esta no
          // patio) fazia a guarda derrubar uma resposta perfeita.
          const parteNegada = sent.split(/\b(?:mas|por[ée]m|contudo|entretanto|no\s+entanto|s[óo]\s+temos)\b/i)[0];
          const sentNorm = stripAccents(parteNegada);

          for (const v of estoqueDisp as Array<{ marca: string | null; modelo: string | null }>) {
            const modelo = stripAccents(v.modelo ?? "");
            const modeloPrimeira = modelo.split(/\s+/).find((w) => w.length >= 3) ?? "";
            // SÓ o modelo. Marca sozinha derrubava resposta certa: "não temos
            // Civic, mas temos o Fit" disparava porque o Fit também é Honda.
            const matchModelo = modeloPrimeira.length >= 3 && sentNorm.includes(modeloPrimeira);
            if (matchModelo) {
              falsoNegativo = { marca: v.marca ?? "", modelo: v.modelo ?? "", sentenca: sent };
              break;
            }
          }
          if (falsoNegativo) break;
        }

        // Primeira resposta do lead: trocar a saudação por "deixa eu confirmar"
        // recebe o cliente com enrolação. Aconteceu 3x, uma delas num lead QUENTE.
        const respostasAnteriores = historico.filter((h: any) => h.role === "model").length;
        if (falsoNegativo && respostasAnteriores === 0) {
          console.log("🛡️ [Guarda] Primeira resposta do lead — mantendo a saudação em vez de substituir");
          falsoNegativo = null;
        }
        // Uma vez por conversa: teve cliente que levou a mesma frase 4 e 5 vezes.
        if (falsoNegativo && lead?.id) {
          const { count: jaAvisou } = await supabaseAdmin
            .from("mensagens")
            .select("id", { count: "exact", head: true })
            .eq("lead_id", lead.id)
            .ilike("content", "%está disponível sim%");
          if ((jaAvisou ?? 0) > 0) {
            console.log("🛡️ [Guarda] Já avisou nesta conversa — resposta original mantida");
            falsoNegativo = null;
          }
        }

        if (falsoNegativo) {
          const carroLabel = `${falsoNegativo.marca} ${falsoNegativo.modelo}`.trim();
          console.warn(
            `🚨 [Guarda anti-mentira] Agente afirmou "não temos" mas ${carroLabel} ESTÁ disponível. Resposta substituída.`,
          );
          console.warn(`   Sentença interceptada: ${falsoNegativo.sentenca.slice(0, 200)}`);
          // A guarda só existe quando o carro ESTÁ no pátio — então a resposta
          // certa é afirmar, não enrolar. A frase antiga ("vou confirmar com o
          // pessoal do pátio") é a mesma que o prompt lista como falha grave.
          aiResponse = `O ${carroLabel} está disponível sim! Quer ver as fotos ou prefere já agendar uma visita?`;

          if (lead?.id) {
            await supabaseAdmin
              .from("leads")
              .update({
                instrucao_pendente: `🚨 GUARDA: Agente quase negou disponibilidade do ${carroLabel} (que ESTÁ no estoque). Resposta substituída por neutra. Confirmar status do carro para o cliente.`,
                instrucao_pendente_desde: new Date().toISOString(),
              })
              .eq("id", lead.id);

            if (gerentePhone) {
              const nomeLead = nomeCliente || phone;
              await sendAlertComLink(
                gerentePhone,
                `🚨 *AGENTE QUASE MENTIU SOBRE ESTOQUE*\n\n` +
                `👤 Cliente: ${nomeLead}\n` +
                `📱 Número: +${phone}\n` +
                `🚗 Veículo: ${carroLabel} (DISPONÍVEL no estoque)\n\n` +
                `O agente tentou dizer "não temos" mas o sistema interceptou.\n` +
                `👉 Confirme com o cliente a disponibilidade e dê o próximo passo.`,
                phone
              ).catch((err: any) => console.error("❌ Alerta de guarda anti-mentira não entregue:", err?.message?.slice(0, 300)));
            }
          }
        }
      }
    } catch (guardErr) {
      console.error("⚠️ Guarda anti-mentira falhou:", guardErr);
      // Não bloqueia o fluxo — mantém aiResponse original
    }
  }

  // ── 12b-2. GUARDA ANTI-CHUTE DE VEÍCULO ──────────────────────────────────────
  // Problema real (Carmatti): lead chega SEM carro definido (whatsapp direto / anúncio
  // sem contexto) e, pressionado por "qual o valor?", o agente APRESENTA um carro
  // aleatório do índice de estoque ("O Voyage 1.0 está por R$ 33.900") que o cliente
  // NUNCA pediu — e ainda deixa o lead vinculado a esse carro errado.
  //
  // Regra: se o lead não tinha carro (veiculoIdAnterior null) e a resposta oferece
  // UM ÚNICO carro com preço que NÃO foi citado pelo cliente, troca por uma pergunta
  // e desfaz a vinculação. (2+ carros citados = lista de opções → não bloqueia.)
  if (!veiculoIdAnterior && /R\$\s*\d/.test(aiResponse)) {
    try {
      const { data: estoqueChute } = await supabaseAdmin
        .from("veiculos")
        .select("marca, modelo")
        .eq("status_venda", "DISPONIVEL")
        .eq("user_id", tenantUserId);

      if (estoqueChute && estoqueChute.length > 0) {
        const strip = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
        const respNorm = strip(aiResponse);
        // Tudo que o CLIENTE escreveu (histórico + mensagem atual) — o que ele de fato pediu
        const ditoPeloCliente = strip(
          [
            ...historico.filter((h: any) => h.role === "user").map((h: any) => h.parts?.[0]?.text ?? ""),
            mensagemClientePura,
          ].join(" ")
        );

        // Modelos do estoque citados NA RESPOSTA (1ª palavra significativa do modelo)
        const citados = new Set<string>();
        for (const v of estoqueChute as Array<{ marca: string | null; modelo: string | null }>) {
          const tok = strip(v.modelo ?? "").split(/\s+/).find((w) => w.length >= 3) ?? "";
          if (tok && respNorm.includes(tok)) citados.add(tok);
        }

        const lista = [...citados];
        // Chute = exatamente 1 carro oferecido, e o cliente NUNCA o pediu
        // "T-Cross" × "t cross" × "tcross": o cliente escreve de qualquer jeito.
        // Comparando a string crua, quem disse "Tenho interesse no T cross" e
        // depois "O T Cross" levou "qual carro você tá procurando?" três vezes
        // seguidas (Carmatti, 05/10, 5517997124735).
        const ditoSolto = ditoPeloCliente.replace(/[^a-z0-9]+/g, " ");
        const clientePediu = (tok: string) => {
          const solto = tok.replace(/[^a-z0-9]+/g, " ").trim();
          return ditoPeloCliente.includes(tok) || ditoSolto.includes(solto) ||
            (solto.includes(" ") && ditoSolto.includes(solto.replace(/ /g, "")));
        };
        // Já fez essa pergunta na mensagem anterior: repetir não ajuda ninguém.
        const jaPerguntouQualCarro =
          /qual carro do nosso estoque voc[êe] t[áa] procurando/i.test(ultimaMsgAgenteSozinha);
        // Post/story no direct: o cliente apontou o carro sem escrever o nome dele. E
        // com o carro do post vendido, oferecer uma opção é o esperado.
        const veioDoPost = vendidosDosPosts.length > 0 || carrosDosPosts.some((v) =>
          (strip(v.modelo ?? "").split(/\s+/).find((w) => w.length >= 3) ?? "") === lista[0]);
        if (lista.length === 1 && !clientePediu(lista[0]) && !veioDoPost && !jaPerguntouQualCarro) {
          console.warn(`🥅 [Guarda anti-chute] Lead sem carro definido recebeu oferta NÃO pedida do modelo "${lista[0]}". Resposta trocada por pergunta + vínculo desfeito.`);
          aiResponse = "Pra eu te passar os detalhes certinhos, me conta: qual carro do nosso estoque você tá procurando?";
          if (lead?.id) {
            await supabaseAdmin.from("leads").update({ veiculo_id: null }).eq("id", lead.id);
            veiculoPrincipal = null;
          }
        }
      }
    } catch (chuteErr) {
      console.error("⚠️ Guarda anti-chute falhou:", chuteErr);
      // Não bloqueia o fluxo — mantém aiResponse original
    }
  }

  // ── 12c. SAFETY NET DE MÍDIA — força envio se Gemini disse que mandou mas não mandou ──
  // Caso real (Denize, 26/05 22h): Cliente disse "Quero sim" depois do agente
  // perguntar "Quer ver as fotos?". O regex de confirmação não pegou "Quero sim"
  // (2 palavras), o sistema não enviou foto, e o Gemini alucinou "Aqui estão!"
  // sem ter mídia anexada. Resultado: cliente recebe texto, mas nenhuma foto.
  //
  // Este safety net intercepta DEPOIS do Gemini gerar a resposta:
  // 1. Se o texto contém frases que afirmam envio ("aqui estão", "te mandei", etc)
  // 2. E o sistema NÃO enviou mídia neste turno (fotoEnviada=false E videoEnviado=false)
  // 3. Então força o envio agora — usando o veiculoPrincipal como fallback
  {
    // Detecta APENAS padrões que afirmam envio NESTE TURNO (presente).
    // Evita falso positivo em follow-ups que referem mídia enviada dias antes
    // (ex: "Viu as fotos que te mandei?" — passado, não é mentira).
    // Promessa de envio no PRESENTE ou no já-já. A lista antiga só tinha o
    // pretérito/apresentação ("aqui estão", "segue", "acabei de enviar") e deixou
    // passar o gerúndio — "Certo, estou te enviando as fotos e o vídeo da Strada"
    // (Marcos, 10/08 08:04) não casou e o cliente ficou esperando mídia que não veio.
    // Enumerar frase por frase não escala; o que importa é VERBO DE ENVIO perto do
    // SUBSTANTIVO de mídia. `[^.!?\n]{0,40}` prende os dois na mesma frase.
    const VERBO_ENVIO = String.raw`(?:aqui\s+est[aãáà]o?|aqui\s+v[aãáà]o?|segue[m]?|olha\s+(?:s[oó]\s+)?|estou\s+(?:te\s+)?(?:enviando|mandando|passando)|t[oô]\s+(?:te\s+)?(?:enviando|mandando)|vou\s+(?:te\s+)?(?:enviar|mandar|passar)|j[áa]\s+(?:te\s+)?(?:envio|mando|passo)|te\s+(?:envio|mando)|acabei\s+de\s+(?:te\s+)?(?:enviar|mandar))`;
    const prometeu = (midia: string) =>
      new RegExp(`${VERBO_ENVIO}[^.!?\\n]{0,40}${midia}`, "i").test(aiResponse);

    // Substantivo ANTES do verbo também: "As fotos do Fiesta 2015 estão a caminho"
    // passava (o padrão acima só pega verbo→mídia) e o cliente esperou até o dia
    // seguinte: "não chegou nenhuma foto" (APROVE 27/10, 556796111874).
    // ...menos quando são as fotos DO CLIENTE ("as fotos do seu carro estão chegando").
    const midiaACaminho = (midia: string) => {
      const m = aiResponse.match(new RegExp(`${midia}[^.!?\\n]{0,40}(?:a\\s+caminho|est[aã]o\\s+(?:indo|chegando)|j[áa]\\s+v[aã]o|j[áa]\\s+(?:est[aã]o\\s+)?(?:indo|chegando))`, "i"));
      return !!m && !/\b(seu|sua|seus|suas|teu|tua)\b/i.test(m[0]);
    };
    const indicaEnvioFoto = prometeu(String.raw`\bfotos?\b`) || midiaACaminho(String.raw`\bfotos?\b`) ||
                              /\bacabei\s+de\s+(?:te\s+)?enviar\b/i.test(aiResponse) ||
                              /^aqui\s+est[aãáà]o?[!.\s]/i.test(aiResponse.trim()); // "Aqui estão!" no início (caso Denize)
    const indicaEnvioVideo = prometeu(String.raw`\bv[íi]deos?\b`) || midiaACaminho(String.raw`\bv[íi]deos?\b`);

    if ((indicaEnvioFoto && !fotoEnviada) || (indicaEnvioVideo && !videoEnviado)) {
      console.warn(`🚨 [safety-net mídia] Gemini afirmou envio mas sistema não enviou. Forçando envio agora.`);
      const veiculoSeguranca = veiculoPrincipal ?? topVeiculos[0];

      if (veiculoSeguranca && indicaEnvioFoto && !fotoEnviada) {
        const fotos: string[] = [
          ...((veiculoSeguranca as any).capa_marketing_url ? [(veiculoSeguranca as any).capa_marketing_url] : []),
          ...(((veiculoSeguranca as any).fotos ?? []).filter((f: string) => f !== (veiculoSeguranca as any).capa_marketing_url)),
        ].filter(Boolean).slice(0, 4);

        if (fotos.length > 0) {
          for (let i = 0; i < fotos.length; i++) {
            const carUrl = vitrineUrl ? `${vitrineUrl}/${veiculoSeguranca.id}` : null;
            const caption = (i === fotos.length - 1 && carUrl) ? `Ver mais: ${carUrl}` : undefined;
            try {
              // Checar o retorno aqui é o que mais importa: esta é a rede de
              // segurança contra "o Gemini disse que mandou e não mandou". Sem
              // isso ela marcava fotoEnviada=true e gravava em `mensagens` —
              // produzindo exatamente a mentira que existe pra impedir.
              const entregue = await sendImage(phone, fotos[i], caption);
              if (!entregue) {
                console.error(`🚨 [safety-net] Envio NÃO confirmado da foto ${i + 1}/${fotos.length} — abortando`);
                break;
              }
              fotoEnviada = true;
              if (lead) {
                await supabaseAdmin.from("mensagens").insert({
                  lead_id: lead.id,
                  content: caption ?? `📷 ${nomeCarroLimpo(veiculoSeguranca)}`,
                  remetente: "agente",
                  media_url: fotos[i],
                  media_tipo: "foto",
                }).then(() => {}, () => {});
              }
            } catch (e) {
              console.warn(`⚠️ [safety-net] Falha ao enviar foto:`, e);
            }
          }
          if (!fotoEnviada) {
            // Nem a rede de segurança conseguiu entregar — não deixa o texto
            // do Gemini afirmando envio.
            aiResponse = `Tive um problema pra te mandar as fotos agora. Já vou resolver e te envio.`;
            if (gerentePhone && !gerenteAssumiuCache) {
              await sendAlert(
                gerentePhone,
                `🚨 FOTO NÃO ENTREGUE — ${veiculoSeguranca.marca} ${veiculoSeguranca.modelo} para ${phone}. O cliente pediu e o envio falhou.`,
              ).catch(() => {});
            }
          }
        } else {
          // Sem fotos cadastradas — corrige o aiResponse para não mentir
          aiResponse = `Vou confirmar essas fotos com o pessoal do pátio. Qualquer dúvida já me chama aqui!`;
          if (lead) {
            await supabaseAdmin.from("leads").update({
              instrucao_pendente: `Cliente pediu fotos do ${veiculoSeguranca.marca} ${veiculoSeguranca.modelo} mas o veículo não tem fotos cadastradas.`,
              instrucao_pendente_desde: new Date().toISOString(),
            }).eq("id", lead.id).then(() => {}, () => {});
          }
        }
      }

      if (veiculoSeguranca && indicaEnvioVideo && !videoEnviado && !(await videoJaEnviado(veiculoSeguranca))) {
        const videoUrlRaw = (veiculoSeguranca as any).video_marketing_url ?? (veiculoSeguranca as any).video_url ?? null;
        if (videoUrlRaw) {
          try {
            const videoUrl = await ensureCompressedVideo(videoUrlRaw, veiculoSeguranca.id);
            if (videoUrl) {
              // sendVideo já devolve boolean desde 10/08, mas aqui o retorno
              // vinha sendo descartado — a rede de segurança gravava vídeo não
              // entregue no painel, o mesmo bug que ela existe pra evitar.
              const entregue = await sendVideo(phone, videoUrl, undefined);
              if (entregue) {
                videoEnviado = true;
                if (lead) {
                  await supabaseAdmin.from("mensagens").insert({
                    lead_id: lead.id,
                    content: `🎥 ${nomeCarroLimpo(veiculoSeguranca)}`,
                    remetente: "agente",
                    media_url: videoUrl,
                    media_tipo: "video",
                  }).then(() => {}, () => {});
                }
              } else {
                console.error(`🚨 [safety-net] Vídeo NÃO entregue de ${veiculoSeguranca.marca} ${veiculoSeguranca.modelo} para ${phone}`);
              }
            }
          } catch (e) {
            console.warn(`⚠️ [safety-net] Falha ao enviar vídeo:`, e);
          }
        } else {
          aiResponse = aiResponse.replace(/\b(aqui\s+(?:est[aãáà]|v[aãáà])\s+o?\s*v[íi]deo|te\s+mande[ie]?\s+o?\s*v[íi]deo|segue\s+o?\s*v[íi]deo)/i, "Esse não tem vídeo cadastrado");
        }
      }
    }
  }

  // ── 12d. Rajada — checagem tardia (a mensagem do cliente que mais importa) ───
  // A checagem do passo 4c só pega jobs que ficaram PARADOS na fila do lock. O
  // caso real do Carmatti (03/09) foi outro: o job da 1ª mensagem ("Bom dia")
  // saiu na frente — ninguém segurando o lock ainda — e passou os ~9s inteiros
  // do Gemini + digitação enquanto as DUAS mensagens seguintes chegavam. Na
  // hora de checar (passo 4c) elas nem existiam; só existem agora.
  //
  // ⚠️ NUNCA descarta se este job já mandou foto/vídeo/ficha (passos 11/11b/11c)
  // — esse envio já saiu pro cliente, é irreversível. Descartar aqui só o texto
  // de acompanhamento deixaria mídia órfã, sem legenda nenhuma. Nesse caso o
  // texto sai mesmo que um pouco desatualizado; a mensagem nova que chegou
  // durante o envio é tratada normalmente pelo job dela (passo 4c dele).
  //
  // Por isso relê aqui, imediatamente ANTES de gravar/enviar: se alguma
  // mensagem do cliente chegou durante o processamento (fora do conjunto que
  // este turno respondeu), esta resposta já nasceu desatualizada — descarta
  // (não grava, não envia) e libera o lock. O próximo job (o dessa mensagem
  // nova, já esperando a vez) vai rodar do zero e, no seu próprio passo 4c,
  // vai enxergar TUDO que ainda está pendente — inclusive o que este turno
  // ia responder — e consolidar num turno só.
  // Guard `idsRespondidasNesteTurno.size > 0`: sem saber que mensagem(ns) este
  // turno está de fato respondendo, não dá pra dizer se "surgiu" algo novo —
  // nesse caso (raríssimo: insert do passo 3 falhou) segue o padrão fail-open
  // do resto do arquivo e envia, em vez de arriscar descartar uma resposta boa.
  const idsRespondidasNesteTurno = idsConsolidadosNaRajada ?? new Set(mensagemUsuarioId ? [mensagemUsuarioId] : []);
  // Com mídia já enviada este texto sai de qualquer jeito — mas ele NÃO responde
  // o que chegou durante o envio. Marca essas mensagens pro job delas não se
  // achar "coberto" no passo 4c (a foto e este texto ficam depois delas).
  if (lead?.id && idsRespondidasNesteTurno.size > 0 && (fotoEnviada || videoEnviado)) {
    const { data: recentesUsuario } = await supabaseAdmin
      .from("mensagens")
      .select("id, created_at")
      .eq("lead_id", lead.id)
      .eq("remetente", "usuario")
      .order("created_at", { ascending: false })
      .limit(10);
    const lista = recentesUsuario ?? [];
    const ultimaDoTurno = lista.find((m) => idsRespondidasNesteTurno.has(m.id))?.created_at;
    const chegaramDurante = ultimaDoTurno
      ? lista.filter((m) => m.created_at > ultimaDoTurno && !idsRespondidasNesteTurno.has(m.id)).map((m) => m.id)
      : [];
    if (chegaramDurante.length) {
      await marcarNaoRespondidas(tenantUserId, lead.id, chegaramDurante);
      console.log(`🧵 [Rajada] ${chegaramDurante.length} mensagem(ns) de ${phone} chegaram durante o envio de mídia — o job delas responde.`);
    }
  }
  if (lead?.id && idsRespondidasNesteTurno.size > 0 && !fotoEnviada && !videoEnviado) {
    const { data: ultimoAgenteCheck } = await supabaseAdmin
      .from("mensagens")
      .select("created_at")
      .eq("lead_id", lead.id)
      .eq("remetente", "agente")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    let pendentesFinalQuery = supabaseAdmin
      .from("mensagens")
      .select("id")
      .eq("lead_id", lead.id)
      .eq("remetente", "usuario")
      .order("created_at", { ascending: true });
    if (ultimoAgenteCheck?.created_at) {
      pendentesFinalQuery = pendentesFinalQuery.gt("created_at", ultimoAgenteCheck.created_at);
    }
    const { data: pendentesFinal } = await pendentesFinalQuery;
    const surgiuMensagemNova = (pendentesFinal ?? []).some((m) => !idsRespondidasNesteTurno.has(m.id));
    if (surgiuMensagemNova) {
      console.log(`⏭️ [Rajada] Nova mensagem de ${phone} chegou durante o processamento — descarto esta resposta, o próximo job consolida tudo.`);
      await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
      return;
    }
  }

  // Carro do post/story já vendido: o cliente ouve isso, e o preço dele não sai.
  if (vendidosDosPosts.length && !geminiIndisponivel && aiResponse) {
    const { data: precos } = await supabaseAdmin.from("veiculos").select("preco_sugerido")
      .eq("user_id", tenantUserId).neq("status_venda", "VENDIDO").limit(1000);
    aiResponse = garantirVendido(aiResponse, vendidosDosPosts, (precos ?? []).map((x: any) => Number(x.preco_sugerido)));
  }

  if (blocosMidia.length && blocosMidia.every((b) => b.situacao === "sem_carro") && aiResponse) {
    aiResponse = semCitarLink(aiResponse);
  }

  // ── 12z. Takeover in-flight — gerente escreveu durante o Gemini ──────────────
  // Checa ANTES de gravar: senão o painel mostraria uma resposta da IA que o
  // cliente nunca recebeu (os wrappers de envio já barram o envio em si).
  if (lead?.id && (await gerenteAssumiuNoMeio())) {
    await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
    return;
  }

  // ── 13. Salvar resposta + atualizar lead ─────────────────────────────────────
  // Salva com delivered=false — atualizado para true após sendText bem-sucedido (step 15)
  let mensagemAgenteId: string | null = null;
  if (lead) {
    const { data: msgInserida } = await supabaseAdmin.from("mensagens").insert({
      lead_id: lead.id,
      content: aiResponse,
      remetente: "agente",
      delivered: false,
    }).select("id").single();
    mensagemAgenteId = msgInserida?.id ?? null;
    // ── Avança etapa_funil automaticamente (nunca retrocede) ──
    // NOVO → INTERESSADO: quando lead vira MORNO ou QUENTE
    // INTERESSADO → AGENDADO: detectado no bloco de auto-agenda abaixo
    const ETAPA_ORD = ["NOVO", "INTERESSADO", "AGENDADO", "VENDIDO", "PERDIDO"];
    const etapaAtual = (lead as any).etapa_funil || "NOVO";
    const idxAtual   = ETAPA_ORD.indexOf(etapaAtual);
    let novaEtapaFunil: string | undefined;
    if ((temperatura === "MORNO" || temperatura === "QUENTE") && idxAtual < ETAPA_ORD.indexOf("INTERESSADO")) {
      novaEtapaFunil = "INTERESSADO";
    }

    await supabaseAdmin
      .from("leads")
      .update({
        status: temperatura,
        updated_at: new Date().toISOString(),   // ← sobe o lead no topo do chat
        ...(resumo ? { resumo_negociacao: resumo } : {}),
        ...(novaEtapaFunil ? { etapa_funil: novaEtapaFunil } : {}),
      })
      .eq("id", lead.id);

    // Append incremental no cache Redis — evita round-trip ao Supabase na próxima mensagem.
    // Se o cache expirou (lead inativo > 30min), appendHistory falha silenciosamente
    // e a próxima mensagem reconstrói do Supabase com a lógica smart (first2 + last13).
    await appendHistory(tenantUserId, lead.id, [
      { role: "user",  parts: [{ text: userMessage }] },
      { role: "model", parts: [{ text: aiResponse }] },
    ]);

    // Auto-agenda: quando lead vira QUENTE com menção a visita/agendamento,
    // cria entrada na agenda para o gerente não perder o compromisso.
    if (temperatura === "QUENTE") {
      const temVisita = /visita|agendad|confirm|vai vir|vem (ver|amanhã|hoje|sábado|domingo|segunda|terça|quarta|quinta|sexta)/i.test(resumo + " " + aiResponse);
      if (temVisita) {
        // Busca agenda existente — usa limit(1) (não maybeSingle) pra evitar bug quando
        // existem múltiplas linhas (que retornaria null e criaria duplicata)
        const { data: agendasExistentes } = await supabaseAdmin
          .from("agenda")
          .select("id, titulo, descricao, data_hora")
          .eq("lead_id", lead.id)
          .eq("created_by", "ia")
          .gte("data_hora", new Date().toISOString())
          .order("created_at", { ascending: false })
          .limit(1);
        const jaExiste = agendasExistentes?.[0] ?? null;

        {
          // Formata o telefone como "(17) 99114-1010" quando o cliente não disse o nome
          // — mais legível que "Lead 1010" e permite o gerente ligar direto
          const formatPhone = (p: string) => {
            const digits = p.replace(/\D/g, "");
            const semDDI = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
            if (semDDI.length === 11) return `(${semDDI.slice(0, 2)}) ${semDDI.slice(2, 7)}-${semDDI.slice(7)}`;
            if (semDDI.length === 10) return `(${semDDI.slice(0, 2)}) ${semDDI.slice(2, 6)}-${semDDI.slice(6)}`;
            return `Lead ${p.slice(-4)}`;
          };
          const nomeLead = lead.nome || formatPhone(phone);
          // Usa o veículo confirmado do lead (veiculo_id), não o resultado de busca semântica
          const veiculoFoco = veiculoPrincipal ?? topVeiculos[0] ?? null;
          const veiculoLabel = veiculoFoco ? ` — ${veiculoFoco.marca} ${veiculoFoco.modelo}` : "";

          // Extrai a data/hora de visita — aceita expressões vagas comuns ("amanhã à tarde",
          // "sábado cedo", "passo aí depois do almoço"). Esses horários são convertidos em
          // slots padrão da loja, refletindo como cliente de revenda realmente fala.
          let dataHoraAgenda: string | null = null;
          let horaAproximada = false; // true quando o slot foi inferido de expressão vaga
          try {
            const agora = new Date();
            const hoje = agora.toLocaleDateString("pt-BR", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
            const anoAtual = agora.getFullYear();
            const parseResult = await geminiFlashSales.generateContent({
              contents: [{ role: "user", parts: [{ text:
`Hoje é ${hoje} (${agora.toISOString()}). Ano atual: ${anoAtual}.

Extraia o COMPROMISSO DE VISITA com base na mensagem do cliente:
Cliente disse: "${userMessage}"
Resumo da conversa: "${resumo}"
Resposta do agente: "${aiResponse}"

REGRAS DE INTERPRETAÇÃO:
1. Se o cliente disser apenas o DIA sem hora, use os SLOTS PADRÃO de loja de carro:
   - "cedo" / "manhã" / "de manhã" → 09:00
   - "depois do almoço" / "tarde" / "à tarde" → 14:00
   - "fim da tarde" / "final do dia" → 17:00
   - "noite" → 18:30
   - apenas "amanhã" / "sábado" / dia sem período → 10:00 (slot padrão)
2. Se o cliente disser apenas o MÊS/DIA, use o próximo evento futuro (não o passado).
3. NUNCA retorne data_hora no PASSADO. Se a data inferida já passou, NÃO retorne.
4. Se o cliente NÃO mencionou nenhuma indicação de quando (nem "amanhã", nem "sábado", nem nada), retorne {"data_hora": null, "hora_aproximada": false}.
5. Se o cliente disse hora EXATA ("14h", "às 10:30"), use ela e marque hora_aproximada=false.
6. Se você inferiu o horário a partir de expressão vaga ("tarde", "cedo"), marque hora_aproximada=true.

Retorne JSON estrito:
{"data_hora": "ISO8601 com timezone -03:00" ou null, "hora_aproximada": true/false}`
              }] }],
              generationConfig: { responseMimeType: "application/json" },
            });
            const parsed = JSON.parse(parseResult.response.text());
            // Só entra na agenda o dia que o CLIENTE confirmou (lib/visita-confirmada),
            // e só se a loja abre nesse dia.
            const diaOk = diaConfirmado({
              cliente: mensagemClientePura, ultimaDoAgente: ultimaMsgAgenteSozinha,
              clienteAntes: historico.filter((h: any) => h?.role === "user").map((h: any) => semBlocosDeContexto(String(h?.parts?.[0]?.text ?? ""))),
            });
            const semanaLoja = lerHorario(garageConfig?.horario_funcionamento);
            const diaSP = parsed.data_hora && !isNaN(new Date(parsed.data_hora).getTime())
              ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(parsed.data_hora)) : null;
            const diaFechado = !!diaOk && !!semanaLoja && !faixaDoDia(semanaLoja, new Date(`${diaOk}T15:00:00Z`)).faixa;
            if (parsed.data_hora && (!diaOk || diaSP !== diaOk || diaFechado)) {
              console.log(`📅 [Auto-agenda] sem dia confirmado pelo cliente (modelo: ${parsed.data_hora}, confirmado: ${diaOk ?? "nenhum"}${diaFechado ? ", loja fechada" : ""}) — não agenda`);
              parsed.data_hora = null;
            }
            if (parsed.data_hora) {
              const candidateDate = new Date(parsed.data_hora);
              // GUARDA: rejeita data inválida ou no passado
              if (!isNaN(candidateDate.getTime()) && candidateDate.getTime() > agora.getTime()) {
                dataHoraAgenda = parsed.data_hora;
                horaAproximada = !!parsed.hora_aproximada;
              } else {
                console.warn(`⚠️ [Auto-agenda] data_hora rejeitada (inválida ou no passado): ${parsed.data_hora}`);
              }
            }
          } catch {
            // sem data — não cria agenda agora, vai criar quando o cliente confirmar
          }

          if (dataHoraAgenda) {
            const aproxLabel = horaAproximada ? " (horário aproximado)" : "";
            const novoTitulo = `Visita - ${nomeLead}${veiculoLabel}${aproxLabel}`;
            const novaDescricao = [
              resumo || null,
              veiculoLabel ? `Interesse: ${veiculoLabel.trim()}` : null,
              `Telefone: ${phone}`,
              horaAproximada ? "⚠️ Horário aproximado — confirmar com cliente" : null,
            ].filter(Boolean).join("\n");

            if (jaExiste) {
              // Já existe agenda — atualiza SE algo mudou (carro, descrição, ou data).
              // Cobre o caso: lead trocou de vínculo (Compass virou Mobi virou Compass) e
              // a agenda antiga ficou com o nome errado.
              const mudouTitulo = jaExiste.titulo !== novoTitulo;
              const mudouDescricao = jaExiste.descricao !== novaDescricao;
              const mudouData = jaExiste.data_hora !== dataHoraAgenda;
              if (mudouTitulo || mudouDescricao || mudouData) {
                await supabaseAdmin
                  .from("agenda")
                  .update({
                    titulo: novoTitulo,
                    descricao: novaDescricao,
                    data_hora: dataHoraAgenda,
                  })
                  .eq("id", jaExiste.id);
                console.log(`📅 Auto-agenda ATUALIZADA para lead ${lead.id} — ${dataHoraAgenda} (${mudouTitulo ? "carro " : ""}${mudouData ? "data " : ""}mudou)`);
              }
            } else {
              await supabaseAdmin.from("agenda").insert({
                user_id: tenantUserId,
                titulo: novoTitulo,
                descricao: novaDescricao,
                data_hora: dataHoraAgenda,
                tipo: "visita",
                lead_id: lead.id,
                created_by: "ia",
              });
              console.log(`📅 Auto-agenda criada para lead ${lead.id} — ${dataHoraAgenda}${horaAproximada ? " (aproximada)" : ""}`);

              // Avança etapa_funil → AGENDADO quando visita confirmada
              const etapaAgora = (lead as any).etapa_funil || "NOVO";
              if (["NOVO", "INTERESSADO"].includes(etapaAgora)) {
                await supabaseAdmin.from("leads").update({ etapa_funil: "AGENDADO" }).eq("id", lead.id);
                console.log(`🏷️ etapa_funil → AGENDADO (lead ${lead.id})`);
              }
            }
          } else {
            console.log(`📅 Auto-agenda aguardando indicação de quando (lead ${lead.id})`);
          }
        }
      }
    }
  }

  // ── 14. Transbordo com Briefing (QUENTE) — só dispara na transição para QUENTE ─
  const eraPreviamenteQuente = (lead as any)?.status === "QUENTE";
  if (propostaNesteTurno && eraPreviamenteQuente && !alertaGerenteJaEnviado && gerentePhone && lead) {
    const vf = veiculoPrincipal ?? topVeiculos[0] ?? null;
    const precoVf = vf?.preco_sugerido ? ` (anunciado R$ ${Number(vf.preco_sugerido).toLocaleString("pt-BR")})` : "";
    await sendAlertComLink(
      gerentePhone,
      `💰 *PROPOSTA DO CLIENTE*\n\n` +
      `👤 Cliente: ${nomeCliente || phone}\n` +
      `📱 Número: +${phone}\n` +
      `🚗 Veículo: ${vf ? `${vf.marca} ${vf.modelo}` : "veículo em negociação"}${precoVf}\n\n` +
      `💬 "${mensagemClientePura.slice(0, 300)}"\n\n` +
      `👉 Responda a esta mensagem com a contraproposta para o agente passar ao cliente.`,
      phone
    ).catch((err: any) => console.error("❌ Alerta de proposta não entregue:", err?.message?.slice(0, 300)));
    alertaGerenteJaEnviado = true;
  }
  if (temperatura === "QUENTE" && !eraPreviamenteQuente && lead) {
    // Usa veiculoPrincipal (carro real em negociação) — topVeiculos[0] pode ser diferente
    const topVeiculo = veiculoPrincipal ?? topVeiculos[0];
    const gerenteWa = garageConfig?.whatsapp ?? null;
    if (topVeiculo?.id && gerenteWa) {
      // Resolve o vendedor de destino: especialista do carro > rodízio > gerente.
      // O modo de distribuição é por tenant (config_garage.distribuicao_modo).
      let distribuicaoModo = "hibrido";
      const { data: cfgDist } = await supabaseAdmin
        .from("config_garage")
        .select("distribuicao_modo")
        .eq("user_id", tenantUserId)
        .order("created_at", { ascending: false })
        .limit(1);
      if (cfgDist?.[0]?.distribuicao_modo) distribuicaoModo = cfgDist[0].distribuicao_modo;

      const alvo = await resolverVendedor({
        tenantUserId,
        distribuicaoModo,
        veiculoId: topVeiculo.id,
      });

      // Carimba o lead com o vendedor escolhido — passa a aparecer no painel dele.
      // (Especialista assume mesmo que o lead já tivesse caído em outro vendedor.)
      if (alvo?.id) {
        await supabaseAdmin.from("leads").update({ vendedor_id: alvo.id }).eq("id", lead.id);
        console.log(`👤 [Distribuição:${alvo.origem}] Lead ${lead.id} → ${alvo.nome ?? alvo.id}`);
      }

      const normalizarWa = (n: string) => {
        const digits = n.replace(/\D/g, "");
        return digits.startsWith("55") ? digits : `55${digits}`;
      };
      const destinoWa = normalizarWa(alvo?.whatsapp ?? gerenteWa);
      const nomeCarro = `${topVeiculo.marca} ${topVeiculo.modelo}`;
      const historicoFormatado =
        historico
          .map(
            (h: any) =>
              `${h.role === "user" ? "Cliente" : "Agente"}: ${h.parts[0].text}`
          )
          .join("\n") || "Sem histórico.";
      const briefing = buildBriefingVendedor(
        phone,
        nomeCarro,
        resumo,
        historicoFormatado,
        temperatura,
        nomeEmpresa
      );
      console.log(`🔥 Lead ${temperatura} — enviando alerta para ${destinoWa}`);
      if (!useAvisa && metaCreds.phoneNumberId && metaCreds.accessToken) {
        // Pelo sendAlertComLink, como os outros alertas: fora da janela de 24h
        // vai por template (ou fila). O botão direto a Meta aceita e descarta
        // depois — Bonitão, 07-09/11: 16 alertas de lead quente nunca chegaram.
        await sendAlertComLink(destinoWa, briefing.texto, phone);
      } else {
        await sendAlert(destinoWa, `${briefing.texto}\n\n${briefing.waLink}`)
          .then(() => console.log(`✅ Alerta enviado ao vendedor via Avisa (${destinoWa})`))
          .catch((e: any) => console.error(`❌ Alerta ao vendedor falhou (${destinoWa}):`, e?.message?.slice(0, 200)));
      }
    }
  }

  // ── 15. Enviar resposta ao cliente ────────────────────────────────────────────
  // Voz quando o tenant habilitou E a política bate E o texto é falável. Qualquer
  // "não" na cadeia cai em texto — só os early-returns acima (handoff, despedida,
  // erro, status) ficam SEMPRE em texto, de propósito: não são momentos pra áudio.
  const entregouAudio = await (async (): Promise<boolean> => {
    if (!garageConfig?.voz_habilitada) return false;

    // Política: 'espelho' = só se o cliente mandou áudio.
    // 'espelho_e_saudacao' = o acima + a primeira resposta da conversa.
    const politica = garageConfig?.voz_politica ?? "espelho";
    const ehSaudacao = historico.length === 0;
    if (!hasAudio && !(politica === "espelho_e_saudacao" && ehSaudacao)) return false;

    // Nunca dois áudios seguidos: cansa o cliente e vira "muro de voz".
    if (lead?.id) {
      const { data: ultima } = await supabaseAdmin
        .from("mensagens")
        .select("media_tipo")
        .eq("lead_id", lead.id)
        .eq("remetente", "agente")
        .neq("id", mensagemAgenteId ?? "00000000-0000-0000-0000-000000000000")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (ultima?.media_tipo === "audio") return false;
    }

    const falavel = prepararTextoParaVoz(aiResponse, garageConfig?.voz_max_chars ?? 450);
    if (!falavel) return false;

    // Teto de custo por tenant/mês (a ElevenLabs cobra por caractere). Incrementa e
    // já devolve o total; acima do teto degrada pra texto. Contabiliza antes de
    // sintetizar, então superestima um pouco DEPOIS de estourar — irrelevante,
    // porque a partir dali não sintetiza mais nada mesmo.
    const teto = parseInt(process.env.VOZ_TETO_CHARS_MES ?? "150000", 10);
    const { data: totalChars } = await supabaseAdmin
      .rpc("voz_consumo_add", { p_user_id: tenantUserId, p_chars: falavel.length });
    if (typeof totalChars === "number" && totalChars > teto) {
      console.warn(`🔇 [Voz] Teto mensal estourado (${totalChars}/${teto} chars) para ${tenantUserId} — respondendo em texto`);
      return false;
    }

    const voz = await sintetizarVoz(falavel, { vozId: garageConfig?.voz_id ?? undefined });
    if (!voz) return false;

    return sendAudio(phone, voz.ogg).catch((e) => {
      console.warn("⚠️ [Voz] envio falhou, caindo pra texto:", String(e).slice(0, 200));
      return false;
    });
  })();

  const entregouTexto = entregouAudio ? true : await sendText(phone, aiResponse);

  if (!entregouTexto) {
    // Fica delivered=false de propósito: o cron `reprocessar-pendentes`
    // (cenário B) varre exatamente isso e REENVIA entre 10min e 2h. Essa
    // auto-recuperação existe desde sempre e nunca rodou uma vez, porque o
    // update abaixo marcava `true` incondicionalmente — em 47.346 mensagens o
    // banco não tem UMA com delivered=false.
    // A falha em si já foi logada e gravada em `erros_webhook` pelo próprio
    // sendText (registrarFalhaEnvio). Aqui só o encaminhamento pro resgate.
    console.warn(`↩️ [${phone}] Resposta fica delivered=false — o cron reprocessar-pendentes reenvia entre 10min e 2h.`);
  }

  // ── 15a-bis. Convite de visita (config_garage.endereco_convite_ativo) ───────
  // Pedido do gerente da Carmatti (19/08): assim que o agente passa o endereço,
  // emendar duas bolhas — o convite e por quem procurar na chegada. Era instrução
  // de prompt e saía quando a IA lembrava; aqui é determinístico.
  // Uma vez por lead: repetir a cada menção de endereço soaria robótico.
  if (
    entregouTexto &&
    lead?.id &&
    garageConfig?.endereco_convite_ativo &&
    respostaContemEndereco(
      aiResponse,
      [garageConfig?.endereco, garageConfig?.endereco_complemento].filter(Boolean).join(" ")
    )
  ) {
    const quemProcurar = [garageConfig?.nome_usuario, garageConfig?.cargo_usuario]
      .map((t) => (t ?? "").trim())
      .filter(Boolean)
      .join(" ") || (garageConfig?.nome_agente ?? "").trim();

    const bolhas = [
      "Quando posso te aguardar aqui na loja?",
      quemProcurar ? `Chegando aqui procura por ${quemProcurar}.` : "",
    ].filter(Boolean);

    const { data: jaConvidou } = await supabaseAdmin
      .from("mensagens")
      .select("id")
      .eq("lead_id", lead.id)
      .eq("content", bolhas[0])
      .limit(1)
      .maybeSingle();

    if (!jaConvidou) {
      for (const bolha of bolhas) {
        const ok = await sendText(phone, bolha);
        await supabaseAdmin.from("mensagens").insert({
          lead_id: lead.id,
          content: bolha,
          remetente: "agente",
          delivered: ok,
        });
        await new Promise((r) => setTimeout(r, 1200));
      }
      console.log(`📍 [Convite de visita] ${bolhas.length} bolhas emendadas ao endereço para ${phone}`);
    }
  }

  if (mensagemAgenteId) {
    // content já guarda o texto integral da fala — o histórico é a memória do agente
    // e um placeholder "🎤 áudio" cegaria as respostas seguintes. media_tipo só marca
    // o formato pro chat da plataforma.
    await supabaseAdmin
      .from("mensagens")
      .update({ delivered: entregouTexto, ...(entregouAudio ? { media_tipo: "audio" } : {}) })
      .eq("id", mensagemAgenteId);
  }
  console.log(`✅ Mensagem processada para ${phone} | temperatura: ${temperatura}`);

  // ── 15b. Troca de veículo — REMOVIDO ──
  // O handoff de troca agora acontece quando o cliente ENVIA FOTOS (interceptor 10c),
  // não na menção da palavra "troca". Assim a IA fica ativa para pedir e receber as
  // fotos; só aí avisa o gerente e entra em stand-by ("já passei pro setor de avaliação").
  // Isso evita que a palavra "troca" trave o lead antes das fotos chegarem.

  // ── 15c. Financiamento — REMOVIDO ──
  // Virou o passo 10d (coleta de entrada/CPF/nascimento ANTES do Gemini). O
  // detector daqui rodava DEPOIS da resposta da IA e com regex furada
  // ("parcelar" não casava) — a IA já tinha prometido condição de crédito.

  if (lead?.id) await releaseLeadLock(tenantUserId, lead.id).catch(() => {});
}
