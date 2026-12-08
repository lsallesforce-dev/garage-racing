"use client";

import { useEffect, useState, useCallback } from "react";
import { supabase } from "@/lib/supabase";
import { useUserRole } from "@/components/SidebarWrapper";
import {
  AlertTriangle, GitBranch, MessageCircle, CalendarCheck,
  Flame, Users, Clock, Car, RefreshCw, Zap
} from "lucide-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import AgendaSemana from "@/components/AgendaSemana";
import { origemCfg } from "@/lib/origens";

// ─── Types ────────────────────────────────────────────────────────────────────

type Etapa = "NOVO" | "INTERESSADO" | "AGENDADO" | "VENDIDO" | "PERDIDO";
type PeriodoTop = "dia" | "semana" | "mes" | "6meses";
const PERIODO_TOP_LABEL: Record<PeriodoTop, string> = {
  dia: "Hoje", semana: "Últimos 7 dias", mes: "Este mês", "6meses": "Últimos 6 meses",
};

type EtapaInfo = {
  etapa: Etapa;
  label: string;
  count: number;
  valor: number;
  taxaAvanco: number | null;
};

type LeadItem = {
  id: string;
  nome: string;
  wa_id: string;
  status: string;
  etapa_funil: Etapa;
  resumo_negociacao: string | null;
  updated_at: string;
  em_risco: boolean;
  veiculo: { marca: string; modelo: string; ano: string } | null;
};

type TopVeiculo = {
  marca: string;
  modelo: string;
  ano: string | null;
  count: number;
};

type OrigemItem = {
  key: string;
  label: string;
  count: number;
  quentes: number;
  agendados: number;
  vendas: number;
  valorVendido: number;
  conversao: number;
};

type OrigemResumo = {
  totalLeads: number;
  totalVendas: number;
  totalQuentes: number;
  canais: number;
};

type FunilData = {
  kpis: {
    emRisco: number;
    humanAtivos: number;
    leadsHoje: number;
    leadsOntem: number;
    leadsSemana: number;
    leadsMesCount: number;
    agendamentosHoje: number;
    agendamentosSemana: number;
    agendamentosMes: number;
    msgsIAHoje: number;
    msgsIASemana: number;
    msgsIAMes: number;
    followupsEnviados: number;
    leadsQuente: number;
    leadsSemAtendimento: number;
  };
  etapas: EtapaInfo[];
  leads: LeadItem[];
  topVeiculos: TopVeiculo[];
  origens: OrigemItem[];
  origemResumo: OrigemResumo;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Cron roda 6x/dia: 11,13,15,17,19,21h UTC = 8,10,12,14,16,18h BRT
const CRON_HORAS_BRT = [8, 10, 12, 14, 16, 18];

async function devolverParaIA(): Promise<{ queued: number; duracao_minutos: number }> {
  const res = await fetch("/api/leads/devolver-ia", { method: "POST" });
  if (!res.ok) throw new Error("Erro ao devolver leads");
  return res.json();
}

function proximoReengajamento(): string {
  const agora = new Date();
  const horaBRT = parseInt(
    agora.toLocaleString("pt-BR", { hour: "numeric", hour12: false, timeZone: "America/Sao_Paulo" }),
    10
  );
  const minBRT = agora.getMinutes();

  // Próxima hora do cron ainda por vir hoje
  const proxHoje = CRON_HORAS_BRT.find(h => h > horaBRT || (h === horaBRT && minBRT < 5));

  let diffMin: number;
  let proxHoraLabel: string;

  if (proxHoje !== undefined) {
    diffMin = (proxHoje - horaBRT) * 60 - minBRT;
    proxHoraLabel = `${proxHoje}h`;
  } else {
    // Próxima é amanhã às 8h BRT
    diffMin = (24 - horaBRT + 8) * 60 - minBRT;
    proxHoraLabel = "amanhã às 8h";
  }

  if (diffMin <= 60) return `em ~${diffMin}min (${proxHoraLabel})`;
  const diffH = Math.round(diffMin / 60);
  return `em ~${diffH}h (${proxHoraLabel})`;
}

function formatBRL(v: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    notation: v >= 1_000_000 ? "compact" : "standard",
    maximumFractionDigits: v >= 1_000_000 ? 1 : 0,
  }).format(v);
}

