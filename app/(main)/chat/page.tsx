"use client";

import { useEffect, useState, useRef, useCallback, useMemo, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { useUserRole } from "@/components/SidebarWrapper";
import { useNaoLidas } from "@/components/NaoLidas";
import { origemCfg } from "@/lib/origens";
import { fotosDoDireto, textoSemAvisoDeFoto, temMarcaDeCarro, partesDoTexto } from "@/lib/midia-chat";
import type { CarroDaMarca } from "@/lib/post-direct";
import { janelaFechada, regraAnexo, rotuloDoAnexo } from "@/lib/chat-envio";
import { useEnvio, itemDeReenvio, type ItemEnvio } from "@/components/chat/useEnvio";
import {
  useInfoCanal, prepararArquivo, PreviaAnexo, EnviarCarro,
  StatusMensagem, BolhaPendente, AvisoJanela,
} from "@/components/chat/EnvioUI";
import {
  Send, MessageSquare, Phone, Bot, ArrowLeft,
  Search, User, Zap, ChevronDown, ChevronUp, Trash2, Kanban, X, Mic, Car,
  Bell, BellOff, Volume2, VolumeX, Paperclip, FileText,
  Reply, Lock, ArrowRightLeft, Info,
} from "lucide-react";
import { useRespostasRapidas, ListaRespostas, GerenciarRespostas, preencherVariaveis } from "@/components/chat/RespostasRapidas";
import { SeletorEmoji } from "@/components/chat/SeletorEmoji";
import { GravadorAudio, suportaGravacao } from "@/components/chat/GravadorAudio";
import { useNotasInternas, NotaBolha, type NotaInterna } from "@/components/chat/NotasInternas";
import { TransferirConversa } from "@/components/chat/TransferirConversa";
import { lerRascunho, gravarRascunho } from "@/components/chat/rascunho";
import { PainelLead } from "@/components/chat/PainelLead";
import { SeletorEtapa, useEtapaLead } from "@/components/chat/SeletorEtapa";

type UltimaMensagem = {
  content: string;
  created_at: string;
  remetente: "usuario" | "agente";
  enviado_por_humano?: boolean;
};

type Lead = {
  id: string;
  wa_id: string;
  nome: string | null;
  vendedor_id?: string | null;
  status: string | null;
  origem: string | null;
  origem_mensagem: string | null;
  resumo_negociacao: string | null;
  updated_at: string;
  em_atendimento_humano: boolean;
  // Lead do Instagram: wa_id é "ig:<id>", sem telefone (migration 065).
  canal?: string | null;
  ig_username?: string | null;
  // Modo lead-only (agente no celular pessoal do dono): null = aguardando decisão,
  // true = lead liberado, false = contato pessoal. Ver lib/lead-gate.ts.
  ia_liberada: boolean | null;
  veiculos: { marca: string; modelo: string } | null;
  veiculo_id?: string | null;
  ultimaMensagem?: UltimaMensagem | null;
};

type Mensagem = {
  id: string;
  lead_id: string;
  content: string;
  remetente: "usuario" | "agente";
  created_at: string;
  media_url?: string | null;
  media_tipo?: "foto" | "video" | "audio" | "documento" | null;
  enviado_por_humano?: boolean;
  // Migration 080 — ausentes enquanto não for aplicada.
  status_envio?: string | null;
  erro_envio?: string | null;
  canal_msg_id?: string | null;
  // Migration 081 — trecho da mensagem respondida (ausente até aplicar).
  citado_texto?: string | null;
};

const STATUS_CONFIG: Record<string, { label: string; color: string; dot: string }> = {
  PROBLEMA: { label: "Pós-venda", color: "text-red-700 bg-red-100 border-red-300",       dot: "bg-red-600"   },
  QUENTE:   { label: "Quente",    color: "text-red-600 bg-red-50 border-red-100",          dot: "bg-red-500"   },
  MORNO:    { label: "Morno",     color: "text-amber-600 bg-amber-50 border-amber-100",    dot: "bg-amber-400" },
  FRIO:     { label: "Frio",      color: "text-blue-600 bg-blue-50 border-blue-100",       dot: "bg-blue-400"  },
};

// O que aparece no lugar do telefone. Lead do Instagram não tem número: mostra o
// @, e nunca o id cru ("ig:1784...").
function contatoDoLead(l: { wa_id: string; canal?: string | null; ig_username?: string | null }): string {
  if (l.canal === "instagram") return l.ig_username ? `@${l.ig_username}` : "Instagram";
  if (l.canal === "facebook") return "Messenger";
  return l.wa_id;
}

// Canal da conversa. Lead sem canal (ou com outro valor) é WhatsApp.
type Canal = "whatsapp" | "instagram" | "facebook";
function canalDoLead(l: { canal?: string | null }): Canal {
  if (l.canal === "instagram") return "instagram";
  if (l.canal === "facebook") return "facebook";
  return "whatsapp";
}
const CANAL_NOME: Record<Canal, string> = { whatsapp: "WhatsApp", instagram: "Instagram", facebook: "Messenger" };

// Selo pequeno do canal (mesmas cores dos botões de abrir conversa no cabeçalho).
function SeloCanal({ canal }: { canal: Canal }) {
  if (canal === "instagram") {
    return <span title="Instagram" className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded-md bg-pink-500 text-white text-[7px] font-black leading-none flex-shrink-0">IG</span>;
  }
  if (canal === "facebook") {
    return <span title="Messenger" className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded-md bg-blue-600 text-white text-[7px] font-black leading-none flex-shrink-0">FB</span>;
  }
  return <span title="WhatsApp" className="inline-flex items-center justify-center w-[16px] h-[16px] rounded-md bg-green-500 text-white flex-shrink-0"><Phone size={9} /></span>;
}

// Prazo de resposta da Meta para Instagram/Messenger: 24h livres; 7 dias no máximo.
const HORA_MS = 3600_000;
function prazoMeta(ultimaDoCliente: string | null, agora: number): { horas: number; faixa: "ok" | "aviso" | "bloqueado" } | null {
  if (!ultimaDoCliente) return null; // sem mensagem do cliente: não bloqueia, o servidor decide
  const horas = (agora - new Date(ultimaDoCliente).getTime()) / HORA_MS;
  if (horas <= 24) return { horas, faixa: "ok" };
  if (horas <= 168) return { horas, faixa: "aviso" };
  return { horas, faixa: "bloqueado" };
}

// De onde o lead veio (campo `origem`) — mapa único em lib/origens.ts, o mesmo
// usado pelo dashboard e pela página /origem-leads.

const FILTROS = ["Todos", "NAO_LIDAS", "QUENTE", "MORNO", "FRIO", "HUMANO", "AGUARDANDO_IA", "SEM_ATENDIMENTO", "PROBLEMA", "PESSOAIS"] as const;
type Filtro = typeof FILTROS[number];
const FILTRO_LABELS: Record<string, string> = {
  Todos: "Todos", NAO_LIDAS: "Não lidas", QUENTE: "Quente", MORNO: "Morno", FRIO: "Frio", HUMANO: "Humano", AGUARDANDO_IA: "Liberar?", SEM_ATENDIMENTO: "Sem Atend.", PROBLEMA: "Pós-venda", PESSOAIS: "Pessoais",
};
const FILTRO_COLORS: Record<string, { active: string; inactive: string }> = {
  Todos:    { active: "bg-gray-900 text-white",          inactive: "bg-gray-50 text-gray-400 hover:bg-gray-100" },
  NAO_LIDAS: { active: "bg-emerald-600 text-white",     inactive: "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200" },
  QUENTE:   { active: "bg-red-500 text-white",           inactive: "bg-red-50 text-red-500 hover:bg-red-100 border border-red-100" },
  MORNO:    { active: "bg-amber-400 text-white",         inactive: "bg-amber-50 text-amber-500 hover:bg-amber-100 border border-amber-100" },
  FRIO:     { active: "bg-blue-400 text-white",          inactive: "bg-blue-50 text-blue-500 hover:bg-blue-100 border border-blue-100" },
  HUMANO:   { active: "bg-green-600 text-white",         inactive: "bg-green-50 text-green-700 hover:bg-green-100 border border-green-200" },
  AGUARDANDO_IA: { active: "bg-violet-600 text-white",   inactive: "bg-violet-50 text-violet-700 hover:bg-violet-100 border border-violet-200" },
  SEM_ATENDIMENTO: { active: "bg-orange-500 text-white", inactive: "bg-orange-50 text-orange-600 hover:bg-orange-100 border border-orange-200" },
  PROBLEMA: { active: "bg-red-600 text-white",           inactive: "bg-red-50 text-red-700 hover:bg-red-100 border border-red-200" },
  PESSOAIS: { active: "bg-gray-700 text-white",          inactive: "bg-gray-50 text-gray-400 hover:bg-gray-100 border border-gray-200" },
};

function formatTime(dateStr: string) {
  const date = new Date(dateStr);
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "agora";
  if (mins < 60) return `${mins}min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function previewMensagem(msg: UltimaMensagem | null | undefined): string {
  if (!msg) return "Aguardando mensagens...";
  const prefix = msg.remetente === "agente" ? (msg.enviado_por_humano ? "Vendedor: " : "IA: ") : "";
  const text = msg.content.replace(/\n/g, " ").trim();
  return prefix + (text.length > 55 ? text.slice(0, 55) + "…" : text);
}

function CentralChatInner() {
  const { effectiveUserId, isVendedor } = useUserRole();
  const searchParams = useSearchParams();
  const [meuVendedorId, setMeuVendedorId] = useState<string | null>(null);
  const [vendedorResolvido, setVendedorResolvido] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [input, setInput] = useState("");
  const [anexo, setAnexo] = useState<File | null>(null);
  const [escolhendoCarro, setEscolhendoCarro] = useState(false);
  // Etapa C: resposta citada, nota interna, áudio, transferência, respostas rápidas.
  const [respondendo, setRespondendo] = useState<{ id: string | null; trecho: string; autor: string } | null>(null);
  const [modoNota, setModoNota] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [podeGravar, setPodeGravar] = useState(false);
  const [transferindo, setTransferindo] = useState(false);
  const [gerenciandoRR, setGerenciandoRR] = useState(false);
  const [nomeLoja, setNomeLoja] = useState<string | null>(null);
  const [meuNome, setMeuNome] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setPodeGravar(suportaGravacao()); }, []);
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setMeuNome((data.user?.user_metadata?.nome as string) ?? null));
  }, []);
  const [topoFeedback, setTopoFeedback] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [imagemAmpliada, setImagemAmpliada] = useState<string | null>(null);
  // Painel do lead (desktop: coluna; celular: tela cheia) e busca na conversa.
  const [painelAberto, setPainelAberto] = useState(false);
  const [buscaAberta, setBuscaAberta] = useState(false);
  const [buscaTexto, setBuscaTexto] = useState("");
  // 0 = acerto mais recente; sobe para acertos mais antigos.
  const [buscaOffset, setBuscaOffset] = useState(0);
  useEffect(() => {
    if (!imagemAmpliada) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setImagemAmpliada(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [imagemAmpliada]);
  const [busca, setBusca] = useState("");
  const [filtro, setFiltro] = useState<Filtro>("Todos");
  // Filtro por canal (server-side, junto com o de status). "Todos" = sem filtro.
  const [canalFiltro, setCanalFiltro] = useState<"Todos" | Canal>("Todos");
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const [paginaLeads, setPaginaLeads] = useState(0);
  const [totalLeads, setTotalLeads] = useState(0);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const PAGE_SIZE = 60;
  // Última página aberta com "Ver mais". A atualização automática (poll de 10s e
  // realtime) recarrega até ela — recarregando só a primeira, a lista encolhia e
  // a rolagem voltava sozinha (Carmatti, 05/12).
  const paginasAbertasRef = useRef(0);

  // Não lidas deste usuário (vazio enquanto a migration 079 não estiver aplicada).
  const {
    disponivel: temNaoLidas, porLead: naoLidas, marcarLida, definirAberta,
    mudo, alternarSom, avisos, alternarAvisos,
  } = useNaoLidas();
  // Ref: o filtro "Não lidas" lê os ids sem recriar carregarLeads a cada mensagem.
  const naoLidasRef = useRef(naoLidas);
  naoLidasRef.current = naoLidas;

  // Modo lead-only: agente rodando no celular pessoal do dono. Só nesse modo
  // faz sentido mostrar o filtro "Liberar?" e os botões de liberar/marcar
  // pessoal — nos demais tenants ia_liberada é null pra todo mundo.
  const [leadOnly, setLeadOnly] = useState(false);
  // Conversas paradas antes desta data ficam fora da lista (config_garage.chat_oculta_ate,
  // migration 076) — nada é apagado. undefined = ainda lendo a config.
  const [ocultaAte, setOcultaAte] = useState<string | null | undefined>(undefined);
  const [mostrarAntigos, setMostrarAntigos] = useState(false);
  useEffect(() => {
    if (!effectiveUserId) return;
    let ativo = true;
    (async () => {
      const { data } = await supabase
        .from("config_garage")
        .select("ia_modo_lead_only, chat_oculta_ate, nome_empresa")
        .eq("user_id", effectiveUserId)
        .order("created_at", { ascending: false })
        .limit(1);
      if (!ativo) return;
      setNomeLoja(data?.[0]?.nome_empresa ?? null);
      setLeadOnly(data?.[0]?.ia_modo_lead_only === true);
      setOcultaAte(data?.[0]?.chat_oculta_ate ?? null);
    })();
    return () => { ativo = false; };
  }, [effectiveUserId]);

  // Permite abrir o chat já filtrado via URL (ex.: ?filtro=SEM_ATENDIMENTO vindo do dashboard)
  useEffect(() => {
    const f = new URLSearchParams(window.location.search).get("filtro");
    if (f && (FILTROS as readonly string[]).includes(f)) setFiltro(f as Filtro);
  }, []);

  // Resolve o id do vendedor logado (na tabela vendedores) p/ filtrar só os leads dele
  useEffect(() => {
    if (!isVendedor) { setVendedorResolvido(true); return; }
    let ativo = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data } = await supabase
          .from("vendedores")
          .select("id")
          .eq("auth_user_id", user.id)
          .maybeSingle();
        if (ativo) setMeuVendedorId(data?.id ?? null);
      }
      if (ativo) setVendedorResolvido(true);
    })();
    return () => { ativo = false; };
  }, [isVendedor]);

  const carregarLeads = useCallback(async (pagina = 0, acumular = false) => {
    if (!effectiveUserId) return;
    if (isVendedor && !vendedorResolvido) return; // espera resolver o vendedor antes de listar
    if (ocultaAte === undefined) return;          // espera a config pra não piscar a lista inteira

    let query = supabase
      .from("leads")
      // A última mensagem vem embutida, 1 por lead. A busca separada com
      // limit(nº de leads) trazia as N mais recentes NO TOTAL: quase todo
      // contato aparecia como "Aguardando mensagens...".
      .select("*, veiculos(marca, modelo), mensagens(content, created_at, remetente, enviado_por_humano)", { count: "exact" })
      .eq("user_id", effectiveUserId);

    // Vendedor vê só os leads atribuídos a ele; gerente/dono vê todos.
    // Sem registro na tabela vendedores → nenhum lead (id impossível).
    if (isVendedor) {
      query = query.eq("vendedor_id", meuVendedorId ?? "00000000-0000-0000-0000-000000000000");
    }

    // Filtro server-side: sem isso os leads em HUMANO ficam enterrados após a pág 1
    // (leads antigos com updated_at velho nunca aparecem no filtro client-side).
    // Contato marcado como pessoal (ia_liberada=false) some de todas as abas e só
    // aparece em "Pessoais": dono que usa o celular pessoal no AutoZap
    // (coexistência) não quer conversa particular na lista de leads.
    if (filtro === "PESSOAIS") {
      query = query.eq("ia_liberada", false);
    } else {
      query = query.or("ia_liberada.is.null,ia_liberada.eq.true");
      // Cliente que escreve de novo sobe o updated_at e volta pra lista sozinho.
      if (ocultaAte && !mostrarAntigos) query = query.gte("updated_at", ocultaAte);
    }

    if (filtro === "PESSOAIS") {
      // já filtrado acima
    } else if (filtro === "NAO_LIDAS") {
      // Já vem ordenado (humano primeiro); o corte mantém a URL num tamanho aceito.
      const ids = [...naoLidasRef.current.keys()].slice(0, 150);
      query = query.in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
    } else if (filtro === "HUMANO") {
      query = query.eq("em_atendimento_humano", true);
    } else if (filtro === "AGUARDANDO_IA") {
      // Modo lead-only: contatos que chegaram no número pessoal do dono e não
      // foram classificados como lead — a IA ficou muda esperando ele decidir.
      query = query.is("ia_liberada", null);
    } else if (filtro === "SEM_ATENDIMENTO") {
      // Mesma regra do card do dashboard: humano + anúncio + >48h + última msg do CLIENTE.
      // A lógica de "última mensagem" mora na função SQL leads_sem_atendimento_ids.
      const { data: saRows } = await supabase.rpc("leads_sem_atendimento_ids", { p_user_id: effectiveUserId });
      const saIds = ((saRows ?? []) as { lead_id: string }[]).map((r) => r.lead_id);
      query = query.in("id", saIds.length ? saIds : ["00000000-0000-0000-0000-000000000000"]);
    } else if (filtro !== "Todos") {
      query = query.eq("status", filtro);
    }

    // Filtro de canal: lead sem canal (nulo) conta como WhatsApp.
    if (canalFiltro === "instagram") query = query.eq("canal", "instagram");
    else if (canalFiltro === "facebook") query = query.eq("canal", "facebook");
    else if (canalFiltro === "whatsapp") query = query.or("canal.is.null,canal.not.in.(instagram,facebook)");

    // Ver mais: busca só a página nova. Atualização: busca tudo que já está aberto.
    const de = acumular ? pagina * PAGE_SIZE : 0;
    const ate = ((acumular ? pagina : paginasAbertasRef.current) + 1) * PAGE_SIZE - 1;
    const { data: leadsData, count } = await query
      .order("updated_at", { ascending: false })
      .order("created_at", { referencedTable: "mensagens", ascending: false })
      .limit(1, { referencedTable: "mensagens" })
      .range(de, ate);

    if (!leadsData) return;
    if (count !== null) setTotalLeads(count);

    const novos = leadsData.map(({ mensagens: ultimas, ...l }) => ({
      ...l,
      em_atendimento_humano: l.em_atendimento_humano ?? false,
      ia_liberada: l.ia_liberada ?? null,
      ultimaMensagem: (ultimas?.[0] ?? null) as UltimaMensagem | null,
    })) as Lead[];

    if (acumular) {
      paginasAbertasRef.current = pagina;
      setLeads(prev => [...prev, ...novos.filter(n => !prev.some(p => p.id === n.id))]);
      setPaginaLeads(pagina);
    } else {
      setLeads(novos);
    }
  }, [effectiveUserId, isVendedor, meuVendedorId, vendedorResolvido, filtro, canalFiltro, ocultaAte, mostrarAntigos]);

  const carregarMais = async () => {
    setCarregandoMais(true);
    await carregarLeads(paginaLeads + 1, true);
    setCarregandoMais(false);
  };

  // Carros do tenant, só pra transformar a marca "#COD" do link em cartão.
  const [carros, setCarros] = useState<CarroDaMarca[]>([]);
  const temMarca = mensagens.some((m) => temMarcaDeCarro(m.content));
  useEffect(() => {
    if (!temMarca || !effectiveUserId) return;
    let ativo = true;
    (async () => {
      const { data } = await supabase
        .from("veiculos")
        .select("id, marca, modelo, ano, ano_modelo")
        .eq("user_id", effectiveUserId);
      if (ativo && data) setCarros(data as CarroDaMarca[]);
    })();
    return () => { ativo = false; };
  }, [temMarca, effectiveUserId, selectedLead?.id]);

  const carregarMensagens = useCallback(async (leadId: string, opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoadingMsgs(true);
    const { data } = await supabase
      .from("mensagens")
      .select("*")
      .eq("lead_id", leadId)
      .order("created_at", { ascending: true });
    if (data) {
      // Evita rerender desnecessário se nada mudou (poll comparando IDs)
      setMensagens((prev) => {
        const nova = data as Mensagem[];
        // A foto do direct entra na linha depois dela: media_url também conta.
        if (prev.length === nova.length && prev.every((m, i) => m.id === nova[i].id && m.media_url === nova[i].media_url && m.status_envio === nova[i].status_envio)) {
          return prev;
        }
        return nova;
      });
    }
    if (!opts?.silent) setLoadingMsgs(false);
  }, []);

  // carregarLeads muda quando o filtro muda: volta pra primeira página.
  useEffect(() => {
    paginasAbertasRef.current = 0;
    setPaginaLeads(0);
    carregarLeads();
  }, [carregarLeads]);

  useEffect(() => {
    if (!effectiveUserId) return;
    const ch = supabase
      .channel(`leads-updates-${effectiveUserId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "leads", filter: `user_id=eq.${effectiveUserId}` }, () => {
        carregarLeads();
      })
      .subscribe((status) => {
        if (status === "SUBSCRIBED") console.log("✅ Realtime leads conectado");
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("⚠️ Realtime leads falhou — fallback polling ativo");
        }
      });

    // Polling de segurança a cada 10s — cobre quedas do Realtime sem
    // sobrecarregar o banco (refetch leve da lista de leads)
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") carregarLeads();
    }, 10000);

    return () => {
      supabase.removeChannel(ch);
      clearInterval(poll);
    };
  }, [carregarLeads, effectiveUserId]);

  // Auto-seleciona conversa via ?wa_id= (deep link do alerta do gerente e do
  // aviso de mensagem nova). Uma vez por wa_id; fora da 1ª página, busca direto.
  const waIdAbertoRef = useRef<string | null>(null);
  useEffect(() => {
    const waId = searchParams.get("wa_id");
    if (!waId || !effectiveUserId || waIdAbertoRef.current === waId) return;
    if (isVendedor && !vendedorResolvido) return;
    const abrir = (lead: Lead) => { waIdAbertoRef.current = waId; setSelectedLead(lead); setShowChat(true); };
    const naLista = leads.find((l) => l.wa_id === waId);
    if (naLista) { abrir(naLista); return; }
    let ativo = true;
    (async () => {
      let q = supabase.from("leads").select("*, veiculos(marca, modelo)")
        .eq("user_id", effectiveUserId).eq("wa_id", waId);
      if (isVendedor) q = q.eq("vendedor_id", meuVendedorId ?? "00000000-0000-0000-0000-000000000000");
      const { data } = await q.limit(1);
      if (!ativo || !data) return;
      if (data[0]) abrir({ ...data[0], em_atendimento_humano: data[0].em_atendimento_humano ?? false } as Lead);
      else waIdAbertoRef.current = waId; // não é desta loja/vendedor: não insiste
    })();
    return () => { ativo = false; };
  }, [leads, searchParams, effectiveUserId, isVendedor, meuVendedorId, vendedorResolvido]);

  // Conversa na frente do usuário = lida. No celular, só com o chat aberto (na
  // lista a conversa fica selecionada mas escondida); aba escondida não marca.
  const [abaVisivel, setAbaVisivel] = useState(true);
  useEffect(() => {
    const ver = () => setAbaVisivel(document.visibilityState === "visible");
    ver();
    document.addEventListener("visibilitychange", ver);
    return () => document.removeEventListener("visibilitychange", ver);
  }, []);
  const idNaTela = selectedLead && abaVisivel && (showChat || (typeof window !== "undefined" && window.matchMedia("(min-width: 768px)").matches))
    ? selectedLead.id : null;
  const naoLidaNaTela = idNaTela ? naoLidas.get(idNaTela)?.ultima : undefined;
  useEffect(() => {
    definirAberta(idNaTela);
    return () => definirAberta(null);
  }, [idNaTela, definirAberta]);
  // Marca ao abrir e a cada mensagem nova com a conversa aberta.
  useEffect(() => {
    if (idNaTela && naoLidaNaTela) marcarLida(idNaTela);
  }, [idNaTela, naoLidaNaTela, marcarLida]);

  // Sincroniza selectedLead quando leads são recarregados (ex: em_atendimento_humano mudou)
  useEffect(() => {
    if (!selectedLead) return;
    const atualizado = leads.find((l) => l.id === selectedLead.id);
    if (atualizado) setSelectedLead(atualizado);
  }, [leads]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setAnexo(null);
    setGravando(false); // gravação é da conversa onde começou
    setEscolhendoCarro(false);
    if (!selectedLead) return;
    carregarMensagens(selectedLead.id);
  }, [selectedLead?.id, carregarMensagens]); // eslint-disable-line react-hooks/exhaustive-deps

  // Rascunho e modo voltam ao trocar de conversa: cada conversa guarda o seu.
  useEffect(() => {
    setModoNota(false);
    setRespondendo(null);
    setInput(selectedLead ? lerRascunho(selectedLead.id, "msg") : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLead?.id]);

  useEffect(() => {
    if (!selectedLead) return;
    const leadId = selectedLead.id;
    const ch = supabase
      .channel(`msgs-${leadId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "mensagens", filter: `lead_id=eq.${leadId}` },
        (payload) => {
          const newMsg = payload.new as Mensagem;
          // Evita duplicar mensagem que já está na lista (vinda do polling)
          setMensagens((prev) => {
            if (prev.some((m) => m.id === newMsg.id)) return prev;
            return [...prev, newMsg];
          });
          setLeads((prev) => prev.map((l) =>
            l.id === leadId
              ? { ...l, ultimaMensagem: { content: newMsg.content, created_at: newMsg.created_at, remetente: newMsg.remetente, enviado_por_humano: newMsg.enviado_por_humano } }
              : l
          ));
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") console.log(`✅ Realtime msgs do lead ${leadId} conectado`);
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn(`⚠️ Realtime msgs falhou para lead ${leadId} — fallback polling ativo`);
        }
      });

    // Polling de segurança da conversa aberta a cada 5s
    // (só roda quando a aba está visível, pra não desperdiçar)
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") carregarMensagens(leadId, { silent: true });
    }, 5000);

    return () => {
      supabase.removeChannel(ch);
      clearInterval(poll);
    };
  }, [selectedLead?.id, carregarMensagens]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [mensagens]);

  const assumirConversa = async () => {
    if (!selectedLead) return;
    await fetch("/api/leads/atendimento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lead_id: selectedLead.id, em_atendimento_humano: true }),
    });
    setSelectedLead((prev) => prev ? { ...prev, em_atendimento_humano: true } : prev);
    carregarLeads();
  };

  // Modo lead-only: decide se aquele contato é lead (IA assume e já responde a
  // mensagem que ficou parada) ou pessoal (IA nunca mais tenta).
  const decidirLead = async (liberar: boolean) => {
    if (!selectedLead) return;
    await fetch("/api/leads/atendimento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lead_id: selectedLead.id, ia_liberada: liberar }),
    });
    setSelectedLead((prev) => prev ? { ...prev, ia_liberada: liberar, em_atendimento_humano: liberar ? false : prev.em_atendimento_humano } : prev);
    carregarLeads();
  };

  // Qualquer tenant: esconde o contato da lista (conversa particular do dono) e
  // a IA nunca responde. Desfazer volta pra lista sem mexer no atendimento.
  const marcarPessoal = async (pessoal: boolean) => {
    if (!selectedLead) return;
    if (pessoal && !confirm('Marcar como contato pessoal? A conversa some da lista (fica em "Pessoais") e a IA nunca responde esse contato.')) return;
    await fetch("/api/leads/atendimento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pessoal
        ? { lead_id: selectedLead.id, ia_liberada: false, em_atendimento_humano: true }
        : { lead_id: selectedLead.id, ia_liberada: null }),
    });
    setSelectedLead(null);
    carregarLeads();
  };

  const devolverParaIA = async () => {
    if (!selectedLead) return;
    await fetch("/api/leads/atendimento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lead_id: selectedLead.id, em_atendimento_humano: false }),
    });
    setSelectedLead((prev) => prev ? { ...prev, em_atendimento_humano: false } : prev);
    carregarLeads();
  };

  const moverParaTopoKanban = async () => {
    if (!selectedLead) return;
    const agora = new Date().toISOString();
    await supabase.from("leads").update({ updated_at: agora }).eq("id", selectedLead.id);
    setLeads(prev => prev.map(l => l.id === selectedLead.id ? { ...l, updated_at: agora } : l));
    setTopoFeedback(true);
    setTimeout(() => setTopoFeedback(false), 2500);
  };

  const excluirConversa = async () => {
    if (!selectedLead) return;
    if (!confirm(`Excluir conversa com ${selectedLead.nome || contatoDoLead(selectedLead)}? Esta ação não pode ser desfeita.`)) return;
    await supabase.from("mensagens").delete().eq("lead_id", selectedLead.id);
    await supabase.from("leads").delete().eq("id", selectedLead.id);
    setLeads(prev => prev.filter(l => l.id !== selectedLead.id));
    setSelectedLead(null);
    setMensagens([]);
  };

  // Prazo da Meta (só Instagram/Messenger), contado da última mensagem do CLIENTE.
  const canalConversa = selectedLead ? canalDoLead(selectedLead) : null;
  const ultimaDoCliente = selectedLead
    ? (mensagens.filter((m) => m.lead_id === selectedLead.id && m.remetente === "usuario").slice(-1)[0]?.created_at ?? null)
    : null;
  const prazo = canalConversa && canalConversa !== "whatsapp" ? prazoMeta(ultimaDoCliente, agora) : null;
  const prazoBloqueado = prazo?.faixa === "bloqueado";

  const aoEnviarMensagem = useCallback((leadId: string, nova: Mensagem) => {
    setMensagens((prev) => prev.some((m) => m.id === nova.id) || (prev[0] && prev[0].lead_id !== leadId) ? prev : [...prev, nova]);
  }, []);
  const { pendentes, enviar: enfileirar, tentarDeNovo, descartar } = useEnvio(aoEnviarMensagem);
  const pendentesDaConversa = pendentes.filter((p) => p.leadId === selectedLead?.id);
  const sending = pendentesDaConversa.some((p) => p.estado === "enviando");

  // Etapa C — respostas rápidas, notas internas (tabela própria) e rascunho.
  const rr = useRespostasRapidas(effectiveUserId ?? null, !isVendedor);
  const etapaLead = useEtapaLead(
    selectedLead?.id ?? null,
    effectiveUserId ?? null,
    leads.find((l) => l.id === selectedLead?.id)?.updated_at,
  );
  const notasInt = useNotasInternas(selectedLead?.id ?? null);
  useEffect(() => {
    if (!selectedLead || notasInt.disponivel === false) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") notasInt.carregar(); }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLead?.id, notasInt.disponivel]);
  const linhas = [...mensagens, ...notasInt.notas].sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));

  // Busca na conversa: só mensagens do cliente (texto e legenda), nas já carregadas.
  // O PostgREST devolve no máximo 1000 linhas por consulta: acima disso avisamos.
  const LIMITE_BUSCA = 1000;
  const buscaNorm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const acertosBusca = useMemo(() => {
    const q = buscaNorm(buscaTexto.trim());
    if (!q || !buscaAberta) return [] as string[];
    return mensagens
      .filter((m) => m.remetente === "usuario" && buscaNorm(m.content ?? "").includes(q))
      .map((m) => m.id);
  }, [buscaTexto, buscaAberta, mensagens]);
  const idAtivoBusca = acertosBusca.length ? acertosBusca[acertosBusca.length - 1 - Math.min(buscaOffset, acertosBusca.length - 1)] : null;
  useEffect(() => {
    if (idAtivoBusca) document.getElementById(`msg-${idAtivoBusca}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [idAtivoBusca]);
  useEffect(() => {
    setBuscaAberta(false); setBuscaTexto(""); setBuscaOffset(0);
  }, [selectedLead?.id]);
  const destaqueBusca = (id: string) => {
    if (!acertosBusca.length || !acertosBusca.includes(id)) return "";
    return id === idAtivoBusca ? "rounded-2xl ring-4 ring-amber-400" : "rounded-2xl ring-2 ring-amber-200";
  };

  const mudarTexto = (v: string) => {
    setInput(v);
    if (selectedLead) gravarRascunho(selectedLead.id, modoNota ? "nota" : "msg", v);
  };
  const alternarModo = (nota: boolean) => {
    if (!selectedLead) return;
    setModoNota(nota);
    setInput(lerRascunho(selectedLead.id, nota ? "nota" : "msg"));
  };
  // Insere no cursor (emoji) sem enviar.
  const inserirNoCampo = (trecho: string) => {
    const el = inputRef.current;
    const ini = el?.selectionStart ?? input.length;
    const fim = el?.selectionEnd ?? ini;
    mudarTexto(input.slice(0, ini) + trecho + input.slice(fim));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(ini + trecho.length, ini + trecho.length); });
  };
  // "/" no começo do campo abre a lista de respostas rápidas (não envia).
  const buscaRR = !modoNota && input.startsWith("/") && rr.disponivel ? input.slice(1) : null;
  const respostaRRDeBusca = (busca: string) => {
    const t = busca.trim().toLowerCase();
    return rr.lista.find((r) => !t || r.atalho.toLowerCase().includes(t) || r.texto.toLowerCase().includes(t));
  };

  const salvarNota = async (texto: string) => {
    if (!selectedLead || !effectiveUserId) return;
    setInput("");
    gravarRascunho(selectedLead.id, "nota", "");
    const { data, error } = await supabase.from("mensagens_internas").insert({
      user_id: effectiveUserId,
      lead_id: selectedLead.id,
      autor_nome: meuNome ?? "Equipe",
      tipo: "nota",
      content: texto,
    }).select("id, lead_id, autor_nome, tipo, content, created_at").single();
    if (error || !data) {
      setInput(texto);
      gravarRascunho(selectedLead.id, "nota", texto);
      alert(`Não consegui salvar a nota: ${error?.message ?? "erro desconhecido"}`);
      return;
    }
    notasInt.adicionar(data as NotaInterna);
  };

  // WhatsApp pela Meta: texto livre só chega até 24h depois do cliente (Avisa não tem essa regra).
  const infoCanal = useInfoCanal(selectedLead?.id ?? null);
  const fora24h = !loadingMsgs && mensagens[0]?.lead_id === selectedLead?.id
    && janelaFechada(infoCanal.canal, ultimaDoCliente, agora);

  const despachar = async (itens: ItemEnvio[], opts?: { modelo?: boolean }) => {
    if (!selectedLead || prazoBloqueado) return false;
    if (fora24h && !opts?.modelo && !confirm("A Meta não permite responder depois de 24h: essa mensagem não vai chegar. Envie pelo WhatsApp. Tentar mesmo assim?")) return false;
    const leadId = selectedLead.id;
    // Assume automaticamente ao enviar
    if (!selectedLead.em_atendimento_humano) await assumirConversa();
    enfileirar(leadId, itens);
    return true;
  };

  // Áudio gravado vai direto, sem janela de prévia e sem legenda.
  const enviarGravacao = (arquivo: File) => {
    setGravando(false);
    if (!infoCanal.canal) return;
    const regra = regraAnexo(infoCanal.canal, arquivo.type, arquivo.size);
    if (!regra.ok) { alert(regra.erro); return; }
    despachar([{
      corpo: { tipo: "anexo", message: "" },
      texto: rotuloDoAnexo("audio", ""),
      tipo: "audio",
      url: URL.createObjectURL(arquivo),
      arquivo,
    }]);
  };

  const enviar = async () => {
    const texto = input.trim();
    if (!texto) return;
    if (modoNota) { await salvarNota(texto); return; }
    if (sending || !selectedLead) return;
    const citada = respondendo;
    setInput("");
    setRespondendo(null);
    gravarRascunho(selectedLead.id, "msg", "");
    const corpo = {
      tipo: "texto",
      message: texto,
      ...(citada ? { responde_a: { canal_msg_id: citada.id, trecho: citada.trecho } } : {}),
    };
    const foi = await despachar([{ corpo, texto }]);
    if (!foi) {
      setInput(texto);
      setRespondendo(citada);
      gravarRascunho(selectedLead.id, "msg", texto);
    }
  };

  const escolherArquivo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    e.target.value = "";
    if (arquivo) setAnexo(await prepararArquivo(arquivo));
  };

  useEffect(() => {
    if (pendentesDaConversa.length) messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [pendentesDaConversa.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      // Com a lista de "/" aberta, Enter escolhe a primeira resposta — nunca envia o "/".
      if (buscaRR !== null) {
        const primeira = respostaRRDeBusca(buscaRR);
        if (primeira) mudarTexto(preencherVariaveis(primeira.texto, selectedLead?.nome ?? null, nomeLoja));
        return;
      }
      enviar();
    }
  };

  // Filtragem + ordenação por atividade mais recente
  const leadsFiltrados = leads
    .filter((l) => {
      if (filtro === "PESSOAIS" ? l.ia_liberada !== false : l.ia_liberada === false) return false;
      const matchFiltro = filtro === "Todos" || filtro === "SEM_ATENDIMENTO" || filtro === "PESSOAIS"
        // A conversa aberta fica na lista mesmo depois de marcada como lida.
        || (filtro === "NAO_LIDAS" && (naoLidas.has(l.id) || selectedLead?.id === l.id))
        || (filtro === "AGUARDANDO_IA" ? l.ia_liberada === null
          : filtro === "HUMANO" ? l.em_atendimento_humano === true
          : l.status === filtro);
      const termo = busca.toLowerCase();
      const matchBusca = !termo
        || (l.nome ?? "").toLowerCase().includes(termo)
        || l.wa_id.includes(termo);
      return matchFiltro && matchBusca;
    })
    .sort((a, b) => {
      // Em "Não lidas", quem está em atendimento humano vem primeiro.
      if (filtro === "NAO_LIDAS" && a.em_atendimento_humano !== b.em_atendimento_humano) {
        return a.em_atendimento_humano ? -1 : 1;
      }
      const aTime = new Date(a.ultimaMensagem?.created_at ?? a.updated_at).getTime();
      const bTime = new Date(b.ultimaMensagem?.created_at ?? b.updated_at).getTime();
      return bTime - aTime;
    });

  const statusCfg = selectedLead?.status
    ? (STATUS_CONFIG[selectedLead.status] ?? STATUS_CONFIG.FRIO)
    : null;
  const origemInfo = selectedLead ? origemCfg(selectedLead.origem) : null;

  const modoHumano = selectedLead?.em_atendimento_humano ?? false;
  const rotuloCanal = canalConversa === "instagram"
    ? (selectedLead?.ig_username ? `Respondendo pelo Instagram (@${selectedLead.ig_username})` : "Respondendo pelo Instagram")
    : canalConversa === "facebook" ? "Respondendo pelo Messenger" : "Respondendo pelo WhatsApp";
  // Até 24h (Instagram/Messenger): quanto falta para o prazo normal acabar.
  const restanteH = prazo?.faixa === "ok" ? 24 - prazo.horas : null;
  const textoRestante = restanteH === null ? null
    : restanteH >= 1 ? `${Math.floor(restanteH)}h para responder`
    : `${Math.max(1, Math.floor(restanteH * 60))} min para responder`;

  return (
    <div className="flex h-[calc(100vh-48px)] md:h-screen overflow-hidden bg-[#f4f4f2]">

      {/* ── SIDEBAR ── */}
      <div className={`${showChat ? "hidden md:flex" : "flex"} w-full md:w-96 flex-shrink-0 bg-white border-r border-gray-100 flex-col`}>

        {/* Cabeçalho sidebar */}
        <div className="px-4 py-3 border-b border-gray-100 flex-shrink-0 space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-black uppercase italic tracking-tighter text-gray-900 mr-auto">Chat</h2>
            {temNaoLidas && (
              <>
                <button
                  onClick={alternarSom}
                  className="p-1.5 rounded-lg bg-gray-50 border border-gray-100 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
                  title={mudo ? "Som desligado — tocar para ligar" : "Som de mensagem nova ligado — tocar para silenciar"}
                  aria-label={mudo ? "Ligar som" : "Silenciar"}
                  aria-pressed={mudo}
                >
                  {mudo ? <VolumeX size={13} /> : <Volume2 size={13} />}
                </button>
                <button
                  onClick={alternarAvisos}
                  className={`flex items-center gap-1 p-1.5 rounded-lg border transition-colors ${
                    avisos === "ligados"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                      : "bg-gray-50 border-gray-100 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                  }`}
                  title={avisos === "ligados" ? "Avisos neste aparelho ligados — tocar para desligar"
                    : avisos === "bloqueados" ? "Avisos bloqueados no navegador"
                    : "Receber avisos de mensagem nova neste aparelho"}
                  aria-label="Avisos neste aparelho"
                  aria-pressed={avisos === "ligados"}
                >
                  {avisos === "ligados" ? <Bell size={13} /> : <BellOff size={13} />}
                  {avisos === "desligados" && <span className="text-[9px] font-black uppercase tracking-widest">Avisar</span>}
                </button>
              </>
            )}
            <Link
              href="/funil"
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-gray-50 border border-gray-100 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
              title="Abrir Kanban"
            >
              <Kanban size={12} />
              <span className="text-[9px] font-black uppercase tracking-widest">Kanban</span>
            </Link>
            <span className="text-[9px] font-black uppercase tracking-widest text-gray-400 bg-gray-50 border border-gray-100 px-2 py-1.5 rounded-lg whitespace-nowrap">
              {leadsFiltrados.length} {leadsFiltrados.length === 1 ? "contato" : "contatos"}
            </span>
          </div>

          {/* Busca */}
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-300" />
            <input
              type="text"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por nome ou telefone..."
              className="w-full pl-8 pr-3 py-2 bg-gray-50 border border-gray-100 rounded-xl text-[11px] font-medium text-gray-700 placeholder:text-gray-300 outline-none focus:border-gray-300 transition-colors"
            />
          </div>

          {/* Filtros */}
          <div className="flex gap-1 overflow-x-auto pb-0.5 scrollbar-none">
            {FILTROS.filter((f) => (f !== "AGUARDANDO_IA" || leadOnly) && (f !== "NAO_LIDAS" || temNaoLidas)).map((f) => {
              const colors = FILTRO_COLORS[f];
              return (
                <button
                  key={f}
                  onClick={() => { setFiltro(f); setPaginaLeads(0); }}
                  className={`flex-shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all ${
                    filtro === f ? colors.active : colors.inactive
                  }`}
                >
                  {FILTRO_LABELS[f]}
                  {f === "NAO_LIDAS" && naoLidas.size > 0 && ` (${naoLidas.size})`}
                </button>
              );
            })}
          </div>

          {/* Filtro por canal */}
          <div className="flex gap-1 overflow-x-auto pb-0.5 scrollbar-none">
            {(["Todos", "whatsapp", "instagram", "facebook"] as const).map((c) => {
              const ativo = canalFiltro === c;
              const label = c === "Todos" ? "Todos os canais" : CANAL_NOME[c];
              return (
                <button
                  key={c}
                  onClick={() => { setCanalFiltro(c); setPaginaLeads(0); }}
                  className={`flex-shrink-0 px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all ${
                    ativo ? "bg-gray-900 text-white" : "bg-gray-50 text-gray-400 hover:bg-gray-100 border border-gray-100"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Lista de leads */}
        <div className="flex-1 overflow-y-auto">
          {leadsFiltrados.length === 0 ? (
            <div className="p-10 text-center">
              <MessageSquare size={28} className="mx-auto text-gray-200 mb-3" />
              <p className="text-[10px] font-black uppercase text-gray-300 tracking-widest">
                {busca || filtro !== "Todos" || canalFiltro !== "Todos" ? "Nenhum resultado" : "Sem conversas ainda"}
              </p>
            </div>
          ) : leadsFiltrados.map((lead) => {
            const cfg = STATUS_CONFIG[lead.status ?? "FRIO"] ?? STATUS_CONFIG.FRIO;
            const isSelected = selectedLead?.id === lead.id;
            const humano = lead.em_atendimento_humano;
            const origem = origemCfg(lead.origem);
            const pendentes = naoLidas.get(lead.id)?.qtd ?? 0;

            return (
              <button
                key={lead.id}
                onClick={() => { setSelectedLead(lead); setShowChat(true); }}
                className={`w-full text-left p-4 border-b border-gray-50 transition-all ${
                  lead.status === "PROBLEMA"
                    ? "bg-red-50 hover:bg-red-100 border-l-4 border-l-red-600"
                    : isSelected
                    ? "bg-gray-50 border-l-2 border-l-red-600"
                    : "border-l-2 border-l-transparent hover:bg-gray-50"
                }`}
              >
                <div className="flex items-center gap-3">
                  {/* Avatar */}
                  <div className="relative flex-shrink-0">
                    <div className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black text-sm ${
                      lead.status === "PROBLEMA" ? "bg-red-600" : "bg-slate-900"
                    }`}>
                      {(lead.nome || contatoDoLead(lead)).substring(0, 2).toUpperCase()}
                    </div>
                    {/* Dot status */}
                    <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${cfg.dot}`} />
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-start gap-1">
                      <p className="flex items-center gap-1.5 min-w-0 text-[11px] font-black uppercase tracking-tight text-gray-900">
                        <span className="truncate">{lead.nome || contatoDoLead(lead)}</span>
                        <SeloCanal canal={canalDoLead(lead)} />
                      </p>
                      <span className={`text-[8px] font-bold flex-shrink-0 mt-0.5 ${pendentes && humano ? "text-emerald-600" : "text-gray-400"}`}>
                        {lead.ultimaMensagem?.created_at
                          ? formatTime(lead.ultimaMensagem.created_at)
                          : lead.updated_at ? formatTime(lead.updated_at) : ""}
                      </span>
                    </div>

                    {/* Última mensagem + não lidas (forte em humano, discreto com a IA) */}
                    <div className="flex items-center gap-2 mt-0.5">
                      <p className={`flex-1 min-w-0 text-[9px] truncate leading-tight ${pendentes && humano ? "text-gray-900 font-black" : "text-gray-400 font-medium"}`}>
                        {previewMensagem(lead.ultimaMensagem)}
                      </p>
                      {pendentes > 0 && (
                        <span
                          aria-label={`${pendentes} não lidas`}
                          className={`flex-shrink-0 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-black leading-none ${
                            humano ? "bg-emerald-600 text-white" : "bg-gray-200 text-gray-500"
                          }`}
                        >
                          {pendentes > 99 ? "99+" : pendentes}
                        </span>
                      )}
                    </div>

                    {/* Badges inferiores */}
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      {/* Badge IA / Humano */}
                      <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[8px] font-black uppercase tracking-wider ${
                        humano
                          ? "bg-orange-100 text-orange-600 border border-orange-200"
                          : "bg-green-50 text-green-600 border border-green-200"
                      }`}>
                        {humano ? <User size={8} /> : <Bot size={8} />}
                        {humano ? "Humano" : "IA"}
                      </span>

                      {/* Origem do lead */}
                      <span
                        title={lead.origem_mensagem || `Origem: ${origem.label}`}
                        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[8px] font-black uppercase tracking-wider border ${origem.badge}`}
                      >
                        <span className="not-italic">{origem.emoji}</span>
                        {origem.label}
                      </span>

                      {lead.veiculos && (
                        <span className="text-[8px] text-red-600 font-black uppercase truncate">
                          {lead.veiculos.marca} {lead.veiculos.modelo}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </button>
            );
          })}

          {/* Carregar mais leads */}
          {leads.length < totalLeads && (
            <button
              onClick={carregarMais}
              disabled={carregandoMais}
              className="w-full py-3 text-[10px] font-black uppercase tracking-widest text-gray-400 hover:text-gray-600 hover:bg-gray-50 transition-all disabled:opacity-50"
            >
              {carregandoMais ? "Carregando..." : `Ver mais (${totalLeads - leads.length} restantes)`}
            </button>
          )}

          {ocultaAte && filtro !== "PESSOAIS" && (
            <button
              onClick={() => { setMostrarAntigos((v) => !v); setPaginaLeads(0); }}
              className="w-full py-3 text-[9px] font-black uppercase tracking-widest text-gray-300 hover:text-gray-500 transition-all"
            >
              {mostrarAntigos
                ? "Esconder conversas antigas"
                : `Conversas paradas até ${new Date(new Date(ocultaAte).getTime() - 1).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} escondidas · mostrar`}
            </button>
          )}
        </div>
      </div>

      {/* ── ÁREA PRINCIPAL ── */}
      {selectedLead ? (
        <div className={`${showChat ? "flex" : "hidden md:flex"} flex-1 min-w-0 overflow-hidden`}>
        <div className="flex flex-1 flex-col min-w-0 overflow-hidden">

          {/* Header */}
          <div className="bg-white border-b border-gray-100 px-4 md:px-6 py-4 flex items-center justify-between flex-shrink-0 gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {/* Botão voltar mobile */}
              <button
                onClick={() => setShowChat(false)}
                className="md:hidden p-2 rounded-lg hover:bg-gray-100 transition-colors text-gray-500 flex-shrink-0"
                aria-label="Voltar"
              >
                <ArrowLeft size={18} />
              </button>

              {/* Avatar */}
              <div className="w-11 h-11 rounded-2xl bg-slate-900 flex items-center justify-center text-white font-black text-sm flex-shrink-0">
                {(selectedLead.nome || contatoDoLead(selectedLead)).substring(0, 2).toUpperCase()}
              </div>

              {/* Info */}
              <div className="min-w-0">
                <h3 className="font-black uppercase italic tracking-tight text-gray-900 truncate">
                  {selectedLead.nome || "Cliente Interessado"}
                </h3>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  <SeloCanal canal={canalDoLead(selectedLead)} />
                  <p className={`text-[9px] font-bold text-gray-400 tracking-widest ${selectedLead.canal === "instagram" || selectedLead.canal === "facebook" ? "" : "uppercase"}`}>
                    {contatoDoLead(selectedLead)}
                  </p>
                  {statusCfg && (
                    <span className={`text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border ${statusCfg.color}`}>
                      {statusCfg.label}
                    </span>
                  )}
                  <SeletorEtapa etapa={etapaLead} />
                  {origemInfo && (
                    <span
                      title={selectedLead.origem_mensagem || `Origem: ${origemInfo.label}`}
                      className={`inline-flex items-center gap-1 text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border ${origemInfo.badge}`}
                    >
                      <span className="not-italic">{origemInfo.emoji}</span>
                      {origemInfo.label}
                    </span>
                  )}
                  {selectedLead.veiculos && (
                    <span className="text-[8px] font-black uppercase text-red-600 tracking-widest truncate">
                      {selectedLead.veiculos.marca} {selectedLead.veiculos.modelo}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Controles direita */}
            <div className="flex items-center gap-2 flex-shrink-0">
              {/* Busca na conversa */}
              <button
                onClick={() => { setBuscaAberta((v) => !v); setBuscaTexto(""); setBuscaOffset(0); }}
                className={`p-2 rounded-xl transition-all ${buscaAberta ? "bg-gray-900 text-white" : "bg-gray-100 hover:bg-gray-900 hover:text-white text-gray-400"}`}
                title="Buscar na conversa"
                aria-label="Buscar na conversa"
              >
                <Search size={13} />
              </button>
              {/* Painel do lead */}
              <button
                onClick={() => setPainelAberto((v) => !v)}
                className={`p-2 rounded-xl transition-all ${painelAberto ? "bg-gray-900 text-white" : "bg-gray-100 hover:bg-gray-900 hover:text-white text-gray-400"}`}
                title="Dados do lead"
                aria-label="Dados do lead"
              >
                <Info size={13} />
              </button>

              {/* Botão Topo Kanban */}
              <button
                onClick={moverParaTopoKanban}
                className={`flex items-center gap-1.5 px-3 py-2 text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap ${
                  topoFeedback
                    ? "bg-indigo-600 text-white"
                    : "bg-gray-100 hover:bg-indigo-600 hover:text-white text-gray-400"
                }`}
                title="Mover para o topo do Kanban"
              >
                <Kanban size={13} />
                <span className="hidden sm:inline">
                  {topoFeedback ? "Adicionado ao topo!" : "Topo"}
                </span>
              </button>

              {/* Modo lead-only: contato ainda não classificado — a IA está muda
                  esperando o dono dizer se é lead ou conversa pessoal. */}
              {leadOnly && selectedLead && selectedLead.ia_liberada !== true && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => decidirLead(true)}
                    className="flex items-center gap-1.5 px-3 py-2 bg-violet-600 hover:bg-violet-700 text-white text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap shadow-lg shadow-violet-500/20"
                    title="É um lead — o agente assume e responde a mensagem parada"
                  >
                    <Bot size={12} />
                    <span className="hidden sm:inline">Liberar IA</span>
                    <span className="sm:hidden">Liberar</span>
                  </button>
                  {selectedLead.ia_liberada === null && (
                    <button
                      onClick={() => decidirLead(false)}
                      className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-900 hover:text-white text-gray-500 text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap"
                      title="Contato pessoal — o agente nunca responde aqui"
                    >
                      <span className="hidden sm:inline">É pessoal</span>
                      <span className="sm:hidden">Pessoal</span>
                    </button>
                  )}
                </div>
              )}

              {/* Contato pessoal: qualquer tenant (no lead-only já existe o "É pessoal" acima) */}
              {!leadOnly && selectedLead && (
                selectedLead.ia_liberada === false ? (
                  <button
                    onClick={() => marcarPessoal(false)}
                    className="flex items-center gap-1.5 px-3 py-2 bg-gray-700 hover:bg-gray-900 text-white text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap"
                    title="Volta pra lista de leads (continua em atendimento humano)"
                  >
                    <span className="hidden sm:inline">Não é pessoal</span>
                    <span className="sm:hidden">Lead</span>
                  </button>
                ) : (
                  <button
                    onClick={() => marcarPessoal(true)}
                    className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-900 hover:text-white text-gray-500 text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap"
                    title="Contato pessoal: some da lista e a IA nunca responde"
                  >
                    <span className="hidden sm:inline">Pessoal</span>
                    <span className="sm:hidden">Pess.</span>
                  </button>
                )
              )}

              {/* Indicador + botão de modo */}
              {modoHumano ? (
                <div className="flex items-center gap-2">
                  <div className="hidden sm:flex items-center gap-1.5 px-3 py-2 bg-orange-50 border border-orange-200 rounded-xl">
                    <User size={13} className="text-orange-500" />
                    <span className="text-[9px] font-black uppercase tracking-widest text-orange-600">
                      Você está atendendo
                    </span>
                  </div>
                  <button
                    onClick={devolverParaIA}
                    className="flex items-center gap-1.5 px-3 py-2 bg-gray-900 hover:bg-green-600 text-white text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap"
                  >
                    <Bot size={12} />
                    <span className="hidden sm:inline">Devolver à IA</span>
                    <span className="sm:hidden">IA</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {leadOnly && selectedLead?.ia_liberada !== true ? (
                    <div className="hidden sm:flex items-center gap-1.5 px-3 py-2 bg-violet-50 border border-violet-200 rounded-xl">
                      <span className="w-1.5 h-1.5 bg-violet-500 rounded-full" />
                      <span className="text-[9px] font-black uppercase tracking-widest text-violet-600">
                        {selectedLead?.ia_liberada === false ? "Contato pessoal" : "IA aguardando"}
                      </span>
                    </div>
                  ) : (
                    <div className="hidden sm:flex items-center gap-1.5 px-3 py-2 bg-green-50 border border-green-200 rounded-xl">
                      <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse" />
                      <span className="text-[9px] font-black uppercase tracking-widest text-green-600">
                        IA ativa
                      </span>
                    </div>
                  )}
                  <button
                    onClick={assumirConversa}
                    className="flex items-center gap-1.5 px-3 py-2 bg-orange-500 hover:bg-orange-600 text-white text-[9px] font-black uppercase tracking-widest rounded-xl transition-all whitespace-nowrap shadow-lg shadow-orange-500/20"
                  >
                    <User size={12} />
                    <span className="hidden sm:inline">Assumir conversa</span>
                    <span className="sm:hidden">Assumir</span>
                  </button>
                </div>
              )}

              <button
                onClick={excluirConversa}
                className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-red-600 hover:text-white text-gray-400 text-[9px] font-black uppercase rounded-xl transition-all whitespace-nowrap"
                title="Excluir conversa"
              >
                <Trash2 size={13} />
              </button>

              {selectedLead.canal === "instagram" ? (
                <a
                  href={selectedLead.ig_username ? `https://www.instagram.com/${selectedLead.ig_username}/` : "https://www.instagram.com/direct/inbox/"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-2 bg-pink-500 text-white text-[9px] font-black uppercase rounded-xl hover:bg-pink-600 transition-all shadow-lg shadow-pink-500/20 whitespace-nowrap"
                >
                  <span className="hidden lg:inline">Instagram</span>
                  <span className="lg:hidden">IG</span>
                </a>
              ) : selectedLead.canal === "facebook" ? (
                <a
                  href="https://business.facebook.com/latest/inbox/messenger"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-2 bg-blue-600 text-white text-[9px] font-black uppercase rounded-xl hover:bg-blue-700 transition-all shadow-lg shadow-blue-600/20 whitespace-nowrap"
                >
                  <span className="hidden lg:inline">Messenger</span>
                  <span className="lg:hidden">FB</span>
                </a>
              ) : (
                <a
                  href={`https://wa.me/${selectedLead.wa_id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-2 bg-green-500 text-white text-[9px] font-black uppercase rounded-xl hover:bg-green-600 transition-all shadow-lg shadow-green-500/20 whitespace-nowrap"
                >
                  <Phone size={13} />
                  <span className="hidden lg:inline">WhatsApp</span>
                </a>
              )}
            </div>
          </div>

          {/* Banner de modo (mobile) */}
          <div className={`sm:hidden px-4 py-2 text-center text-[9px] font-black uppercase tracking-widest ${
            modoHumano
              ? "bg-orange-50 text-orange-600 border-b border-orange-100"
              : "bg-green-50 text-green-600 border-b border-green-100"
          }`}>
            {modoHumano ? "👤 Você está atendendo" : "🤖 IA ativa — toque em Assumir para entrar na conversa"}
          </div>

          {/* Barra de busca na conversa */}
          {buscaAberta && (
            <div className="flex flex-col gap-1 px-4 md:px-8 py-2 bg-white border-b border-gray-100 flex-shrink-0">
              <div className="flex items-center gap-2">
                <Search size={14} className="text-gray-400 flex-shrink-0" />
                <input
                  autoFocus
                  value={buscaTexto}
                  onChange={(e) => { setBuscaTexto(e.target.value); setBuscaOffset(0); }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { setBuscaAberta(false); setBuscaTexto(""); setBuscaOffset(0); }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setBuscaOffset((o) => e.shiftKey
                        ? Math.min(acertosBusca.length - 1, o + 1)
                        : Math.max(0, o - 1));
                    }
                  }}
                  placeholder="Buscar nas mensagens do cliente"
                  className="flex-1 min-w-0 text-sm bg-transparent outline-none"
                />
                <span className="text-[10px] font-bold text-gray-400 whitespace-nowrap">
                  {buscaTexto.trim() ? (acertosBusca.length ? `${acertosBusca.length - Math.min(buscaOffset, acertosBusca.length - 1)} de ${acertosBusca.length}` : "0") : ""}
                </span>
                <button
                  onClick={() => setBuscaOffset((o) => Math.min(acertosBusca.length - 1, o + 1))}
                  disabled={buscaOffset >= acertosBusca.length - 1}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 disabled:opacity-30"
                  aria-label="Resultado anterior"
                  title="Anterior (mais antiga)"
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  onClick={() => setBuscaOffset((o) => Math.max(0, o - 1))}
                  disabled={buscaOffset <= 0}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 disabled:opacity-30"
                  aria-label="Próximo resultado"
                  title="Próximo (mais recente)"
                >
                  <ChevronDown size={14} />
                </button>
                <button
                  onClick={() => { setBuscaAberta(false); setBuscaTexto(""); setBuscaOffset(0); }}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500"
                  aria-label="Fechar busca"
                >
                  <X size={14} />
                </button>
              </div>
              {mensagens.length >= LIMITE_BUSCA && (
                <p className="text-[10px] text-amber-600">Busca nas últimas {mensagens.length} mensagens.</p>
              )}
            </div>
          )}

          {/* Mensagens */}
          <div className="flex-1 overflow-y-auto px-4 md:px-8 py-4 md:py-6 space-y-3">
            {loadingMsgs ? (
              <div className="flex items-center justify-center h-full">
                <div className="w-8 h-8 border-4 border-gray-100 border-t-red-600 rounded-full animate-spin" />
              </div>
            ) : mensagens.length === 0 && !pendentesDaConversa.length ? (
              <div className="flex flex-col items-center justify-center h-full text-center">
                <MessageSquare size={40} className="text-gray-200 mb-4" />
                <p className="text-[10px] font-black uppercase text-gray-300 tracking-widest">Sem mensagens ainda.</p>
              </div>
            ) : linhas.map((msg) => {
              if (!("remetente" in msg)) return <NotaBolha key={`nota-${msg.id}`} nota={msg} />;
              const isAgente = msg.remetente === "agente";
              const fotosDirect = fotosDoDireto(msg);
              const texto = fotosDirect.length ? textoSemAvisoDeFoto(msg.content) : msg.content;
              return (
                <div key={msg.id} id={`msg-${msg.id}`} className={`flex ${isAgente ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] sm:max-w-[70%] flex flex-col gap-1 ${isAgente ? "items-end" : "items-start"} ${destaqueBusca(msg.id)}`}>
                    {msg.citado_texto && (
                      <div className="max-w-[260px] px-3 py-1.5 rounded-xl border-l-4 border-gray-300 bg-gray-100 text-[11px] text-gray-600 truncate">
                        ↩ {msg.citado_texto}
                      </div>
                    )}
                    {!fotosDirect.length && msg.media_url && msg.media_tipo === "foto" ? (
                      <div className="flex flex-col gap-1">
                        <img
                          src={msg.media_url}
                          alt={isAgente ? (msg.content || "Foto do veículo") : "Foto enviada pelo cliente"}
                          className="max-w-[260px] max-h-[300px] object-cover rounded-2xl shadow-md cursor-zoom-in hover:opacity-95 transition-opacity"
                          loading="lazy"
                          onClick={() => setImagemAmpliada(msg.media_url!)}
                        />
                        {!isAgente && (
                          <span className="text-[10px] text-gray-400 px-1">📷 Foto do cliente</span>
                        )}
                      </div>
                    ) : !fotosDirect.length && msg.media_url && msg.media_tipo === "video" ? (
                      <video
                        src={msg.media_url}
                        controls
                        className="max-w-[260px] rounded-2xl shadow-md"
                        preload="metadata"
                      />
                    ) : !fotosDirect.length && msg.media_url && msg.media_tipo === "audio" ? (
                      <audio src={msg.media_url} controls preload="metadata" className="max-w-[260px]" />
                    ) : !fotosDirect.length && msg.media_url && msg.media_tipo === "documento" ? (
                      <a href={msg.media_url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 px-4 py-3 rounded-2xl bg-slate-900 text-white text-sm underline">
                        <FileText size={18} /> Abrir PDF
                      </a>
                    ) : (
                      <>
                      {fotosDirect.map((url) => (
                        <img
                          key={url}
                          src={url}
                          alt={isAgente ? "Foto enviada pela loja" : "Foto enviada pelo cliente"}
                          className="max-w-[260px] max-h-[300px] object-cover rounded-2xl shadow-md cursor-zoom-in hover:opacity-95 transition-opacity"
                          loading="lazy"
                          onClick={() => setImagemAmpliada(url)}
                        />
                      ))}
                      {(texto || !fotosDirect.length) && (
                      <div className={`px-4 py-3 rounded-2xl text-sm leading-relaxed whitespace-pre-wrap ${
                        isAgente
                          ? "bg-slate-900 text-white rounded-br-sm"
                          : "bg-white text-gray-900 border border-gray-100 rounded-bl-sm shadow-sm"
                      }`}>
                        {/* Áudio não guarda arquivo: o content É a transcrição do que
                            foi falado (o histórico é a memória do agente). O selo só
                            diz ao gerente que o cliente ouviu isso, não leu. */}
                        {msg.media_tipo === "audio" && (
                          <span className="flex items-center gap-1 text-[10px] opacity-60 mb-1">
                            <Mic size={10} /> enviado como áudio
                          </span>
                        )}
                        {partesDoTexto(texto, carros).map((parte, i) => parte.tipo === "carro" ? (
                          <div key={i} className="flex items-center gap-2 my-1 px-3 py-2 rounded-xl bg-gray-100 text-gray-900 border border-gray-200 whitespace-normal">
                            <Car size={16} className="flex-shrink-0 text-red-600" />
                            <span className="flex flex-col">
                              <span className="text-[10px] text-gray-500">Veículo do link</span>
                              <span className="font-bold">{parte.nome}</span>
                            </span>
                          </div>
                        ) : (
                          <span key={i} className="block">{parte.texto}</span>
                        ))}
                      </div>
                      )}
                      </>
                    )}
                    {/* caption da foto (se houver) */}
                    {!fotosDirect.length && msg.media_url && msg.media_tipo && msg.content && (
                      <div className="text-[11px] text-gray-500 px-1 max-w-[260px] truncate">{msg.content}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 px-1">
                      {isAgente && (
                        <span className={`text-[13px] font-bold uppercase tracking-wider ${msg.enviado_por_humano ? "text-orange-500" : "text-gray-500"}`}>
                          {msg.enviado_por_humano ? "Humano" : "IA"}
                        </span>
                      )}
                      <span className="text-[13px] text-gray-500">
                        {new Date(msg.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "")}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setModoNota(false);
                          setRespondendo({
                            id: msg.canal_msg_id ?? null,
                            trecho: (msg.content || "Mídia").slice(0, 200),
                            autor: isAgente ? (msg.enviado_por_humano ? "você" : "IA") : (selectedLead?.nome?.split(" ")[0] || "cliente"),
                          });
                          inputRef.current?.focus();
                        }}
                        className="flex items-center gap-0.5 text-[10px] font-black uppercase tracking-wider text-gray-400 hover:text-red-600"
                      >
                        <Reply size={11} /> Responder
                      </button>
                      <StatusMensagem
                        status={msg.status_envio}
                        erro={msg.erro_envio}
                        // Já reenviada com sucesso: some o botão, pra não duplicar.
                        aoReenviar={itemDeReenvio(msg) && !mensagens.some((m) => m.created_at > msg.created_at && m.content === msg.content && m.status_envio !== "falhou")
                          ? () => despachar([itemDeReenvio(msg)!]) : undefined}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
            {!loadingMsgs && pendentesDaConversa.map((p) => (
              <BolhaPendente key={p.localId} p={p} aoReenviar={() => tentarDeNovo(p.localId)} aoDescartar={() => descartar(p.localId)} />
            ))}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <div className="bg-white border-t border-gray-100 px-4 md:px-6 py-4 flex-shrink-0">
            {!modoHumano && !modoNota && (
              <div className="mb-3 flex items-center justify-between px-1">
                <p className="text-[9px] text-gray-400 font-bold uppercase tracking-widest">
                  A IA está respondendo. Assuma a conversa para enviar uma mensagem.
                </p>
                <button
                  onClick={assumirConversa}
                  className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-orange-500 hover:text-orange-600 transition-colors"
                >
                  <User size={10} /> Assumir
                </button>
              </div>
            )}
            {prazo && prazo.faixa !== "ok" && (
              <div className={`mb-3 px-3 py-2 rounded-xl border text-[10px] font-bold ${
                prazo.faixa === "bloqueado"
                  ? "bg-red-50 border-red-200 text-red-700"
                  : "bg-amber-50 border-amber-200 text-amber-700"
              }`}>
                {prazo.faixa === "bloqueado"
                  ? `Passaram ${Math.floor(prazo.horas / 24)} dias desde a última mensagem do cliente. A Meta não permite responder depois de 7 dias, então o envio está bloqueado.`
                  : `Passaram ${Math.floor(prazo.horas)}h desde a última mensagem do cliente. A Meta pode recusar a resposta (o prazo normal é de 24h).`}
              </div>
            )}
            {fora24h && (
              <AvisoJanela
                info={infoCanal}
                ocupado={sending}
                aoEnviarModelo={(m) => despachar([{ corpo: { tipo: "modelo", modelo: m.nome }, texto: m.texto }], { modelo: true })}
              />
            )}
            {gravando && podeGravar && (
              <GravadorAudio
                key={selectedLead?.id}
                aoCancelar={() => setGravando(false)}
                aoTerminar={enviarGravacao}
              />
            )}
            {respondendo && (
              <div className="mb-2 flex items-start gap-2 px-3 py-2 rounded-2xl bg-gray-50 border-l-4 border-red-500">
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-black text-red-600">Respondendo a {respondendo.autor}</p>
                  <p className="text-[11px] text-gray-600 truncate">{respondendo.trecho}</p>
                </div>
                <button type="button" onClick={() => setRespondendo(null)} className="p-1 rounded-lg text-gray-400 hover:bg-white" aria-label="Cancelar resposta"><X size={14} /></button>
              </div>
            )}
            {buscaRR !== null && (
              <ListaRespostas
                busca={buscaRR}
                lista={rr.lista}
                nomeCliente={selectedLead?.nome ?? null}
                nomeLoja={nomeLoja}
                isDono={!isVendedor}
                aoEscolher={(t) => mudarTexto(t)}
                aoGerenciar={() => setGerenciandoRR(true)}
              />
            )}
            <div className="mb-2 flex items-center gap-1 flex-wrap">
              {notasInt.disponivel !== false && (
                <button
                  type="button"
                  onClick={() => alternarModo(!modoNota)}
                  disabled={!selectedLead}
                  className={`h-8 px-2.5 rounded-xl flex items-center gap-1 text-[10px] font-black uppercase tracking-wider ${modoNota ? "bg-amber-400 text-amber-950" : "text-gray-500 hover:bg-gray-100"}`}
                  title="Nota interna: só a equipe vê"
                >
                  <Lock size={12} /> Nota
                </button>
              )}
              {!modoNota && <SeletorEmoji aoEscolher={inserirNoCampo} />}
              {!modoNota && podeGravar && (
                <button
                  type="button"
                  onClick={() => setGravando(true)}
                  disabled={!infoCanal.canal || prazoBloqueado || gravando || !!anexo}
                  className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-40"
                  title="Gravar áudio"
                  aria-label="Gravar áudio"
                >
                  <Mic size={16} />
                </button>
              )}
              {!modoNota && !isVendedor && selectedLead && (
                <button
                  type="button"
                  onClick={() => setTransferindo(true)}
                  className="h-8 px-2.5 rounded-xl flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-gray-500 hover:bg-gray-100"
                  title="Transferir para um vendedor da loja"
                >
                  <ArrowRightLeft size={12} /> Transferir
                </button>
              )}
              {modoNota && <span className="text-[10px] font-bold text-amber-700">Nota interna: só a equipe vê. Enter salva.</span>}
            </div>
            <div className="flex items-end gap-2 md:gap-3">
              <input
                ref={arquivoRef}
                type="file"
                accept="image/*,video/mp4,audio/*,application/pdf"
                className="hidden"
                onChange={escolherArquivo}
              />
              <div className="flex gap-1">
                <button
                  onClick={() => arquivoRef.current?.click()}
                  disabled={!infoCanal.canal || prazoBloqueado || modoNota}
                  className="w-10 h-12 rounded-2xl flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-40"
                  title="Anexar foto, vídeo, áudio ou PDF"
                  aria-label="Anexar arquivo"
                >
                  <Paperclip size={18} />
                </button>
                <button
                  onClick={() => setEscolhendoCarro(true)}
                  disabled={!infoCanal.canal || prazoBloqueado || modoNota}
                  className="w-10 h-12 rounded-2xl flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-40"
                  title="Enviar carro do estoque"
                  aria-label="Enviar carro do estoque"
                >
                  <Car size={18} />
                </button>
              </div>
              <div className={`flex-1 min-w-0 rounded-2xl border px-4 py-3 transition-colors ${
                modoNota
                  ? "bg-amber-50 border-amber-300"
                  : modoHumano
                  ? "bg-gray-50 border-gray-100"
                  : "bg-gray-50/50 border-gray-100 opacity-60"
              }`}>
                {canalConversa && (
                  <p className="text-[10px] font-bold text-gray-400 mb-1">
                    {rotuloCanal}
                    {textoRestante && <span className="font-medium text-gray-300"> · {textoRestante}</span>}
                  </p>
                )}
                <textarea
                  value={input}
                  ref={inputRef}
                  onChange={(e) => mudarTexto(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onFocus={() => { if (!modoHumano && !modoNota) assumirConversa(); }}
                  disabled={prazoBloqueado && !modoNota}
                  placeholder={modoNota ? "Nota para a equipe (não vai ao cliente)..." : prazoBloqueado ? "Prazo de 7 dias encerrado" : modoHumano ? "Digite sua mensagem...  (Enter para enviar, / para respostas rápidas)" : "Clique para assumir e digitar..."}
                  rows={1}
                  className="w-full bg-transparent outline-none resize-none text-sm text-gray-900 placeholder:text-gray-300 font-medium max-h-32"
                />
              </div>
              <button
                onClick={enviar}
                disabled={!input.trim() || (!modoNota && (sending || prazoBloqueado))}
                className="w-12 h-12 bg-red-600 hover:bg-red-700 text-white rounded-2xl flex items-center justify-center transition-all shadow-lg shadow-red-600/20 disabled:opacity-40 disabled:cursor-not-allowed hover:scale-105 active:scale-95"
              >
                {sending
                  ? <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  : <Send size={18} />
                }
              </button>
            </div>
          </div>
        </div>
        {painelAberto && (
          <PainelLead
            lead={selectedLead}
            contato={contatoDoLead(selectedLead)}
            selo={<SeloCanal canal={canalDoLead(selectedLead)} />}
            statusCfg={statusCfg ?? null}
            notas={notasInt.notas}
            etapaNome={etapaLead.nome}
            aoFechar={() => setPainelAberto(false)}
          />
        )}
        </div>

      ) : (
        <div className="flex-1 flex-col items-center justify-center text-center p-20 hidden md:flex">
          <div className="w-20 h-20 bg-white rounded-[2rem] flex items-center justify-center mb-6 shadow-sm border border-gray-100">
            <MessageSquare size={36} className="text-gray-200" />
          </div>
          <h3 className="text-2xl font-black uppercase italic tracking-tighter text-gray-300 mb-2">
            Selecione um Lead
          </h3>
          <p className="text-[10px] font-bold uppercase tracking-widest text-gray-300">
            Escolha uma conversa na barra lateral para ver o histórico.
          </p>
        </div>
      )}

      {anexo && selectedLead && infoCanal.canal && (
        <PreviaAnexo arquivo={anexo} canal={infoCanal.canal} aoFechar={() => setAnexo(null)} aoEnviar={(item) => despachar([item])} />
      )}
      {escolhendoCarro && selectedLead && (
        <EnviarCarro leadId={selectedLead.id} aoFechar={() => setEscolhendoCarro(false)} aoEnviar={(itens) => despachar(itens)} />
      )}

      {transferindo && selectedLead && effectiveUserId && (
        <TransferirConversa
          tenantId={effectiveUserId}
          leadId={selectedLead.id}
          vendedorAtualId={selectedLead.vendedor_id ?? null}
          aoFechar={() => setTransferindo(false)}
          aoTransferir={(v, nota) => {
            setTransferindo(false);
            const leadId = selectedLead.id;
            setSelectedLead((prev) => prev ? { ...prev, vendedor_id: v.id } : prev);
            setLeads((prev) => prev.map((l) => l.id === leadId ? { ...l, vendedor_id: v.id } : l));
            if (nota) notasInt.adicionar(nota);
          }}
        />
      )}
      {gerenciandoRR && effectiveUserId && (
        <GerenciarRespostas
          tenantId={effectiveUserId}
          lista={rr.lista}
          recarregar={rr.recarregar}
          aoFechar={() => setGerenciandoRR(false)}
        />
      )}

      {/* Lightbox — foto ampliada (clique fora ou Esc para fechar) */}
      {imagemAmpliada && (
        <div
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setImagemAmpliada(null)}
          role="dialog"
          aria-modal="true"
        >
          <button
            onClick={() => setImagemAmpliada(null)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white grid place-items-center transition-colors"
            aria-label="Fechar"
          >
            <X size={20} />
          </button>
          <img
            src={imagemAmpliada}
            alt="Foto ampliada"
            className="max-w-full max-h-full object-contain rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}

export default function CentralChat() {
  return (
    <Suspense>
      <CentralChatInner />
    </Suspense>
  );
}
