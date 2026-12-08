// app/api/dashboard/origens/route.ts
// Análise completa de ORIGEM DOS LEADS — a página /origem-leads.
//
// Diferenças de semântica em relação ao card antigo do dashboard (que foi
// alinhado a este arquivo):
//   • visita  = lead com registro real na tabela `agenda` (o card usava
//               etapa_funil='AGENDADO', que é o estágio ATUAL — quem visitou e
//               comprou sumia da conta de visitas)
//   • valor   = veiculos.preco_venda_final (realizado), caindo pra
//               preco_sugerido só quando a venda não tem valor fechado
//   • janela  = parametrizada (?periodo=), não mais 180 dias fixos
//   • volume  = paginado com .range(), não trunca em 1000 linhas

import { NextRequest, NextResponse } from "next/server";
import { requireAuth, getEffectiveUserId } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { normalizarOrigem, origemLabel } from "@/lib/origens";
import { visitasNoPeriodo } from "@/lib/vitrine-visitas";
import { buscarPaginado } from "@/lib/paginar";
import {
  resolverPeriodo, chaveBucket, bucketsDoPeriodo, delta, partesBRT,
  type PeriodoKey,
} from "@/lib/periodo";

// vitrine_visitas é agregada por DIA BRT — o recorte de leads é por timestamp,
// então a data tem que ser derivada no MESMO fuso, senão "hoje" começa às 21h.
const diaBRT = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);

const TETO_LEADS = 20000;

type LeadRow = {
  id: string;
  origem: string | null;
  status: string | null;
  etapa_funil: string | null;
  created_at: string;
  veiculo_id: string | null;
  veiculos: any;
  mensagens: { created_at: string }[];
};

function veiculoDe(row: { veiculos: any }) {
  return Array.isArray(row.veiculos) ? row.veiculos[0] ?? null : row.veiculos ?? null;
}

/** Valor da venda: preço realizado, com o de tabela como último recurso. */
function valorVenda(v: any): number {
  return Number(v?.preco_venda_final) || Number(v?.preco_sugerido) || 0;
}

type Agg = {
  leads: number; quentes: number; visitas: number; vendas: number; valor: number;
  somaResposta: number; nResposta: number;
  somaAgendar: number; nAgendar: number;
  veiculos: Map<string, number>;
};

const novoAgg = (): Agg => ({
  leads: 0, quentes: 0, visitas: 0, vendas: 0, valor: 0,
  somaResposta: 0, nResposta: 0, somaAgendar: 0, nAgendar: 0, veiculos: new Map(),
});

