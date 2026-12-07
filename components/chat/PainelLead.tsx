"use client";

// Painel lateral do lead no Chat. Só mostra dado que já existe no banco, lido com o
// cliente Supabase do próprio usuário (RLS). Campo vazio não aparece.
// Sem telefone/CPF novo: o contato vem do cabeçalho, e financiamento só mostra
// status, valor e entrada (o que a tela de financiamento já mostra).

import { useEffect, useState } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { origemCfg } from "@/lib/origens";
import { COLUNAS_CARRO_CHAT, fotosDoCarro } from "@/lib/chat-envio";
import { X, Car, Kanban, CalendarDays, Landmark, StickyNote, ExternalLink, Target } from "lucide-react";
import type { NotaInterna } from "@/components/chat/NotasInternas";

type LeadResumo = {
  id: string;
  origem: string | null;
  origem_mensagem: string | null;
  status: string | null;
  vendedor_id?: string | null;
  veiculo_id?: string | null;
};

type Props = {
  lead: LeadResumo;
  contato: string;
  selo: React.ReactNode;
  statusCfg: { label: string; color: string } | null;
  notas: NotaInterna[];
  aoFechar: () => void;
};

type LeadDados = {
  etapa_funil: string | null;
  resumo_negociacao: string | null;
  instrucao_pendente: string | null;
  veiculo_id: string | null;
  vendedor_id: string | null;
};

type Carro = {
  id: string;
  marca: string;
  modelo: string;
  versao: string | null;
  ano: number | null;
  ano_modelo: number | null;
  quilometragem_estimada: number | null;
  preco_sugerido: number | null;
  preco_de: number | null;
  fotos: string[] | null;
  capa_marketing_url: string | null;
  status_venda: string | null;
};

type Visita = { id: string; titulo: string; data_hora: string; tipo: string | null };
type Simulacao = { id: string; status: string | null; valor_veiculo: number | null; entrada: number | null; veiculo_desc: string | null; created_at: string };

const ETAPA_LABEL: Record<string, string> = {
  NOVO: "Novo", INTERESSADO: "Interessado", AGENDADO: "Agendado", VENDIDO: "Vendido", PERDIDO: "Perdido",
};
const STATUS_VENDA_LABEL: Record<string, string> = { DISPONIVEL: "Disponível", VENDIDO: "Vendido", RESERVADO: "Reservado" };

const BRL = (n: number | null | undefined) =>
  n == null ? null : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

