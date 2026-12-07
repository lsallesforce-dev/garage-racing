// Por qual canal o lead é atendido e quais modelos de retomada a loja tem.

import { NextRequest, NextResponse } from "next/server";
import { requireLeadOwner, getEffectiveUserId } from "@/lib/api-auth";
import { contextoDeEnvio, templatesDaLoja } from "@/lib/chat-canal";
import { modelosDeRetomada } from "@/lib/chat-envio";

export async function GET(req: NextRequest) {
  const leadId = req.nextUrl.searchParams.get("lead_id") ?? "";
  if (!leadId) return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  const { user, error } = await requireLeadOwner(leadId);
  if (error) return error;

  const c = await contextoDeEnvio(leadId, getEffectiveUserId(user!));
  if ("erro" in c) return NextResponse.json({ canal: null, erro: c.erro, modelos: [] });
  const templates = await templatesDaLoja(c);
  return NextResponse.json({
    canal: c.canal,
    modelos: modelosDeRetomada(templates ?? [], c.nomeCliente, c.nomeLoja),
    // A consulta à Meta falhou (diferente de "não tem modelo").
    modelosIndisponiveis: templates === null,
  });
}