export async function GET(req: NextRequest) {
  const t0 = Date.now();
  const { user, error: authError } = await requireAuth();
  if (authError) return authError;
  const userId = getEffectiveUserId(user!);

  const sp = req.nextUrl.searchParams;
  const periodo = resolverPeriodo(
    (sp.get("periodo") as PeriodoKey) ?? "mes",
    sp.get("de"),
    sp.get("ate"),
  );

  const iniAnt = periodo.inicioAnterior.toISOString();
  const ini    = periodo.inicio.toISOString();
  const fim    = periodo.fim.toISOString();

  // `vitrine_visitas`: hoje e ontem entram ao lado da soma do período (ver abaixo).
  const hojeBRT = diaBRT(new Date());
  const ontemBRT = diaBRT(new Date(Date.now() - 86400000));

  // Tudo em paralelo: o banco fica longe do servidor e consulta em fila soma.
  const [leads, agendamentos, acessos, acessosAnterior, dHoje, dOntem] = await Promise.all([
    // ── 1. Leads do período + do anterior, cada um com a 1ª resposta do agente ──
    // A resposta vem embutida por lead (índice por lead_id). Buscar em
    // `mensagens` com `leads!inner` varria as mensagens de todas as lojas.
    buscarPaginado<LeadRow>(
      (from, to) => supabaseAdmin.from("leads")
        .select("id, origem, status, etapa_funil, created_at, veiculo_id, veiculos(marca, modelo, ano, preco_sugerido, preco_venda_final), mensagens(created_at)")
        .eq("user_id", userId)
        .gte("created_at", iniAnt)
        .lt("created_at", fim)
        .eq("mensagens.remetente", "agente")
        .gte("mensagens.created_at", ini)
        .lt("mensagens.created_at", fim)
        .order("created_at", { referencedTable: "mensagens", ascending: true })
        .limit(1, { referencedTable: "mensagens" })
        .order("created_at", { ascending: true })
        .range(from, to),
      TETO_LEADS,
      "origens",
    ),
    // ── 2. Agendamentos reais (as visitas de verdade) ─────────────────────────
    // Um agendamento nunca é criado antes do lead, então basta cortar em iniAnt.
    buscarPaginado<{ lead_id: string | null; created_at: string }>(
      (from, to) => supabaseAdmin.from("agenda")
        .select("lead_id, created_at")
        .eq("user_id", userId)
        .not("lead_id", "is", null)
        .gte("created_at", iniAnt)
        .order("created_at", { ascending: true })
        .range(from, to),
      TETO_LEADS,
      "origens",
    ),
    visitasNoPeriodo(userId, diaBRT(periodo.inicio), diaBRT(periodo.fim)),
    visitasNoPeriodo(userId, diaBRT(periodo.inicioAnterior), diaBRT(new Date(periodo.inicio.getTime() - 1))),
    visitasNoPeriodo(userId, hojeBRT, hojeBRT),
    visitasNoPeriodo(userId, ontemBRT, ontemBRT),
  ]);

  const doPeriodo = leads.filter(l => l.created_at >= ini);
  const doAnterior = leads.filter(l => l.created_at < ini);
  const nascimento = new Map(leads.map(l => [l.id, new Date(l.created_at).getTime()]));

  const primeiroAgendamento = new Map<string, number>();
  for (const a of agendamentos) {
    if (!a.lead_id || primeiroAgendamento.has(a.lead_id)) continue;
    primeiroAgendamento.set(a.lead_id, new Date(a.created_at).getTime());
  }

  // ── 3. Primeira resposta do agente por lead (só dos leads do período) ───────
  const primeiraResposta = new Map<string, number>();
  for (const l of doPeriodo) {
    const m = l.mensagens?.[0];
    if (m) primeiraResposta.set(l.id, new Date(m.created_at).getTime());
  }

  // ── 4. Agregação por canal ──────────────────────────────────────────────────
  const atual = new Map<string, Agg>();
  const anterior = new Map<string, Agg>();

  const acumular = (mapa: Map<string, Agg>, l: LeadRow) => {
    const key = normalizarOrigem(l.origem);
    const a = mapa.get(key) ?? novoAgg();
    if (!mapa.has(key)) mapa.set(key, a);

    a.leads++;
    if (l.status === "QUENTE") a.quentes++;

    const tAgenda = primeiroAgendamento.get(l.id);
    if (tAgenda !== undefined) {
      a.visitas++;
      const nasc = nascimento.get(l.id);
      if (nasc !== undefined && tAgenda >= nasc) {
        a.somaAgendar += tAgenda - nasc;
        a.nAgendar++;
      }
    }

    if (l.etapa_funil === "VENDIDO") {
      a.vendas++;
      a.valor += valorVenda(veiculoDe(l));
    }

    const tResp = primeiraResposta.get(l.id);
    const nasc = nascimento.get(l.id);
    if (tResp !== undefined && nasc !== undefined && tResp >= nasc) {
      a.somaResposta += tResp - nasc;
      a.nResposta++;
    }

    const v = veiculoDe(l);
    if (l.veiculo_id && v) {
      const nome = [v.marca, v.modelo, v.ano].filter(Boolean).join(" ").trim();
      if (nome) a.veiculos.set(nome, (a.veiculos.get(nome) ?? 0) + 1);
    }
  };

  for (const l of doPeriodo) acumular(atual, l);
  for (const l of doAnterior) acumular(anterior, l);

  const totalLeads = doPeriodo.length;
  const vazio = novoAgg();

  const canais = [...atual.entries()]
    .map(([key, a]) => {
      const ant = anterior.get(key) ?? vazio;
      return {
        key,
        label: origemLabel(key),
        leads: a.leads,
        quentes: a.quentes,
        visitas: a.visitas,
        vendas: a.vendas,
        valor: a.valor,
        ticketMedio: a.vendas > 0 ? Math.round(a.valor / a.vendas) : 0,
        conversao:  a.leads > 0 ? Math.round((a.vendas  / a.leads) * 100) : 0,
        taxaQuente: a.leads > 0 ? Math.round((a.quentes / a.leads) * 100) : 0,
        taxaVisita: a.leads > 0 ? Math.round((a.visitas / a.leads) * 100) : 0,
        share:  totalLeads > 0 ? Math.round((a.leads / totalLeads) * 100) : 0,
        delta: {
          leads:  delta(a.leads,  ant.leads),
          vendas: delta(a.vendas, ant.vendas),
          valor:  delta(a.valor,  ant.valor),
        },
        // Minutos até a IA responder; horas até o agendamento ser marcado.
        tempoPrimeiraRespostaMin: a.nResposta > 0 ? Math.round(a.somaResposta / a.nResposta / 60000) : null,
        tempoAteAgendarHoras:     a.nAgendar  > 0 ? Math.round(a.somaAgendar  / a.nAgendar  / 3600000) : null,
        topVeiculos: [...a.veiculos.entries()]
          .sort((x, y) => y[1] - x[1]).slice(0, 3)
          .map(([label, leads]) => ({ label, leads })),
      };
    })
    .sort((a, b) => b.leads - a.leads);

  const somar = (m: Map<string, Agg>, campo: "leads" | "quentes" | "visitas" | "vendas" | "valor") =>
    [...m.values()].reduce((s, a) => s + a[campo], 0);

  // Acessos da vitrine (migration 059). Fora do Map de canais de propósito:
  // acesso não é lead, é o degrau ANTES dele — é o que responde se o problema
  // está no anúncio (pouca gente entra) ou na página (entra e não fala).
  // `acessos` é a SOMA do período. Sem hoje/ontem ao lado, o número parece um
  // contador ao vivo: o catálogo pago entregou 748 acessos em 12-13/09, parou, e
  // dias depois o painel ainda mostrava "748" — lido como tráfego chegando agora.
  const resumo = {
    leads:   totalLeads,
    acessos:          acessos.total,
    acessosHoje:      dHoje.total,
    acessosOntem:     dOntem.total,
    acessosCatalogo:  acessos.catalogo,
    acessosPorOrigem: acessos.porOrigem,
    quentes: somar(atual, "quentes"),
    visitas: somar(atual, "visitas"),
    vendas:  somar(atual, "vendas"),
    valor:   somar(atual, "valor"),
    canais:  canais.length,
    conversao: totalLeads > 0 ? Math.round((somar(atual, "vendas") / totalLeads) * 100) : 0,
    delta: {
      leads:   delta(totalLeads,             doAnterior.length),
      quentes: delta(somar(atual, "quentes"), somar(anterior, "quentes")),
      visitas: delta(somar(atual, "visitas"), somar(anterior, "visitas")),
      vendas:  delta(somar(atual, "vendas"),  somar(anterior, "vendas")),
      valor:   delta(somar(atual, "valor"),   somar(anterior, "valor")),
      acessos: delta(acessos.total,             acessosAnterior.total),
    },
  };

  // ── 5. Série temporal por canal (buckets vazios incluídos) ──────────────────
  const porBucket = new Map<string, Record<string, number>>();
  for (const l of doPeriodo) {
    const k = chaveBucket(new Date(l.created_at), periodo.bucket);
    const linha = porBucket.get(k) ?? {};
    if (!porBucket.has(k)) porBucket.set(k, linha);
    const canal = normalizarOrigem(l.origem);
    linha[canal] = (linha[canal] ?? 0) + 1;
  }
  const serie = bucketsDoPeriodo(periodo.inicio, periodo.fim, periodo.bucket).map(k => {
    const linha = porBucket.get(k) ?? {};
    return {
      bucket: k,
      total: Object.values(linha).reduce((s, n) => s + n, 0),
      porCanal: linha,
    };
  });

  // ── 6. Heatmap dia-da-semana × hora (BRT) ───────────────────────────────────
  const heatKey = (dia: number, hora: number) => dia * 24 + hora;
  const heatTotal = new Map<number, number>();
  const heatCanal = new Map<string, Map<number, number>>();
  for (const l of doPeriodo) {
    const p = partesBRT(new Date(l.created_at));
    const k = heatKey(p.dow, p.hora);
    heatTotal.set(k, (heatTotal.get(k) ?? 0) + 1);
    const canal = normalizarOrigem(l.origem);
    const m = heatCanal.get(canal) ?? new Map<number, number>();
    if (!heatCanal.has(canal)) heatCanal.set(canal, m);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  const heatmap = {
    total: [...heatTotal.entries()].map(([k, total]) => ({ dia: Math.floor(k / 24), hora: k % 24, total })),
    porCanal: Object.fromEntries(
      [...heatCanal.entries()].map(([canal, m]) => [
        canal,
        [...m.entries()].map(([k, total]) => ({ dia: Math.floor(k / 24), hora: k % 24, total })),
      ]),
    ),
  };

  return NextResponse.json({
    periodo: {
      key: periodo.key,
      label: periodo.label,
      labelAnterior: periodo.labelAnterior,
      inicio: periodo.inicio.toISOString(),
      fim: periodo.fim.toISOString(),
      bucket: periodo.bucket,
    },
    resumo,
    canais,
    serie,
    heatmap,
    // Sinaliza pra UI quando o recorte encostou no teto e os números podem estar cortados.
    truncado: leads.length >= TETO_LEADS,
  }, { headers: { "Server-Timing": `rota;dur=${Date.now() - t0}` } });
}
