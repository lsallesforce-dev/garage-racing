"use client";

// Transferir a conversa para um vendedor da loja (só o dono vê o botão).
// O servidor muda leads.vendedor_id, grava a nota automática e avisa o vendedor.

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { X } from "lucide-react";
import type { NotaInterna } from "@/components/chat/NotasInternas";

type Vendedor = { id: string; nome: string | null };

export function TransferirConversa({ tenantId, leadId, vendedorAtualId, aoFechar, aoTransferir }: {
  tenantId: string;
  leadId: string;
  vendedorAtualId: string | null;
  aoFechar: () => void;
  aoTransferir: (vendedor: Vendedor, nota: NotaInterna | null) => void;
}) {
  const [vendedores, setVendedores] = useState<Vendedor[] | null>(null);
  const [enviando, setEnviando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    supabase.from("vendedores").select("id, nome").eq("user_id", tenantId).order("nome")
      .then(({ data }) => { if (ativo) setVendedores((data ?? []) as Vendedor[]); });
    return () => { ativo = false; };
  }, [tenantId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") aoFechar(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aoFechar]);

  const transferir = async (v: Vendedor) => {
    setEnviando(v.id);
    setErro(null);
    try {
      const res = await fetch("/api/chat/transferir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lead_id: leadId, vendedor_id: v.id }),
      });
      const dados = await res.json().catch(() => null);
      if (!res.ok || !dados?.success) throw new Error(dados?.error ?? "Não consegui transferir.");
      aoTransferir(v, dados.nota ?? null);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setEnviando(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={aoFechar} role="dialog" aria-modal="true" aria-label="Transferir conversa">
      <div className="bg-white w-full sm:max-w-sm max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100">
          <h3 className="text-sm font-black uppercase tracking-tight text-gray-900">Transferir conversa</h3>
          <button onClick={aoFechar} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500" aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-2 overflow-y-auto">
          {erro && <p className="text-[11px] font-bold text-red-600">{erro}</p>}
          {vendedores === null && <p className="text-[11px] text-gray-400">Carregando vendedores…</p>}
          {vendedores?.length === 0 && <p className="text-[11px] text-gray-500">Nenhum vendedor cadastrado na loja.</p>}
          {vendedores?.map((v) => {
            const atual = v.id === vendedorAtualId;
            return (
              <button
                key={v.id}
                disabled={atual || enviando !== null}
                onClick={() => transferir(v)}
                className="w-full text-left px-4 py-3 rounded-2xl border border-gray-100 hover:border-red-300 hover:bg-red-50 disabled:opacity-50 disabled:hover:bg-white disabled:hover:border-gray-100"
              >
                <span className="text-sm font-bold text-gray-900">{v.nome ?? "Vendedor"}</span>
                <span className="block text-[10px] text-gray-400">
                  {atual ? "já está com ele" : enviando === v.id ? "transferindo…" : "transferir para cá"}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
