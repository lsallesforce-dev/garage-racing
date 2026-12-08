"use client";

// Etapa do funil no cabeçalho da conversa. Funciona sem a migration 082
// (só as 5 etapas do sistema).

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { carregarFunil, etapaDoLead, type Etapa } from "@/lib/funil";
import { Kanban } from "lucide-react";

type Estado = { leadId: string; etapas: Etapa[]; valor: string };

/** `gatilho`: muda quando o lead muda no servidor (ex.: a IA avançou a etapa). */
export function useEtapaLead(leadId: string | null, tenantId: string | null, gatilho?: string | null) {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    if (!leadId || !tenantId) return;
    let ativo = true;
    (async () => {
      const funil = await carregarFunil(supabase, tenantId);
      const colunas: string = funil.disponivel ? "etapa_funil, etapa_custom_id" : "etapa_funil";
      const { data } = await supabase.from("leads").select(colunas).eq("id", leadId).maybeSingle();
      if (!ativo || !data) return;
      const lead = data as unknown as { etapa_funil: string | null; etapa_custom_id?: string | null };
      setEstado({ leadId, etapas: funil.etapas, valor: etapaDoLead(lead, funil.etapas) });
    })();
    return () => { ativo = false; };
  }, [leadId, tenantId, gatilho, recarga]);

  const mudar = useCallback(async (valor: string) => {
    if (!leadId) return;
    setEstado((e) => (e && e.leadId === leadId ? { ...e, valor } : e));
    const res = await fetch(`/api/leads/${leadId}/etapa`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ etapa: valor }),
    }).catch(() => null);
    if (!res?.ok) {
      alert("Não consegui mudar a etapa. Tente de novo.");
      setRecarga((n) => n + 1);
    }
  }, [leadId]);

  // Ignora o estado do lead anterior enquanto o novo carrega.
  const atual = estado && estado.leadId === leadId ? estado : null;
  return {
    etapas: atual?.etapas ?? [],
    valor: atual?.valor ?? null,
    nome: atual?.etapas.find((e) => e.valor === atual.valor)?.nome ?? null,
    mudar,
  };
}

export function SeletorEtapa({ etapa }: { etapa: ReturnType<typeof useEtapaLead> }) {
  if (!etapa.valor) return null;
  return (
    <label className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full border border-gray-200 text-gray-600 hover:border-gray-400" title="Etapa do funil">
      <Kanban size={9} />
      <select
        value={etapa.valor}
        onChange={(e) => etapa.mudar(e.target.value)}
        aria-label="Etapa do funil"
        className="bg-transparent text-[9px] font-black uppercase tracking-widest cursor-pointer focus:outline-none max-w-[140px]"
      >
        {etapa.etapas
          .filter((e) => !e.oculta || e.valor === etapa.valor)
          .map((e) => <option key={e.valor} value={e.valor}>{e.nome}</option>)}
      </select>
    </label>
  );
}
