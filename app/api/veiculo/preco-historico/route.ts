import { NextRequest, NextResponse } from "next/server";
import { requireVehicleOwner } from "@/lib/api-auth";
import { supabaseAdmin } from "@/lib/supabase-admin";

// Histórico de preço do carro (migration 084). Sem a tabela → lista vazia.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id obrigatório" }, { status: 400 });
  const { error: authError } = await requireVehicleOwner(id);
  if (authError) return authError;

  const { data, error } = await supabaseAdmin
    .from("veiculo_preco_historico")
    .select("campo, valor_antigo, valor_novo, autor, alterado_em")
    .eq("veiculo_id", id)
    .order("alterado_em", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ itens: [], disponivel: false });
  return NextResponse.json({ itens: data ?? [], disponivel: true });
}
