// Busca no estoque DISPONÍVEL da loja para o botão "enviar carro" do Chat.

import { NextRequest, NextResponse } from "next/server";
import { requireLeadOwner, getEffectiveUserId } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { urlVitrine } from "@/lib/repasse";
import { COLUNAS_CARRO_CHAT, fotosDoCarro, nomeDoCarro, textoDoCarro } from "@/lib/chat-envio";

export async function GET(req: NextRequest) {
  const leadId = req.nextUrl.searchParams.get("lead_id") ?? "";
  if (!leadId) return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  const { user, error } = await requireLeadOwner(leadId);
  if (error) return error;
  const userId = getEffectiveUserId(user!);

  const [{ data: carros, error: erroEstoque }, { data: cfg }] = await Promise.all([
    supabaseAdmin.from("veiculos").select(COLUNAS_CARRO_CHAT)
      .eq("user_id", userId).eq("status_venda", "DISPONIVEL")
      .order("marca").order("modelo").limit(500),
    supabaseAdmin.from("config_garage").select("vitrine_slug, dominio_custom")
      .eq("user_id", userId).order("created_at", { ascending: false }).limit(1),
  ]);
  if (erroEstoque) return NextResponse.json({ error: "Não consegui ler o estoque." }, { status: 500 });

  const vitrine = urlVitrine(cfg?.[0]);
  const termos = (req.nextUrl.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const lista = (carros ?? [])
    .filter((v: any) => {
      const alvo = `${nomeDoCarro(v)} ${v.ano ?? ""} ${v.ano_modelo ?? ""}`.toLowerCase();
      return termos.every((t) => alvo.includes(t));
    })
    .slice(0, 30)
    .map((v: any) => ({ id: v.id, nome: nomeDoCarro(v), fotos: fotosDoCarro(v), texto: textoDoCarro(v, vitrine) }));
  return NextResponse.json({ carros: lista });
}