function dataCurta(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

function Secao({ titulo, icone, children }: { titulo: string; icone: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest text-gray-400">
        {icone}{titulo}
      </h4>
      {children}
    </section>
  );
}

export function PainelLead({ lead, contato, selo, statusCfg, notas, aoFechar }: Props) {
  const [dados, setDados] = useState<LeadDados | null>(null);
  const [vendedorNome, setVendedorNome] = useState<string | null>(null);
  const [carro, setCarro] = useState<Carro | null>(null);
  const [visitas, setVisitas] = useState<Visita[]>([]);
  const [simulacoes, setSimulacoes] = useState<Simulacao[]>([]);

  // Lead: colunas fixas. Recarrega ao trocar de lead (o pai já guarda os campos básicos).
  useEffect(() => {
    let ativo = true;
    setDados(null); setCarro(null); setVisitas([]); setSimulacoes([]); setVendedorNome(null);
    (async () => {
      const { data } = await supabase
        .from("leads")
        .select("etapa_funil, resumo_negociacao, instrucao_pendente, veiculo_id, vendedor_id")
        .eq("id", lead.id)
        .maybeSingle();
      if (!ativo) return;
      const d = (data ?? null) as LeadDados | null;
      setDados(d);
      const vendId = d?.vendedor_id ?? lead.vendedor_id ?? null;
      const veicId = d?.veiculo_id ?? lead.veiculo_id ?? null;

      const [vend, car, ags, sims] = await Promise.all([
        vendId
          ? supabase.from("vendedores").select("nome").eq("id", vendId).maybeSingle()
          : Promise.resolve({ data: null }),
        veicId
          ? supabase.from("veiculos").select(`${COLUNAS_CARRO_CHAT}, status_venda`).eq("id", veicId).maybeSingle()
          : Promise.resolve({ data: null }),
        supabase.from("agenda")
          .select("id, titulo, data_hora, tipo")
          .eq("lead_id", lead.id)
          .gte("data_hora", new Date().toISOString())
          .order("data_hora", { ascending: true })
          .limit(5),
        supabase.from("financiamento_simulacoes")
          .select("id, status, valor_veiculo, entrada, veiculo_desc, created_at")
          .eq("lead_id", lead.id)
          .order("created_at", { ascending: false })
          .limit(3),
      ]);
      if (!ativo) return;
      setVendedorNome((vend.data as { nome: string } | null)?.nome ?? null);
      setCarro((car.data ?? null) as Carro | null);
      setVisitas((ags.data ?? []) as Visita[]);
      setSimulacoes((sims.data ?? []) as Simulacao[]);
    })();
    return () => { ativo = false; };
  }, [lead.id, lead.vendedor_id, lead.veiculo_id]);

  const origem = origemCfg(lead.origem);
  const etapa = dados?.etapa_funil ? (ETAPA_LABEL[dados.etapa_funil] ?? dados.etapa_funil) : null;
  const notasRecentes = notas.slice(-5).reverse();
  const fotoCarro = carro ? fotosDoCarro(carro)[0] ?? null : null;
  const linhasCarro = carro ? [
    `${carro.ano_modelo ?? carro.ano ?? ""}`.trim() || null,
    carro.quilometragem_estimada != null ? `${carro.quilometragem_estimada.toLocaleString("pt-BR")} km` : null,
  ].filter(Boolean) : [];

  return (
    <aside
      className="fixed inset-0 z-50 bg-white flex flex-col md:static md:z-auto md:w-[340px] md:flex-shrink-0 md:border-l md:border-gray-100 overflow-hidden"
      aria-label="Dados do lead"
    >
      <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 flex-shrink-0">
        <h3 className="text-[10px] font-black uppercase tracking-widest text-gray-700">Dados do lead</h3>
        <button onClick={aoFechar} className="p-2 rounded-lg hover:bg-gray-100 text-gray-500" aria-label="Fechar painel">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
        {/* Contato */}
        <Secao titulo="Contato" icone={<Target size={11} />}>
          <div className="flex items-center gap-2 text-sm text-gray-800">
            {selo}
            <span className="font-semibold break-all">{contato}</span>
          </div>
          {origem && lead.origem && (
            <p className="text-xs text-gray-600" title={lead.origem_mensagem ?? undefined}>
              {origem.emoji} {origem.label}
            </p>
          )}
          {lead.origem_mensagem && (
            <p className="text-[11px] text-gray-500 italic line-clamp-3">“{lead.origem_mensagem}”</p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {statusCfg && (
              <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border ${statusCfg.color}`}>{statusCfg.label}</span>
            )}
            {etapa && (
              <span className="text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border border-gray-200 text-gray-600">Funil: {etapa}</span>
            )}
          </div>
          {vendedorNome && <p className="text-xs text-gray-600">Vendedor: <span className="font-semibold">{vendedorNome}</span></p>}
        </Secao>

        {/* Carro em foco */}
        {carro && (
          <Secao titulo="Carro em foco" icone={<Car size={11} />}>
            <div className="flex gap-3">
              {fotoCarro ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fotoCarro} alt="" className="w-20 h-16 object-cover rounded-xl flex-shrink-0 bg-gray-100" loading="lazy" />
              ) : (
                <div className="w-20 h-16 rounded-xl bg-gray-100 flex items-center justify-center flex-shrink-0"><Car size={18} className="text-gray-300" /></div>
              )}
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-black text-gray-900 truncate">{carro.marca} {carro.modelo}</p>
                {carro.versao && <p className="text-[11px] text-gray-500 truncate">{carro.versao}</p>}
                {linhasCarro.length > 0 && <p className="text-[11px] text-gray-600">{linhasCarro.join(" · ")}</p>}
                {carro.preco_sugerido != null && <p className="text-xs font-bold text-red-600">{BRL(carro.preco_sugerido)}</p>}
                {carro.status_venda && (
                  <p className="text-[10px] font-bold uppercase tracking-widest text-gray-500">{STATUS_VENDA_LABEL[carro.status_venda] ?? carro.status_venda}</p>
                )}
              </div>
            </div>
            <Link href={`/veiculo/${carro.id}`} className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-gray-700 hover:text-red-600">
              <ExternalLink size={11} /> Ficha do carro
            </Link>
          </Secao>
        )}

        {/* Negociação */}
        {(dados?.resumo_negociacao || dados?.instrucao_pendente) && (
          <Secao titulo="Negociação" icone={<StickyNote size={11} />}>
            {dados?.resumo_negociacao && (
              <p className="text-xs text-gray-700 whitespace-pre-wrap">{dados.resumo_negociacao}</p>
            )}
            {dados?.instrucao_pendente && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                <p className="text-[9px] font-black uppercase tracking-widest text-amber-700 mb-0.5">Instrução pendente</p>
                <p className="text-xs text-amber-900 whitespace-pre-wrap">{dados.instrucao_pendente}</p>
              </div>
            )}
          </Secao>
        )}

        {/* Notas internas recentes */}
        {notasRecentes.length > 0 && (
          <Secao titulo="Notas internas" icone={<StickyNote size={11} />}>
            <ul className="space-y-2">
              {notasRecentes.map((n) => (
                <li key={n.id} className="rounded-xl bg-gray-50 border border-gray-100 px-3 py-2">
                  <p className="text-[10px] text-gray-400">{n.autor_nome ?? "Equipe"} · {dataCurta(n.created_at)}</p>
                  <p className="text-xs text-gray-800 whitespace-pre-wrap">{n.content}</p>
                </li>
              ))}
            </ul>
          </Secao>
        )}

        {/* Visitas agendadas */}
        {visitas.length > 0 && (
          <Secao titulo="Visitas agendadas" icone={<CalendarDays size={11} />}>
            <ul className="space-y-1.5">
              {visitas.map((v) => (
                <li key={v.id} className="text-xs text-gray-800">
                  <span className="font-bold">{dataCurta(v.data_hora)}</span> · {v.titulo}
                </li>
              ))}
            </ul>
          </Secao>
        )}

        {/* Financiamento (sem CPF/nascimento/celular) */}
        {simulacoes.length > 0 && (
          <Secao titulo="Financiamento" icone={<Landmark size={11} />}>
            <ul className="space-y-2">
              {simulacoes.map((s) => (
                <li key={s.id} className="rounded-xl border border-gray-100 px-3 py-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-gray-500">{s.status ?? "Simulação"}</p>
                  {s.veiculo_desc && <p className="text-xs text-gray-800 truncate">{s.veiculo_desc}</p>}
                  <p className="text-[11px] text-gray-600">
                    {s.valor_veiculo != null && <>Veículo {BRL(s.valor_veiculo)}</>}
                    {s.entrada != null && <> · Entrada {BRL(s.entrada)}</>}
                  </p>
                </li>
              ))}
            </ul>
          </Secao>
        )}

        {/* Atalhos */}
        <Secao titulo="Atalhos" icone={<Kanban size={11} />}>
          <div className="grid grid-cols-2 gap-2">
            <Link href="/funil" className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-900 hover:text-white text-[10px] font-black uppercase tracking-widest text-gray-600 transition-colors">
              <Kanban size={12} /> Kanban
            </Link>
            <Link href="/agenda" className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-900 hover:text-white text-[10px] font-black uppercase tracking-widest text-gray-600 transition-colors">
              <CalendarDays size={12} /> Agenda
            </Link>
            <Link href="/estoque" className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-900 hover:text-white text-[10px] font-black uppercase tracking-widest text-gray-600 transition-colors">
              <Car size={12} /> Estoque
            </Link>
            <Link href="/financiamento" className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-900 hover:text-white text-[10px] font-black uppercase tracking-widest text-gray-600 transition-colors">
              <Landmark size={12} /> Financiamento
            </Link>
          </div>
        </Secao>
      </div>
    </aside>
  );
}
