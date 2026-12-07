"use client";

// Notas internas: tabela própria (`mensagens_internas`), nunca `mensagens`.
// Assim não chegam à IA, ao cliente, às não lidas nem aos follow-ups.
// Sem a migration 081 o hook fica `disponivel: false` e a função some.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Lock, ArrowRightLeft } from "lucide-react";

export type NotaInterna = {
  id: string;
  lead_id: string;
  autor_nome: string | null;
  tipo: "nota" | "transferencia";
  content: string;
  created_at: string;
};

export function useNotasInternas(leadId: string | null) {
  const [notas, setNotas] = useState<NotaInterna[]>([]);
  const [disponivel, setDisponivel] = useState<boolean | null>(null);

  const carregar = useCallback(async () => {
    if (!leadId) return;
    const { data, error } = await supabase
      .from("mensagens_internas")
      .select("id, lead_id, autor_nome, tipo, content, created_at")
      .eq("lead_id", leadId)
      .order("created_at", { ascending: true });
    if (error) { setDisponivel(false); return; }
    setDisponivel(true);
    setNotas((prev) => {
      const nova = (data ?? []) as NotaInterna[];
      if (prev.length === nova.length && prev.every((n, i) => n.id === nova[i].id)) return prev;
      return nova;
    });
  }, [leadId]);

  useEffect(() => {
    setNotas([]);
    carregar();
  }, [carregar]);

  return { notas, disponivel, carregar, adicionar: (n: NotaInterna) => setNotas((prev) => prev.some((x) => x.id === n.id) ? prev : [...prev, n]) };
}

/** Bolha da nota: fundo âmbar tracejado, sempre rotulada. Transferência é linha discreta. */
export function NotaBolha({ nota }: { nota: NotaInterna }) {
  if (nota.tipo === "transferencia") {
    return (
      <div className="flex justify-center">
        <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-gray-100 text-[10px] font-bold text-gray-500">
          <ArrowRightLeft size={11} /> {nota.content}
          <span className="text-gray-400">· {new Date(nota.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "")}</span>
        </span>
      </div>
    );
  }
  return (
    <div className="flex justify-center">
      <div className="max-w-[85%] sm:max-w-[70%] px-4 py-3 rounded-2xl border border-dashed border-amber-400 bg-amber-50 text-amber-900">
        <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-amber-700 mb-1">
          <Lock size={11} /> Nota interna · só a equipe vê
        </div>
        <p className="text-sm leading-relaxed whitespace-pre-wrap">{nota.content}</p>
        <p className="text-[10px] text-amber-700/70 mt-1">
          {nota.autor_nome ?? "Equipe"} · {new Date(nota.created_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "")}
        </p>
      </div>
    </div>
  );
}
