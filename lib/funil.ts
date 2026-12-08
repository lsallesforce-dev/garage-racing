// Funil por loja (migration 082). As etapas do sistema são o que vai gravado em
// leads.etapa_funil; a loja só troca rótulo/ordem/visibilidade. Etapa criada
// pela loja fica em leads.etapa_custom_id e não muda IA, crons nem relatórios.

import type { SupabaseClient } from "@supabase/supabase-js";

export const ETAPAS_SISTEMA = ["NOVO", "INTERESSADO", "AGENDADO", "VENDIDO", "PERDIDO"] as const;
export type EtapaSistema = (typeof ETAPAS_SISTEMA)[number];

export const ROTULO_PADRAO: Record<EtapaSistema, string> = {
  NOVO: "Novo", INTERESSADO: "Interessado", AGENDADO: "Agendado", VENDIDO: "Vendido", PERDIDO: "Perdido",
};

export type LinhaFunil = { id: string; chave: string | null; nome: string; ordem: number; oculta: boolean };

export type Etapa = {
  /** Valor usado na tela e no PATCH: a chave do sistema ou o uuid da etapa da loja. */
  valor: string;
  /** uuid da linha em funil_etapas (null = etapa do sistema nunca editada). */
  id: string | null;
  chave: EtapaSistema | null;
  nome: string;
  oculta: boolean;
};

export const ehEtapaSistema = (v: unknown): v is EtapaSistema =>
  (ETAPAS_SISTEMA as readonly unknown[]).includes(v);

/** Junta as etapas do sistema com os ajustes da loja. Sem linhas = funil padrão. */
export function montarEtapas(linhas: LinhaFunil[]): Etapa[] {
  const doSistema = ETAPAS_SISTEMA.map((chave, i) => {
    const l = linhas.find((x) => x.chave === chave);
    return {
      valor: chave as string, id: l?.id ?? null, chave: chave as EtapaSistema,
      nome: l?.nome || ROTULO_PADRAO[chave],
      oculta: chave !== "NOVO" && !!l?.oculta,
      ordem: l?.ordem ?? i * 10,
    };
  });
  const daLoja = linhas
    .filter((l) => !l.chave)
    .map((l) => ({ valor: l.id, id: l.id, chave: null, nome: l.nome, oculta: false, ordem: l.ordem }));
  return [...doSistema, ...daLoja]
    .sort((a, b) => a.ordem - b.ordem)
    .map(({ ordem: _ordem, ...e }) => e);
}

/** Em qual etapa o lead aparece. */
export function etapaDoLead(
  lead: { etapa_funil?: string | null; etapa_custom_id?: string | null },
  etapas: Etapa[],
): string {
  if (lead.etapa_custom_id && etapas.some((e) => e.valor === lead.etapa_custom_id)) return lead.etapa_custom_id;
  return ehEtapaSistema(lead.etapa_funil) ? lead.etapa_funil : "NOVO";
}

/** `disponivel: false` = migration 082 não aplicada (ou leitura falhou): funil padrão. */
export async function carregarFunil(db: SupabaseClient, tenantId: string) {
  const { data, error } = await db
    .from("funil_etapas")
    .select("id, chave, nome, ordem, oculta")
    .eq("user_id", tenantId)
    .order("created_at", { ascending: true });
  return { etapas: montarEtapas(error ? [] : ((data ?? []) as LinhaFunil[])), disponivel: !error };
}
