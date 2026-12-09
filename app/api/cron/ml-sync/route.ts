// app/api/cron/ml-sync/route.ts
//
// Cron a cada 6h — sincroniza os anúncios do Mercado Livre de TODAS as lojas com ML conectado.
//
// Antes disso a sync só rodava quando alguém abria /marketing/anuncios: a APROVE ficou de
// 25/11 a 09/12 sem sincronizar e o banco mostrava "ativo" em anúncio que o ML já tinha
// pausado por dívida (has_debt). Usa a MESMA trava Redis da aba (ml_sync:<tenant>, 5 min),
// então cron e tela não rodam juntos.
//
// Só LÊ o ML e atualiza `anuncios`/`veiculos`. Anúncio que o ML não respondeu não é fechado
// nem removido (ver lerItensML). Não reativa anúncio e não muda preço.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { getClient } from "@/lib/redis";
import { syncAnunciosML } from "@/lib/mercadolivre-sync";

export const maxDuration = 300;

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (secret) return req.headers.get("authorization") === `Bearer ${secret}`;
  if (process.env.NODE_ENV !== "production") return true;
  return false; // produção sem CRON_SECRET → nega (user-agent é forjável)
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const inicio = Date.now();
  const { data: rows, error } = await supabaseAdmin
    .from("config_garage")
    .select("user_id")
    .not("ml_user_id", "is", null)
    .not("ml_access_token", "is", null)
    .eq("plano_ativo", true);
  if (error) {
    console.error("❌ cron/ml-sync: lista de lojas falhou:", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const tenants = [...new Set((rows ?? []).map(r => r.user_id as string))];
  const resultado: Record<string, unknown>[] = [];

  for (const tenant of tenants) {
    // Perto do limite da função: o que faltar entra na próxima rodada
    if (Date.now() - inicio > 240_000) { resultado.push({ tenant, pulado: "tempo" }); continue; }

    const livre = await getClient().set(`ml_sync:${tenant}`, 1, { nx: true, ex: 300 }).catch(() => "OK");
    if (!livre) { resultado.push({ tenant, pulado: "sync recente" }); continue; }

    try {
      const r = await syncAnunciosML(tenant);
      resultado.push(r ? { tenant, lidos: r.lidos, total: r.total, naoLidos: r.naoLidos, gravados: r.sincronizados } : { tenant, pulado: "sem token válido" });
    } catch (e: any) {
      console.error(`❌ cron/ml-sync ${tenant}:`, e?.message ?? e);
      resultado.push({ tenant, erro: e?.message ?? String(e) });
    }
  }

  console.log("🔄 cron/ml-sync:", JSON.stringify(resultado));
  return NextResponse.json({ ok: true, lojas: tenants.length, resultado });
}
