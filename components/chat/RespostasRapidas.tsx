"use client";

// Respostas rápidas por loja. Digitar "/" no campo abre a lista; escolher INSERE
// no campo (não envia). Variáveis: {nome} (primeiro nome do cliente) e {loja}.
// Dono edita; vendedor só usa (a RLS também barra a escrita).

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Plus, Trash2, X, Save } from "lucide-react";

export type RespostaRapida = { id: string; atalho: string; texto: string };

/** Exemplos iniciais. Onde a loja precisa informar algo, fica [preencher]. */
export const RESPOSTAS_EXEMPLO: { atalho: string; texto: string }[] = [
  { atalho: "endereco", texto: "Nosso endereço é [preencher]. Qualquer dúvida para chegar, é só me chamar." },
  { atalho: "horario", texto: "Atendemos [preencher: dias e horários]. Pode passar aqui sem compromisso." },
  { atalho: "documentos", texto: "Para o financiamento, normalmente pedimos [preencher: lista de documentos]. Assim que você enviar, já adiantamos a análise." },
  { atalho: "pagamento", texto: "Aceitamos [preencher: formas de pagamento]. Para o Pix, a chave é [preencher]." },
  { atalho: "obrigado", texto: "Obrigado pelo contato, {nome}! Qualquer coisa, estou à disposição." },
];

const ordenar = (l: RespostaRapida[]) => [...l].sort((a, b) => a.atalho.localeCompare(b.atalho));

/** Troca {nome} e {loja}. Sem o dado, deixa um marcador para a pessoa preencher. */
export function preencherVariaveis(texto: string, nomeCliente: string | null, nomeLoja: string | null): string {
  const primeiro = (nomeCliente ?? "").trim().split(/\s+/)[0] ?? "";
  return texto
    .replace(/\{nome\}/g, primeiro && !/\d|@/.test(primeiro) ? primeiro : "[nome]")
    .replace(/\{loja\}/g, (nomeLoja ?? "").trim() || "[loja]");
}

export function useRespostasRapidas(tenantId: string | null, isDono: boolean) {
  const [lista, setLista] = useState<RespostaRapida[]>([]);
  // null = ainda carregando; false = migration 081 não aplicada (esconde a função).
  const [disponivel, setDisponivel] = useState<boolean | null>(null);

  const carregar = useCallback(async () => {
    if (!tenantId) return;
    const { data, error } = await supabase
      .from("respostas_rapidas").select("id, atalho, texto").eq("user_id", tenantId);
    if (error) { setDisponivel(false); return; }
    let linhas: RespostaRapida[] = (data ?? []) as RespostaRapida[];
    const chaveSemeado = `rr_semeado:${tenantId}`;
    if (!linhas.length && isDono) {
      let semeado = false;
      try { semeado = localStorage.getItem(chaveSemeado) === "1"; } catch { /* sem storage */ }
      if (!semeado) {
        const { data: novas, error: erroSeed } = await supabase
          .from("respostas_rapidas")
          .insert(RESPOSTAS_EXEMPLO.map((r) => ({ ...r, user_id: tenantId })))
          .select("id, atalho, texto");
        if (!erroSeed && novas) linhas = novas as RespostaRapida[];
        try { localStorage.setItem(chaveSemeado, "1"); } catch { /* idem */ }
      }
    }
    setLista(ordenar(linhas));
    setDisponivel(true);
  }, [tenantId, isDono]);

  useEffect(() => { carregar(); }, [carregar]);
  return { lista, disponivel, recarregar: carregar };
}

/** Lista que abre quando o campo começa com "/". */
export function ListaRespostas({ busca, lista, nomeCliente, nomeLoja, isDono, aoEscolher, aoGerenciar }: {
  busca: string;
  lista: RespostaRapida[];
  nomeCliente: string | null;
  nomeLoja: string | null;
  isDono: boolean;
  aoEscolher: (texto: string) => void;
  aoGerenciar: () => void;
}) {
  const termo = busca.trim().toLowerCase();
  const achadas = lista.filter((r) =>
    !termo || r.atalho.toLowerCase().includes(termo) || r.texto.toLowerCase().includes(termo));
  return (
    <div className="mb-2 rounded-2xl border border-gray-200 bg-white shadow-lg overflow-hidden">
      <div className="max-h-56 overflow-y-auto divide-y divide-gray-100">
        {achadas.length === 0 && (
          <p className="px-4 py-3 text-[11px] text-gray-400 font-medium">Nenhuma resposta com “{busca}”.</p>
        )}
        {achadas.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => aoEscolher(preencherVariaveis(r.texto, nomeCliente, nomeLoja))}
            className="w-full text-left px-4 py-2.5 hover:bg-gray-50"
          >
            <span className="block text-[11px] font-black text-gray-900">/{r.atalho}</span>
            <span className="block text-[11px] text-gray-500 truncate">{r.texto}</span>
          </button>
        ))}
      </div>
      {isDono && (
        <button type="button" onClick={aoGerenciar} className="w-full px-4 py-2 text-[10px] font-black uppercase tracking-widest text-red-600 bg-gray-50 border-t border-gray-100 hover:bg-gray-100">
          Gerenciar respostas rápidas
        </button>
      )}
    </div>
  );
}

