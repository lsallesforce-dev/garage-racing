// app/api/dashboard/funil/route.ts
// Retorna todos os dados necessários para o Super Funil de Vendas do Dashboard.
// Uma única chamada substitui os 3 fetches separados do dashboard antigo.

import { carregarFunil } from "@/lib/funil";
import { buscarPaginado } from "@/lib/paginar";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, getEffectiveUserId } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { normalizarOrigem, origemLabel } from "@/lib/origens";
import { inicioDiaBRT, partesBRT, deBRT } from "@/lib/periodo";

// O PostgREST devolve no máximo 1000 linhas por request. Tenant com mais leads
// que isso na janela tinha o card de origem truncado sem avisar — por isso a
// query de origens é paginada.
const PAGINA = 1000;
const TETO_ORIGENS = 20000;

/** Leads da janela de origem, paginados — devolve no formato do Promise.all. */
async function buscarOrigens(userId: string, desde: string) {
  const data = await buscarPaginado<any>(
    (from, to) => supabaseAdmin.from("leads")
      .select("id, origem, etapa_funil, status, veiculos(preco_sugerido, preco_venda_final)")
      .eq("user_id", userId)
      .gte("created_at", desde)
      .order("created_at", { ascending: true })
      .range(from, to),
    TETO_ORIGENS,
    "funil",
  );
  return { data };
}

/**
 * Mensagens da IA (hoje / semana / mês). Parte dos leads DA LOJA e desce pro
 * índice (lead_id, created_at). O `count` do PostgREST em `mensagens` com
 * `leads!inner` varria o índice inteiro das mensagens de todas as lojas: ~1 s
 * por contagem, três por tela, contra ~15 ms assim.
 *
 * `enviado_por_humano=false` exclui o que o gerente digitou depois de assumir a
 * conversa (a coluna nunca é null).
 */
async function contarMsgsIA(userId: string, inicios: Date[]): Promise<number[]> {
  const desde = new Date(Math.min(...inicios.map(d => d.getTime()))).toISOString();
  const datas: number[] = [];
  const extras = inicios.map(() => 0);
  const lotados: string[] = [];

  for (let from = 0; from < TETO_ORIGENS; from += PAGINA) {
    const { data, error } = await supabaseAdmin.from("leads")
      .select("id, mensagens!inner(created_at)")
      .eq("user_id", userId)
      .eq("mensagens.remetente", "agente")
      .eq("mensagens.enviado_por_humano", false)
      .gte("mensagens.created_at", desde)
      .order("created_at")
      .range(from, from + PAGINA - 1);
    if (error) { console.error("❌ [funil] erro ao contar msgs da IA:", error); break; }
    for (const l of (data ?? []) as { id: string; mensagens: { created_at: string }[] }[]) {
      // O teto de linhas também corta a lista embutida: lead com 1000+ é recontado à parte.
      if (l.mensagens.length >= PAGINA) lotados.push(l.id);
      else for (const m of l.mensagens) datas.push(new Date(m.created_at).getTime());
    }
    if ((data ?? []).length < PAGINA) break;
  }

  await Promise.all(lotados.flatMap(leadId => inicios.map(async (inicio, i) => {
    const { count } = await supabaseAdmin.from("mensagens")
      .select("*", { count: "exact", head: true })
      .eq("lead_id", leadId)
      .eq("remetente", "agente")
      .eq("enviado_por_humano", false)
      .gte("created_at", inicio.toISOString());
    extras[i] += count ?? 0;
  })));

  return inicios.map((inicio, i) => extras[i] + datas.filter(t => t >= inicio.getTime()).length);
}

type PeriodoTop = "dia" | "semana" | "mes" | "6meses";
const PERIODOS_TOP: PeriodoTop[] = ["dia", "semana", "mes", "6meses"];