function timeAgo(iso: string) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "agora";
  if (diff < 3600) return `${Math.floor(diff / 60)}m atrás`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h atrás`;
  return `${Math.floor(diff / 86400)}d atrás`;
}


const ETAPA_CONFIG: Record<Etapa, { color: string; bg: string; bar: string; dot: string }> = {
  NOVO:        { color: "text-blue-600",   bg: "bg-blue-50",   bar: "bg-blue-500",   dot: "bg-blue-400" },
  INTERESSADO: { color: "text-amber-600",  bg: "bg-amber-50",  bar: "bg-amber-500",  dot: "bg-amber-400" },
  AGENDADO:    { color: "text-purple-600", bg: "bg-purple-50", bar: "bg-purple-500", dot: "bg-purple-400" },
  VENDIDO:     { color: "text-green-600",  bg: "bg-green-50",  bar: "bg-green-500",  dot: "bg-green-400" },
  PERDIDO:     { color: "text-gray-400",   bg: "bg-gray-50",   bar: "bg-gray-300",   dot: "bg-gray-300" },
};

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  QUENTE: { label: "🔥 Quente", color: "text-red-600",   bg: "bg-red-50 border border-red-100" },
  MORNO:  { label: "🌡 Morno",  color: "text-amber-600", bg: "bg-amber-50 border border-amber-100" },
  FRIO:   { label: "❄️ Frio",   color: "text-blue-500",  bg: "bg-blue-50 border border-blue-100" },
};

// ─── Component ────────────────────────────────────────────────────────────────

export default function Dashboard() {
  const router = useRouter();
  const [data, setData] = useState<FunilData | null>(null);
  const [loading, setLoading] = useState(true);
  const [etapaFiltro, setEtapaFiltro] = useState<Etapa | null>(null);
  const [expandVeiculos, setExpandVeiculos] = useState(false);
  const [devolvendoIA, setDevolvendoIA] = useState(false);
  const [nomeEmpresa, setNomeEmpresa] = useState("");
  const [diasTrial, setDiasTrial] = useState<number | null>(null);
  const [diasVencimento, setDiasVencimento] = useState<number | null>(null);
  const [planoId, setPlanoId] = useState("pro");
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [periodoTop, setPeriodoTop] = useState<PeriodoTop>("6meses");

  const carregar = useCallback(async (periodo: PeriodoTop) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/dashboard/funil?periodo=${periodo}`);
      if (res.ok) {
        setData(await res.json());
        setLastUpdate(new Date());
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    carregar(periodoTop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodoTop]);

  // O id já vem do layout: um getUser aqui era mais uma ida do navegador ao Supabase.
  const { effectiveUserId } = useUserRole();

  useEffect(() => {
      if (!effectiveUserId) return;
      supabase
        .from("config_garage")
        .select("nome_empresa, nome_fantasia, trial_ends_at, plano_ativo, plano, plano_vence_em")
        .eq("user_id", effectiveUserId)
        .order("created_at", { ascending: false })
        .limit(1)
        .then(({ data: rows }) => {
          const row = rows?.[0];
          if (row?.nome_empresa) setNomeEmpresa(row.nome_fantasia || row.nome_empresa);
          if (row?.plano) setPlanoId(row.plano);
          if (row?.trial_ends_at && !row?.plano_ativo) {
            const diff = new Date(row.trial_ends_at).getTime() - Date.now();
            const dias = Math.max(0, Math.ceil(diff / 86_400_000));
            if (dias <= 7) setDiasTrial(dias);
          } else if (row?.plano_ativo && row?.plano_vence_em) {
            // Conta dias de calendário em Brasília (-03) p/ "vence em N dias" coerente.
            const OFFSET = 3 * 3_600_000;
            const soData = (ms: number) => {
              const d = new Date(ms - OFFSET);
              return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
            };
            const dias = Math.round(
              (soData(new Date(row.plano_vence_em).getTime()) - soData(Date.now())) / 86_400_000
            );
            if (dias <= 7) setDiasVencimento(dias);
          }
        });
  }, [effectiveUserId]);

  // Leads filtrados pelo estágio clicado
  const leadsVisiveis = data
    ? etapaFiltro
      ? data.leads.filter(l => l.etapa_funil === etapaFiltro)
      : data.leads
    : [];

  const leadsEmRisco = data?.leads.filter(l => l.em_risco) ?? [];


  return (
    <div className="p-4 md:p-8 bg-[#f4f4f2] min-h-screen font-sans overflow-y-auto w-full">
      <div className="max-w-7xl mx-auto">

        {/* ── Header ── */}
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-end gap-4 mb-8 md:mb-10">
          <div>
            <h1 className="text-3xl md:text-6xl font-black italic uppercase text-gray-300/80 leading-none mb-2 tracking-tighter">
              Super Funil
            </h1>
            <p className="text-[10px] font-bold uppercase tracking-[0.3em] text-gray-400">
              {nomeEmpresa || "AutoZap"} — Visão completa do pipeline
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            {lastUpdate && (
              <span className="text-[9px] text-gray-400 font-bold uppercase tracking-widest hidden sm:block">
                {lastUpdate.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
            <button
              onClick={() => carregar(periodoTop)}
              disabled={loading}
              className="flex items-center gap-2 px-3 py-2 bg-white border border-gray-200 rounded-xl shadow-sm hover:shadow-md transition-all text-gray-400 hover:text-gray-700"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
            <Link
              href="/funil"
              className="flex items-center gap-2 px-4 py-2.5 bg-white border border-gray-200 rounded-2xl shadow-sm hover:shadow-md hover:border-red-200 transition-all group"
            >
              <GitBranch size={13} className="text-gray-400 group-hover:text-red-500 transition-colors" />
              <span className="text-[10px] font-black uppercase tracking-widest text-gray-500 group-hover:text-red-600 transition-colors">Kanban</span>
            </Link>
          </div>
        </div>

        {/* ── Trial banner ── */}
        {diasTrial !== null && (
          <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 rounded-2xl px-5 py-4 mb-6 border ${
            diasTrial === 0 ? "bg-red-50 border-red-200" : "bg-amber-50 border-amber-200"
          }`}>
            <div className="flex items-center gap-3">
              <AlertTriangle className={`w-5 h-5 shrink-0 ${diasTrial === 0 ? "text-red-500" : "text-amber-500"}`} />
              <div>
                <p className={`font-black text-sm uppercase italic tracking-tight ${diasTrial === 0 ? "text-red-700" : "text-amber-700"}`}>
                  {diasTrial === 0 ? "Seu trial encerrou hoje!" : `${diasTrial} ${diasTrial === 1 ? "dia restante" : "dias restantes"} no trial`}
                </p>
                <p className={`text-xs mt-0.5 ${diasTrial === 0 ? "text-red-500" : "text-amber-600"}`}>
                  Assine agora para não perder nenhum lead
                </p>
              </div>
            </div>
            <Link href={`/assinar?plano=${planoId}`}
              className={`shrink-0 px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest text-white transition whitespace-nowrap ${
                diasTrial === 0 ? "bg-red-600 hover:bg-red-500" : "bg-amber-500 hover:bg-amber-400"
              }`}>
              Assinar agora →
            </Link>
          </div>
        )}

        {/* ── Aviso de vencimento (plano ativo) ── */}
        {diasTrial === null && diasVencimento !== null && (
          <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 rounded-2xl px-5 py-4 mb-6 border ${
            diasVencimento <= 2 ? "bg-red-50 border-red-200" : "bg-amber-50 border-amber-200"
          }`}>
            <div className="flex items-center gap-3">
              <AlertTriangle className={`w-5 h-5 shrink-0 ${diasVencimento <= 2 ? "text-red-500" : "text-amber-500"}`} />
              <div>
                <p className={`font-black text-sm uppercase italic tracking-tight ${diasVencimento <= 2 ? "text-red-700" : "text-amber-700"}`}>
                  {diasVencimento < 0
                    ? "Seu plano venceu!"
                    : diasVencimento === 0
                    ? "Seu plano vence hoje!"
                    : `Seu plano vence em ${diasVencimento} ${diasVencimento === 1 ? "dia" : "dias"}`}
                </p>
                <p className={`text-xs mt-0.5 ${diasVencimento <= 2 ? "text-red-500" : "text-amber-600"}`}>
                  Renove para manter o atendimento automático no ar
                </p>
              </div>
            </div>
            <Link href={`/assinar?plano=${planoId}&renovacao=1`}
              className={`shrink-0 px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest text-white transition whitespace-nowrap ${
                diasVencimento <= 2 ? "bg-red-600 hover:bg-red-500" : "bg-amber-500 hover:bg-amber-400"
              }`}>
              Renovar agora →
            </Link>
          </div>
        )}

        {loading && !data ? (
          <div className="flex items-center justify-center py-32">
            <div className="w-10 h-10 border-4 border-gray-100 border-t-red-600 rounded-full animate-spin" />
          </div>
        ) : data ? (
          <>
            {/* ── KPI Cards ── */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">

              {/* Chats com gerente */}
              <div className="bg-slate-900 p-4 md:p-5 rounded-2xl text-white shadow-xl relative overflow-hidden group col-span-2 md:col-span-1">
                <div className="absolute -right-4 -top-4 text-white/5 group-hover:text-white/10 transition-colors">
                  <MessageCircle size={80} />
                </div>
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-500 mb-0.5">Atendimento Humano</p>
                <h4 className="text-2xl font-black italic tracking-tighter">{data.kpis.humanAtivos}</h4>
                <p className="text-[9px] text-blue-400 font-bold uppercase mt-1 italic">Gerente assumiu o chat</p>
              </div>

              {/* Msgs da IA */}
              <div className="bg-white p-4 md:p-5 rounded-2xl border border-gray-100 shadow-sm hover:shadow-md transition-all">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Msgs da IA</p>
                  <MessageCircle size={14} className="text-gray-300" />
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.msgsIAHoje}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">Hoje</p>
                  </div>
                  <div className="text-center border-x border-gray-100">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.msgsIASemana}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">7 dias</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.msgsIAMes}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">Mês</p>
                  </div>
                </div>
              </div>

              {/* Follow-ups enviados */}
              <div className="bg-white p-4 md:p-5 rounded-2xl border border-gray-100 shadow-sm hover:shadow-md transition-all">
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-400 mb-0.5">Follow-ups pela IA</p>
                <h4 className="text-2xl font-black italic tracking-tighter text-blue-600">{data.kpis.followupsEnviados}</h4>
                <p className="text-[9px] text-blue-400 font-bold uppercase mt-1">Leads reativados</p>
              </div>

              {/* Leads Quentes */}
              <div className="bg-white p-4 md:p-5 rounded-2xl border border-orange-100 shadow-sm hover:shadow-md transition-all">
                <p className="text-[9px] font-black uppercase tracking-widest text-gray-400 mb-0.5">Leads Quentes</p>
                <h4 className="text-2xl font-black italic tracking-tighter text-orange-500">{data.kpis.leadsQuente}</h4>
                <p className="text-[9px] text-orange-400 font-bold uppercase mt-1">🔥 Prontos para fechar</p>
              </div>
            </div>

            {/* KPIs de Atividade */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-4">

              {/* Leads — Hoje / Semana / Mês */}
              <div className="bg-white p-4 md:p-5 rounded-2xl border border-gray-100 shadow-sm hover:shadow-md transition-all">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Novos Leads</p>
                  <Users size={14} className="text-gray-300" />
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.leadsHoje}</p>
                    <div className="flex items-center justify-center gap-0.5 mt-0.5">
                      {data.kpis.leadsHoje > data.kpis.leadsOntem
                        ? <span className="text-[8px] text-green-500 font-black">↑</span>
                        : data.kpis.leadsHoje < data.kpis.leadsOntem
                        ? <span className="text-[8px] text-red-400 font-black">↓</span>
                        : <span className="text-[8px] text-gray-300 font-black">=</span>
                      }
                      <p className="text-[8px] font-black uppercase text-gray-400">Hoje</p>
                    </div>
                  </div>
                  <div className="text-center border-x border-gray-100">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.leadsSemana}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">7 dias</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-gray-800">{data.kpis.leadsMesCount}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">Mês</p>
                  </div>
                </div>
              </div>

              {/* Agenda — Hoje / Semana / Mês */}
              <div className="bg-white p-4 md:p-5 rounded-2xl border border-gray-100 shadow-sm hover:shadow-md transition-all">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-[9px] font-black uppercase tracking-widest text-gray-400">Agendamentos</p>
                  <CalendarCheck size={14} className="text-purple-400" />
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-purple-600">{data.kpis.agendamentosHoje}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">Hoje</p>
                  </div>
                  <div className="text-center border-x border-gray-100">
                    <p className="text-2xl font-black italic tracking-tighter text-purple-600">{data.kpis.agendamentosSemana}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">7 dias</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black italic tracking-tighter text-purple-600">{data.kpis.agendamentosMes}</p>
                    <p className="text-[8px] font-black uppercase text-gray-400 mt-0.5">Mês</p>
                  </div>
                </div>
              </div>

              {/* Em Risco */}
              <div className={`p-4 md:p-5 rounded-2xl border-2 transition-all ${
                data.kpis.emRisco > 0
                  ? "bg-red-50 border-red-200 hover:scale-[1.01]"
                  : "bg-white border-gray-100 hover:shadow-md"
              }`}>
                <div className="flex items-start justify-between mb-3">
                  <p className={`text-[9px] font-black uppercase tracking-widest ${
                    data.kpis.emRisco > 0 ? "text-red-500" : "text-gray-400"
                  }`}>Em Risco</p>
                  {data.kpis.emRisco > 0 && (
                    <Flame size={14} className="text-red-500 animate-pulse" />
                  )}
                </div>
                <h4 className={`text-3xl font-black italic tracking-tighter ${
                  data.kpis.emRisco > 0 ? "text-red-600" : "text-gray-700"
                }`}>{data.kpis.emRisco}</h4>
                <p className={`text-[9px] font-bold uppercase mt-1 ${
                  data.kpis.emRisco > 0 ? "text-red-500/70" : "text-gray-400"
                }`}>Quentes &gt; 48h sem resp.</p>
                {data.kpis.emRisco > 0 && (
                  <div className="mt-2 pt-2 border-t border-red-100 flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-ping shrink-0" />
                    <p className="text-[8px] font-black uppercase tracking-widest text-red-400">
                      Reabordagem IA {proximoReengajamento()}
                    </p>
                  </div>
                )}
              </div>

              {/* Sem Atendimento */}
              <div className={`p-4 md:p-5 rounded-2xl border-2 transition-all ${
                data.kpis.leadsSemAtendimento > 0
                  ? "bg-orange-50 border-orange-200"
                  : "bg-white border-gray-100"
              }`}>
                <div className="flex items-start justify-between mb-3">
                  <p className={`text-[9px] font-black uppercase tracking-widest ${
                    data.kpis.leadsSemAtendimento > 0 ? "text-orange-500" : "text-gray-400"
                  }`}>Sem Atendimento</p>
                </div>
                <h4 className={`text-3xl font-black italic tracking-tighter ${
                  data.kpis.leadsSemAtendimento > 0 ? "text-orange-600" : "text-gray-700"
                }`}>{data.kpis.leadsSemAtendimento}</h4>
                <p className={`text-[9px] font-bold uppercase mt-1 ${
                  data.kpis.leadsSemAtendimento > 0 ? "text-orange-500/70" : "text-gray-400"
                }`}>IA muda há &gt; 48h</p>
                {data.kpis.leadsSemAtendimento > 0 && (
                  <div className="mt-2 pt-2 border-t border-orange-100 space-y-1.5">
                    <a
                      href="/chat?filtro=SEM_ATENDIMENTO"
                      className="block text-center text-[9px] font-black uppercase tracking-widest text-orange-700 bg-orange-100 hover:bg-orange-200 rounded-lg px-2 py-1.5 transition-colors"
                    >
                      👁 Visualizar
                    </a>
                    <button
                      disabled={devolvendoIA}
                      onClick={async () => {
                        setDevolvendoIA(true);
                        try {
                          const { queued, duracao_minutos } = await devolverParaIA();
                          if (queued === 0) {
                            alert("Nenhum lead elegível encontrado.");
                          } else {
                            alert(`✅ ${queued} follow-up${queued !== 1 ? "s" : ""} agendado${queued !== 1 ? "s" : ""}.\nDisparo espaçado em ~${duracao_minutos} minutos para evitar bloqueio.`);
                          }
                          carregar(periodoTop);
                        } catch {
                          alert("Erro ao devolver leads. Tente novamente.");
                        } finally {
                          setDevolvendoIA(false);
                        }
                      }}
                      className="w-full text-[9px] font-black uppercase tracking-widest text-orange-600 bg-orange-100 hover:bg-orange-200 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg px-2 py-1.5 transition-colors"
                    >
                      {devolvendoIA ? "Devolvendo…" : "🤖 Devolver pra IA"}
                    </button>
                  </div>
                )}
              </div>

            </div>


            {/* ── Filtro de período: Top Veículos + Origem dos Leads ── */}
            <div className="flex items-center gap-1.5 mb-3">
              {(["dia", "semana", "mes", "6meses"] as PeriodoTop[]).map((p) => (
                <button
                  key={p}
                  onClick={() => setPeriodoTop(p)}
                  className={`text-[9px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full transition-colors ${
                    periodoTop === p
                      ? "bg-gray-900 text-white"
                      : "bg-white border border-gray-200 text-gray-400 hover:text-gray-700 hover:border-gray-300"
                  }`}
                >
                  {p === "6meses" ? "6 meses" : p === "mes" ? "Mês" : p === "semana" ? "Semana" : "Dia"}
                </button>
              ))}
            </div>

            {/* ── Grid: Top Veículos + Origem dos Leads ── */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">

              {/* Top Veículos */}
              {data.topVeiculos.length > 0 && (() => {
                const lista = expandVeiculos ? data.topVeiculos : data.topVeiculos.slice(0, 6);
                const maxCnt = data.topVeiculos[0]?.count || 1;
                return (
                  <div className="bg-white rounded-[2rem] border border-gray-100 shadow-sm p-6">
                    <div className="flex items-center justify-between mb-5">
                      <div>
                        <h3 className="text-[11px] font-black uppercase tracking-widest text-gray-400">Carros Mais Consultados</h3>
                        <p className="text-[9px] text-gray-300 font-bold uppercase tracking-widest mt-0.5">{PERIODO_TOP_LABEL[periodoTop]}</p>
                      </div>
                      <span className="text-[9px] font-black bg-gray-100 text-gray-400 px-2.5 py-1 rounded-full">
                        {data.topVeiculos.length} modelos
                      </span>
                    </div>

                    <div className="flex flex-col gap-3">
                      {lista.map((v, i) => {
                        const pct = Math.round((v.count / maxCnt) * 100);
                        const isTop3 = i < 3;
                        return (
                          <div key={i} className="flex items-center gap-3">
                            <span className={`text-[10px] font-black w-4 shrink-0 text-right ${
                              i === 0 ? "text-amber-500" : i === 1 ? "text-gray-400" : i === 2 ? "text-orange-400" : "text-gray-300"
                            }`}>{i + 1}</span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between mb-1 gap-2">
                                <span className={`text-[11px] font-black uppercase tracking-tight truncate ${isTop3 ? "text-gray-800" : "text-gray-500"}`}>
                                  {v.marca} {v.modelo} {v.ano ?? ""}
                                </span>
                                <span className="text-[10px] font-black text-gray-400 shrink-0">
                                  {v.count} {v.count === 1 ? "lead" : "leads"}
                                </span>
                              </div>
                              <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full transition-all duration-700 ${
                                    i === 0 ? "bg-amber-400" : i === 1 ? "bg-gray-400" : i === 2 ? "bg-orange-400" : "bg-gray-200"
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {data.topVeiculos.length > 6 && (
                      <button
                        onClick={() => setExpandVeiculos(e => !e)}
                        className="mt-4 w-full py-2.5 rounded-2xl border border-gray-100 text-[9px] font-black uppercase tracking-widest text-gray-400 hover:bg-gray-50 hover:text-gray-700 transition-all"
                      >
                        {expandVeiculos ? "Mostrar menos ↑" : `Ver todos os ${data.topVeiculos.length} modelos ↓`}
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Origem dos Leads — ROI por canal */}
              {data.origens.length > 0 && (() => {
                const totalOrigens = data.origemResumo?.totalLeads || data.origens.reduce((s, o) => s + o.count, 0);
                const maxOri = data.origens[0]?.count || 1;
                const totalVendas = data.origemResumo?.totalVendas ?? 0;
                const totalQuentes = data.origemResumo?.totalQuentes ?? 0;
                const convGeral = totalOrigens > 0 ? Math.round((totalVendas / totalOrigens) * 100) : 0;
                return (
                  <div className="bg-white rounded-[2rem] border border-gray-100 shadow-sm p-6">
                    <div className="flex items-center justify-between mb-1">
                      <Link href="/origem-leads"
                        className="text-[11px] font-black uppercase tracking-widest text-gray-400 hover:text-gray-900 transition-colors">
                        Origem dos Leads
                      </Link>
                      <span className="text-[9px] font-black bg-gray-100 text-gray-400 px-2.5 py-1 rounded-full">
                        {data.origens.length} {data.origens.length === 1 ? "canal" : "canais"}
                      </span>
                    </div>
                    {/* Resumo de ROI em uma linha */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-5">
                      <span className="text-[9px] text-gray-300 font-bold uppercase tracking-widest">{PERIODO_TOP_LABEL[periodoTop]}</span>
                      <span className="text-[9px] font-black text-gray-400">{totalOrigens} leads</span>
                      {totalQuentes > 0 && <span className="text-[9px] font-black text-red-500">🔥 {totalQuentes} quentes</span>}
                      {totalVendas > 0 && <span className="text-[9px] font-black text-emerald-600">🛒 {totalVendas} vendas · {convGeral}% conv.</span>}
                    </div>

                    <div className="flex flex-col gap-4">
                      {data.origens.map((o) => {
                        const cfg = origemCfg(o.key);
                        const pct = Math.round((o.count / maxOri) * 100);
                        const pctTotal = Math.round((o.count / totalOrigens) * 100);
                        const chips: { t: string; cls: string }[] = [];
                        if (o.quentes > 0)   chips.push({ t: `🔥 ${o.quentes} quente${o.quentes > 1 ? "s" : ""}`, cls: "text-red-500" });
                        if (o.agendados > 0) chips.push({ t: `📅 ${o.agendados} visita${o.agendados > 1 ? "s" : ""}`, cls: "text-amber-600" });
                        if (o.vendas > 0)    chips.push({ t: `🛒 ${o.vendas} venda${o.vendas > 1 ? "s" : ""} · ${o.conversao}% conv.`, cls: "text-emerald-600" });
                        return (
                          <div key={o.key} className="flex items-start gap-3">
                            <span className="text-base w-5 shrink-0 text-center mt-0.5">{cfg.emoji}</span>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between mb-1 gap-2">
                                <span className={`text-[11px] font-black uppercase tracking-tight ${cfg.text}`}>
                                  {o.label}
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="text-[9px] font-black text-gray-300">{pctTotal}%</span>
                                  <span className="text-[10px] font-black text-gray-500">
                                    {o.count} {o.count === 1 ? "lead" : "leads"}
                                  </span>
                                </div>
                              </div>
                              <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full ${cfg.bar} rounded-full transition-all duration-700`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              {chips.length > 0 && (
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-1.5">
                                  {chips.map((c, idx) => (
                                    <span key={idx} className={`text-[9px] font-black ${c.cls}`}>{c.t}</span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <Link href="/origem-leads"
                      className="mt-5 block w-full text-center py-3 rounded-2xl bg-gray-50 hover:bg-gray-100 text-[10px] font-black uppercase tracking-widest text-gray-500 transition-colors">
                      Ver análise completa →
                    </Link>
                  </div>
                );
              })()}

            </div>

            {/* ── Agenda da Semana ── */}
            <AgendaSemana />

            {/* ── Leads Em Risco ── */}
            {leadsEmRisco.length > 0 && (
              <div className="bg-red-50 border-2 border-red-100 rounded-[2rem] p-6 mb-4">
                <div className="flex items-center gap-3 mb-4">
                  <Flame size={16} className="text-red-500 animate-pulse" />
                  <h3 className="text-[11px] font-black uppercase tracking-widest text-red-500">
                    {leadsEmRisco.length} Lead{leadsEmRisco.length > 1 ? "s" : ""} em Risco — Quentes &gt; 48h sem resposta
                  </h3>
                </div>
                <div className="grid gap-2">
                  {leadsEmRisco.map(lead => (
                    <div key={lead.id} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between bg-white rounded-2xl px-4 py-3 border border-red-100">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-2 h-2 rounded-full bg-red-500 animate-ping shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-black uppercase tracking-tight truncate text-gray-800">{lead.nome || lead.wa_id}</p>
                          {lead.veiculo && (
                            <p className="text-[10px] text-gray-400 font-bold truncate">
                              {lead.veiculo.marca} {lead.veiculo.modelo} {lead.veiculo.ano}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <span className="text-[9px] font-bold text-red-400 flex items-center gap-1">
                          <Clock size={9} />
                          {timeAgo(lead.updated_at)}
                        </span>
                        <button
                          onClick={() => router.push(`/chat?wa_id=${lead.wa_id}`)}
                          className="px-4 py-2 sm:px-3 sm:py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-[10px] sm:text-[9px] font-black uppercase tracking-widest transition-all"
                        >
                          Reativar →
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── Lista de Leads ── */}
            <div className="bg-white rounded-[2rem] border border-gray-100 shadow-sm p-6">
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-3">
                  <h3 className="text-[11px] font-black uppercase tracking-widest text-gray-400">
                    {etapaFiltro ? `Leads — ${etapaFiltro.charAt(0) + etapaFiltro.slice(1).toLowerCase()}` : "Leads Recentes"}
                  </h3>
                  <span className="text-[9px] font-black bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                    {leadsVisiveis.length}
                  </span>
                </div>
                {etapaFiltro && (
                  <span className={`text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-full ${ETAPA_CONFIG[etapaFiltro].bg} ${ETAPA_CONFIG[etapaFiltro].color}`}>
                    Filtro: {data?.etapas.find(e => e.etapa === etapaFiltro)?.label ?? etapaFiltro}
                  </span>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {leadsVisiveis.length > 0 ? leadsVisiveis.map(lead => {
                  const stCfg = STATUS_CONFIG[lead.status] ?? STATUS_CONFIG["FRIO"];
                  const etCfg = ETAPA_CONFIG[lead.etapa_funil] ?? ETAPA_CONFIG["NOVO"];

                  return (
                    <div
                      key={lead.id}
                      className={`flex flex-col md:flex-row md:items-center justify-between p-4 rounded-2xl transition-all border gap-3 group ${
                        lead.em_risco
                          ? "bg-red-50/50 border-red-100 hover:border-red-200"
                          : "border-gray-100 hover:bg-gray-50/50 hover:border-gray-200"
                      }`}
                    >
                      {/* Coluna principal */}
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${etCfg.dot} ${lead.em_risco ? "animate-pulse" : ""}`} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm font-black uppercase tracking-tight text-gray-800 truncate">
                              {lead.nome}
                            </p>
                            <span className={`text-[8px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full ${stCfg.bg} ${stCfg.color}`}>
                              {stCfg.label}
                            </span>
                            {lead.em_risco && (
                              <span className="text-[8px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full bg-red-100 text-red-600 border border-red-200">
                                ⚠ Em risco
                              </span>
                            )}
                          </div>
                          {lead.veiculo && (
                            <p className="text-[10px] text-gray-400 font-bold mt-0.5 flex items-center gap-1">
                              <Car size={9} className="shrink-0" />
                              {lead.veiculo.marca} {lead.veiculo.modelo} {lead.veiculo.ano}
                            </p>
                          )}
                          {lead.resumo_negociacao && (
                            <p className="text-[10px] text-gray-500 italic mt-1 line-clamp-1">
                              "{lead.resumo_negociacao}"
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Coluna direita */}
                      <div className="flex items-center gap-2 shrink-0 pl-5 md:pl-0">
                        <span className="text-[9px] font-bold text-gray-300 flex items-center gap-1">
                          <Clock size={9} />
                          {timeAgo(lead.updated_at)}
                        </span>
                        <span className={`text-[8px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded-full ${etCfg.bg} ${etCfg.color} hidden sm:block`}>
                          {data?.etapas.find(e => e.etapa === lead.etapa_funil)?.label ?? lead.etapa_funil}
                        </span>
                        <button
                          onClick={() => router.push(`/chat?wa_id=${lead.wa_id}`)}
                          className="p-2 bg-gray-100 hover:bg-slate-900 hover:text-white rounded-xl transition-all group-hover:bg-slate-900 group-hover:text-white"
                          title="Abrir chat"
                        >
                          <MessageCircle size={13} />
                        </button>
                        <button
                          onClick={() => router.push(`/agenda?lead_id=${lead.id}`)}
                          className="p-2 bg-gray-100 hover:bg-purple-600 hover:text-white rounded-xl transition-all"
                          title="Agendar visita"
                        >
                          <CalendarCheck size={13} />
                        </button>
                      </div>
                    </div>
                  );
                }) : (
                  <div className="py-16 text-center bg-gray-50/50 rounded-3xl border-2 border-dashed border-gray-100 flex flex-col items-center">
                    <Zap size={28} className="text-gray-200 mb-3" />
                    <p className="text-[10px] text-gray-300 uppercase font-black tracking-[0.2em]">
                      {etapaFiltro ? `Nenhum lead em ${etapaFiltro.toLowerCase()}` : "Nenhum lead encontrado"}
                    </p>
                  </div>
                )}
              </div>
            </div>

          </>
        ) : (
          <div className="py-32 text-center flex flex-col items-center">
            <Zap size={32} className="text-gray-200 mb-4" />
            <p className="text-[10px] text-gray-300 uppercase font-black tracking-[0.2em]">Erro ao carregar os dados do funil</p>
            <button onClick={() => carregar(periodoTop)} className="mt-4 px-4 py-2 bg-red-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-red-500 transition-all">
              Tentar novamente
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