const campo = "w-full px-3 py-2 rounded-xl border border-gray-200 text-sm outline-none focus:border-red-400";

/** Tela para o dono criar, editar e apagar. */
export function GerenciarRespostas({ tenantId, lista, recarregar, aoFechar }: {
  tenantId: string;
  lista: RespostaRapida[];
  recarregar: () => Promise<void>;
  aoFechar: () => void;
}) {
  const [editando, setEditando] = useState<Partial<RespostaRapida> | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") aoFechar(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aoFechar]);

  const salvar = async () => {
    if (!editando) return;
    const atalho = (editando.atalho ?? "").replace(/^\//, "").trim().toLowerCase().replace(/\s+/g, "-");
    const texto = (editando.texto ?? "").trim();
    if (!atalho || !texto) { setErro("Preencha o atalho e o texto."); return; }
    setSalvando(true);
    setErro(null);
    const agora = new Date().toISOString();
    const res = editando.id
      ? await supabase.from("respostas_rapidas").update({ atalho, texto, updated_at: agora }).eq("id", editando.id)
      : await supabase.from("respostas_rapidas").insert({ atalho, texto, user_id: tenantId });
    setSalvando(false);
    if (res.error) { setErro(res.error.message); return; }
    setEditando(null);
    await recarregar();
  };

  const apagar = async (r: RespostaRapida) => {
    if (!confirm(`Apagar a resposta /${r.atalho}?`)) return;
    const { error } = await supabase.from("respostas_rapidas").delete().eq("id", r.id);
    if (error) { setErro(error.message); return; }
    await recarregar();
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={aoFechar} role="dialog" aria-modal="true" aria-label="Respostas rápidas">
      <div className="bg-white w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100">
          <h3 className="text-sm font-black uppercase tracking-tight text-gray-900">Respostas rápidas</h3>
          <button onClick={aoFechar} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500" aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="p-5 overflow-y-auto space-y-4">
          <p className="text-[11px] text-gray-500">
            Digite <b>/</b> no chat e escolha. Variáveis: <code>{"{nome}"}</code> (primeiro nome do cliente) e <code>{"{loja}"}</code>.
            Vendedores usam, mas não editam.
          </p>
          {erro && <p className="text-[11px] font-bold text-red-600">{erro}</p>}

          {editando ? (
            <div className="space-y-2 p-3 rounded-2xl bg-gray-50 border border-gray-100">
              <input className={campo} placeholder="atalho (ex.: endereco)" maxLength={40} value={editando.atalho ?? ""} onChange={(e) => setEditando({ ...editando, atalho: e.target.value })} />
              <textarea className={campo} rows={4} maxLength={1000} placeholder="Texto da resposta" value={editando.texto ?? ""} onChange={(e) => setEditando({ ...editando, texto: e.target.value })} />
              <div className="flex gap-2">
                <button onClick={salvar} disabled={salvando} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 text-white text-[11px] font-black uppercase tracking-wider disabled:opacity-40"><Save size={13} /> Salvar</button>
                <button onClick={() => { setEditando(null); setErro(null); }} className="px-4 py-2 rounded-xl bg-gray-100 text-gray-600 text-[11px] font-black uppercase tracking-wider">Cancelar</button>
              </div>
            </div>
          ) : (
            <button onClick={() => setEditando({ atalho: "", texto: "" })} className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-[11px] font-black uppercase tracking-wider"><Plus size={13} /> Nova resposta</button>
          )}

          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-2xl">
            {lista.length === 0 && <li className="px-4 py-3 text-[11px] text-gray-400">Nenhuma resposta cadastrada.</li>}
            {lista.map((r) => (
              <li key={r.id} className="px-4 py-3 flex items-start gap-3">
                <button className="flex-1 min-w-0 text-left" onClick={() => { setEditando(r); setErro(null); }}>
                  <span className="block text-[12px] font-black text-gray-900">/{r.atalho}</span>
                  <span className="block text-[11px] text-gray-500 whitespace-pre-wrap">{r.texto}</span>
                </button>
                <button onClick={() => apagar(r)} className="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50" aria-label={`Apagar /${r.atalho}`}><Trash2 size={14} /></button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