export async function GET(req: NextRequest) {
  const t0 = Date.now();
  const { user, error: authError } = await requireAuth();
  if (authError) return authError;
  const userId = getEffectiveUserId(user!);

  const periodoParam = req.nextUrl.searchParams.get("periodo") as PeriodoTop | null;
  const periodoTop: PeriodoTop = periodoParam && PERIODOS_TOP.includes(periodoParam) ? periodoParam : "6meses";

  // Vercel roda em UTC — `new Date().setHours(0,0,0,0)` e `new Date(ano,mes,1)`
  // usam o relógio do servidor, não o do lojista. "Hoje" virava 21h do dia
  // anterior no Brasil (00h BRT = 03h UTC): nas últimas 3h de cada dia BRT,
  // "leads hoje" já contava o dia seguinte e "leads ontem" perdia essas horas.
  // Mesmo bug já diagnosticado e corrigido em lib/periodo.ts — reusa daqui.
  const agora        = new Date();
  const pAgora       = partesBRT(agora);
  const inicioMes    = deBRT(pAgora.ano, pAgora.mes, 1);
  const inicioSemana = new Date(agora.getTime() - 7 * 24 * 60 * 60 * 1000);
  const inicioDia    = inicioDiaBRT(agora);
  const ontemInicio  = new Date(inicioDia.getTime() - 24 * 60 * 60 * 1000);
  // Janelas da agenda (mesmo recorte do calendário: semana segunda→domingo, BRT)
  const fimDia          = new Date(inicioDia.getTime() + 24 * 60 * 60 * 1000);
  const segundaSemana   = new Date(inicioDia.getTime() - ((pAgora.dow + 6) % 7) * 24 * 60 * 60 * 1000);
  const segundaProxima  = new Date(segundaSemana.getTime() + 7 * 24 * 60 * 60 * 1000);
  const inicioProxMes   = deBRT(pAgora.ano, pAgora.mes + 1, 1);
  const limite48h    = new Date(agora.getTime() - 48 * 60 * 60 * 1000);
  const limite6m     = new Date(agora.getTime() - 180 * 24 * 60 * 60 * 1000);

  // Janela usada só pelos cards "Carros mais consultados" e "Origem dos leads"
  // — os outros KPIs (leadsHoje, leadsSemana...) continuam fixos por definição.
  const desdeTop = periodoTop === "dia" ? inicioDia
    : periodoTop === "semana" ? inicioSemana
    : periodoTop === "mes" ? inicioMes
    : limite6m;

  const [
    { data: todosLeads },
    { data: veiculosTopRaw },
    { data: leadsRecentes },
    { count: leadsHoje },
    { count: leadsOntem },
    { count: leadsSemana },
    { count: leadsMes },
    { count: agendamentosHoje },
    { count: agendamentosSemana },
    { count: agendamentosMes },
    { count: humanAtivos },
    { data: origensRaw },
    [msgsIAHoje, msgsIASemana, msgsIAMes],
    { count: followupsEnviados },
    { count: leadsQuente },
    { data: semAtendimentoRows },
    { data: agendaLeadIds },
    funil,
  ] = await Promise.all([
    // Todos os leads dos últimos 6 meses com dados do veículo — alimenta o
    // Funil de Vendas (etapas) e "em risco", que NÃO seguem o filtro de período
    // dos cards de Top Veículos/Origem (esses usam a query separada abaixo).
    supabaseAdmin.from("leads")
      .select("id, etapa_funil, status, updated_at, veiculo_id, veiculos(preco_sugerido, marca, modelo, ano)")
      .eq("user_id", userId)
      .gte("created_at", limite6m.toISOString()),

    // Leads na janela escolhida (dia/semana/mês/6 meses) — só pro card Top Veículos
    supabaseAdmin.from("leads")
      .select("veiculo_id, veiculos(marca, modelo, ano)")
      .eq("user_id", userId)
      .gte("created_at", desdeTop.toISOString())
      .not("veiculo_id", "is", null)
      .limit(TETO_ORIGENS),

    // Leads recentes para a lista filtrada
    supabaseAdmin.from("leads")
      .select("id, nome, wa_id, status, etapa_funil, resumo_negociacao, updated_at, veiculos(marca, modelo, ano)")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false })
      .limit(80),

    // Contadores de leads por período
    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", inicioDia.toISOString()),

    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", ontemInicio.toISOString())
      .lt("created_at", inicioDia.toISOString()),

    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", inicioSemana.toISOString()),

    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("created_at", inicioMes.toISOString()),

    // Contadores de agenda por período — janela FECHADA (início e fim) e sem
    // cancelados. Antes era só `>= início`: "Hoje" somava todas as visitas
    // futuras, os três cards davam quase o mesmo número e não batiam com o
    // calendário logo abaixo (semana = segunda a domingo, em BRT).
    supabaseAdmin.from("agenda")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId).neq("status", "cancelado")
      .gte("data_hora", inicioDia.toISOString()).lt("data_hora", fimDia.toISOString()),

    supabaseAdmin.from("agenda")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId).neq("status", "cancelado")
      .gte("data_hora", segundaSemana.toISOString()).lt("data_hora", segundaProxima.toISOString()),

    supabaseAdmin.from("agenda")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId).neq("status", "cancelado")
      .gte("data_hora", inicioMes.toISOString()).lt("data_hora", inicioProxMes.toISOString()),

    // Chats em atendimento humano ativo
    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("em_atendimento_humano", true),

    // Origens dos leads (janela escolhida) — com etapa/status/valor para medir conversão por canal
    buscarOrigens(userId, desdeTop.toISOString()),

    // Mensagens enviadas pela IA — hoje, semana e mês numa leitura só
    contarMsgsIA(userId, [inicioDia, inicioSemana, inicioMes]),

    // Leads que receberam pelo menos 1 follow-up da IA
    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .not("ultimo_followup", "is", null),

    // Leads quentes ativos
    supabaseAdmin.from("leads")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("status", "QUENTE"),

    // Leads "sem atendimento" (justo): em humano + anúncio + >48h + ÚLTIMA msg do CLIENTE.
    // Regra centralizada na função SQL leads_sem_atendimento_ids — a mesma usada no
    // filtro "Sem Atendimento" do chat, pra dashboard e chat baterem sempre.
    supabaseAdmin.rpc("leads_sem_atendimento_ids", { p_user_id: userId }),

    // Leads com agendamento REAL — é isso que conta como "visita" por canal.
    // etapa_funil='AGENDADO' é o estágio ATUAL: quem visitou e comprou já saiu
    // dele, então o card subcontava visita justamente nos canais que vendem.
    supabaseAdmin.from("agenda")
      .select("lead_id")
      .eq("user_id", userId)
      .not("lead_id", "is", null)
      .gte("created_at", desdeTop.toISOString())
      .limit(TETO_ORIGENS),

    // Rótulos de etapa da loja
    carregarFunil(supabaseAdmin, userId),
  ]);

  const leadsSemAtendimento = (semAtendimentoRows as { lead_id: string }[] | null)?.length ?? 0;
  const leads = todosLeads ?? [];

  // ── KPIs ─────────────────────────────────────────────────────────────────────

  // Em risco: leads QUENTE com última atividade > 48h atrás
  const emRisco = leads.filter(l =>
    l.status === "QUENTE" && new Date(l.updated_at) < limite48h
  ).length;

  // ── Etapas do Funil ───────────────────────────────────────────────────────────
  type Etapa = "NOVO" | "INTERESSADO" | "AGENDADO" | "VENDIDO" | "PERDIDO";
  const ETAPAS_ORDER: Etapa[] = ["NOVO", "INTERESSADO", "AGENDADO", "VENDIDO", "PERDIDO"];
  // Rótulo que a loja escolheu. Contagem e ordem seguem as etapas do sistema.
  const ETAPAS_LABELS = Object.fromEntries(
    funil.etapas.filter(e => e.chave).map(e => [e.chave!, e.nome]),
  ) as Record<Etapa, string>;

  const etapaMap: Record<string, { count: number; valor: number }> = {};
  for (const e of ETAPAS_ORDER) etapaMap[e] = { count: 0, valor: 0 };

  for (const lead of leads) {
    const etapa = (lead.etapa_funil as Etapa) || "NOVO";
    if (!etapaMap[etapa]) etapaMap[etapa] = { count: 0, valor: 0 };
    etapaMap[etapa].count++;
    etapaMap[etapa].valor += Number((lead.veiculos as any)?.preco_sugerido) || 0;
  }

  const etapas = ETAPAS_ORDER.map((etapa, i) => {
    const curr = etapaMap[etapa];
    const next = i < ETAPAS_ORDER.length - 1 ? etapaMap[ETAPAS_ORDER[i + 1]] : null;
    return {
      etapa,
      label: ETAPAS_LABELS[etapa],
      count: curr.count,
      valor: curr.valor,
      // Taxa de avanço: quantos do estágio atual estão no próximo
      taxaAvanco: (next && curr.count > 0)
        ? Math.round((next.count / curr.count) * 100)
        : null,
    };
  });

  // ── Origem dos leads (volume + conversão + valor por canal) ───────────────────
  // Mesma semântica da página /origem-leads: visita = registro real na `agenda`,
  // valor = preço realizado. Labels vêm do mapa único em lib/origens.ts.
  const leadsComAgenda = new Set(
    ((agendaLeadIds ?? []) as { lead_id: string | null }[]).map(a => a.lead_id).filter(Boolean) as string[]
  );

  type OrigemAgg = { count: number; quentes: number; agendados: number; vendas: number; valorVendido: number };
  const origemMap: Record<string, OrigemAgg> = {};
  for (const row of (origensRaw ?? []) as any[]) {
    const origem = normalizarOrigem(row.origem);
    const agg = (origemMap[origem] ??= { count: 0, quentes: 0, agendados: 0, vendas: 0, valorVendido: 0 });
    agg.count++;
    if (row.status === "QUENTE") agg.quentes++;
    if (leadsComAgenda.has(row.id)) agg.agendados++;
    if (row.etapa_funil === "VENDIDO") {
      agg.vendas++;
      const v = Array.isArray(row.veiculos) ? row.veiculos[0] : row.veiculos;
      agg.valorVendido += Number(v?.preco_venda_final) || Number(v?.preco_sugerido) || 0;
    }
  }
  const origens = Object.entries(origemMap)
    .map(([key, a]) => ({
      key,
      label: origemLabel(key),
      count: a.count,
      quentes: a.quentes,
      agendados: a.agendados,
      vendas: a.vendas,
      valorVendido: a.valorVendido,
      conversao: a.count > 0 ? Math.round((a.vendas / a.count) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  // Resumo geral pro cabeçalho do card (a história de ROI em 1 linha)
  const origemResumo = {
    totalLeads:   origens.reduce((s, o) => s + o.count, 0),
    totalVendas:  origens.reduce((s, o) => s + o.vendas, 0),
    totalQuentes: origens.reduce((s, o) => s + o.quentes, 0),
    canais:       origens.length,
  };

  // ── Top Veículos por leads (respeita o filtro de período do card) ─────────────
  const veiculoContagem: Record<string, { marca: string; modelo: string; ano: string | null; count: number }> = {};
  for (const row of (veiculosTopRaw ?? []) as any[]) {
    if (!row.veiculo_id) continue;
    const v = row.veiculos;
    if (!v) continue;
    const key = String(row.veiculo_id);
    if (!veiculoContagem[key]) {
      veiculoContagem[key] = { marca: v.marca ?? "", modelo: v.modelo ?? "", ano: v.ano ?? null, count: 0 };
    }
    veiculoContagem[key].count++;
  }
  const topVeiculos = Object.values(veiculoContagem)
    .sort((a, b) => b.count - a.count);

  // ── Lista de leads formatada ──────────────────────────────────────────────────
  const leadsFormatados = (leadsRecentes ?? []).map((l: any) => ({
    id: l.id,
    nome: l.nome,
    wa_id: l.wa_id,
    status: l.status ?? "FRIO",
    etapa_funil: (l.etapa_funil as Etapa) || "NOVO",
    resumo_negociacao: l.resumo_negociacao,
    updated_at: l.updated_at,
    em_risco: l.status === "QUENTE" && new Date(l.updated_at) < limite48h,
    veiculo: Array.isArray(l.veiculos) ? l.veiculos[0] ?? null : (l.veiculos ?? null),
  }));

  return NextResponse.json({
    kpis: {
      emRisco,
      humanAtivos:        humanAtivos        ?? 0,
      leadsHoje:          leadsHoje          ?? 0,
      leadsOntem:         leadsOntem         ?? 0,
      leadsSemana:        leadsSemana        ?? 0,
      leadsMesCount:      leadsMes           ?? 0,
      agendamentosHoje:   agendamentosHoje   ?? 0,
      agendamentosSemana: agendamentosSemana ?? 0,
      agendamentosMes:    agendamentosMes    ?? 0,
      msgsIAHoje:         msgsIAHoje         ?? 0,
      msgsIASemana:       msgsIASemana       ?? 0,
      msgsIAMes:          msgsIAMes          ?? 0,
      followupsEnviados:  followupsEnviados  ?? 0,
      leadsQuente:           leadsQuente           ?? 0,
      leadsSemAtendimento:   leadsSemAtendimento   ?? 0,
    },
    etapas,
    leads: leadsFormatados,
    topVeiculos,
    origens,
    origemResumo,
    periodoTop,
  }, { headers: { "Server-Timing": `rota;dur=${Date.now() - t0}` } });
}
