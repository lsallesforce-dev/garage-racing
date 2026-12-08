// app/api/dashboard/origens/roi/route.ts
// Gasto de mídia (Meta Ads) do recorte da tela /origem-leads. Rota separada
// porque depende da API da Meta: o resto da tela aparece sem esperar por ela.
// Leads e vendas do canal Meta a própria tela já tem; custo por lead sai lá.

import { NextRequest, NextResponse } from "next/server";
import { requireAuth, getEffectiveUserId } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { buscarGastoConta } from "@/lib/meta-ads";
import { resolverPeriodo, type PeriodoKey } from "@/lib/periodo";

const diaBRT = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);

export async function GET(req: NextRequest) {
  const { user, error: authError } = await requireAuth();
  if (authError) return authError;
  const userId = getEffectiveUserId(user!);

  const sp = req.nextUrl.searchParams;
  const periodo = resolverPeriodo(
    (sp.get("periodo") as PeriodoKey) ?? "mes",
    sp.get("de"),
    sp.get("ate"),
  );

  // Gasto = insights da CONTA de anúncios no recorte (o que a Meta cobrou no
  // período, de todas as campanhas). Antes somava o gasto lifetime só das
  // campanhas CRIADAS no recorte: em dez/2026 a APROVE mostrava R$ 128 contra
  // ~R$ 1.200 reais, porque Strada/Master (criadas em nov) ficavam de fora e os
  // leads delas entravam no denominador → "R$ 1 por lead". Se a Meta falhar,
  // cai na aproximação antiga e a UI avisa.
  const [{ data: cfgRows }, { data: camps }, { data: paginas }] = await Promise.all([
    supabaseAdmin.from("config_garage").select("meta_ads_token")
      .eq("user_id", userId).order("created_at", { ascending: false }).limit(1),
    supabaseAdmin.from("meta_campanhas").select("gasto_total, impressoes")
      .eq("user_id", userId)
      .gte("created_at", periodo.inicio.toISOString())
      .lt("created_at", periodo.fim.toISOString()),
    supabaseAdmin.from("meta_paginas").select("ad_account_id").eq("user_id", userId),
  ]);

  const token = cfgRows?.[0]?.meta_ads_token;
  if (!token) {
    return NextResponse.json({ disponivel: false, motivo: "sem_token", gasto: 0, campanhas: 0, impressoes: 0 });
  }

  const contas = [...new Set((paginas ?? []).map((p: any) => p.ad_account_id).filter(Boolean))] as string[];
  const desde = diaBRT(periodo.inicio), ate = diaBRT(new Date(periodo.fim.getTime() - 1));
  const gastos = await Promise.all(contas.map(c => buscarGastoConta(c, token, desde, ate)));
  const gastoConta = contas.length && gastos.every(g => g != null) ? gastos.reduce<number>((a, g) => a + (g ?? 0), 0) : null;
  const gasto = Math.round((gastoConta ?? (camps ?? []).reduce((s, c: any) => s + (Number(c.gasto_total) || 0), 0)) * 100) / 100;
  const campanhas = camps?.length ?? 0;

  return NextResponse.json(gasto > 0
    ? {
        disponivel: true, gasto, aproximado: gastoConta == null, campanhas,
        impressoes: (camps ?? []).reduce((s, c: any) => s + (Number(c.impressoes) || 0), 0),
      }
    : { disponivel: false, motivo: "sem_gasto_sincronizado", gasto: 0, campanhas, impressoes: 0 });
}
