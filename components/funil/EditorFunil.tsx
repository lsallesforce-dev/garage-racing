"use client";

// Editor do funil (só o dono). Grava direto com o cliente Supabase (RLS da 082).

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import { ROTULO_PADRAO, type Etapa } from "@/lib/funil";
import { X, ChevronUp, ChevronDown, Trash2, Eye, EyeOff, Plus, Loader2 } from "lucide-react";

type Props = {
  tenantId: string;
  etapas: Etapa[];
  disponivel: boolean;
  aoMudar: () => Promise<void> | void;
  aoFechar: () => void;
};

export function EditorFunil({ tenantId, etapas, disponivel, aoMudar, aoFechar }: Props) {
  const [nova, setNova] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  async function executar(acao: () => Promise<string | null>) {
    setOcupado(true);
    setAviso(null);
    const erro = await acao();
    await aoMudar();
    setAviso(erro);
    setOcupado(false);
  }

  // Grava a lista inteira: a posição na lista vira `ordem`.
  async function gravar(lista: Etapa[]): Promise<string | null> {
    const linhas = lista.map((e, i) => ({ e, ordem: i * 10 }));
    const sistema = linhas
      .filter(({ e }) => e.chave)
      .map(({ e, ordem }) => ({ user_id: tenantId, chave: e.chave, nome: e.nome, ordem, oculta: e.oculta }));
    const respostas = await Promise.all([
      supabase.from("funil_etapas").upsert(sistema, { onConflict: "user_id,chave" }),
      ...linhas
        .filter(({ e }) => !e.chave)
        .map(({ e, ordem }) => supabase.from("funil_etapas").update({ nome: e.nome, ordem }).eq("id", e.id!)),
    ]);
    return respostas.some((r) => r.error) ? "Não consegui salvar. Tente de novo." : null;
  }

  function renomear(etapa: Etapa, texto: string) {
    const nome = texto.trim() || (etapa.chave ? ROTULO_PADRAO[etapa.chave] : etapa.nome);
    if (nome === etapa.nome) return;
    executar(() => gravar(etapas.map((e) => (e.valor === etapa.valor ? { ...e, nome } : e))));
  }

  function moverEtapa(i: number, passo: -1 | 1) {
    const lista = [...etapas];
    [lista[i], lista[i + passo]] = [lista[i + passo], lista[i]];
    executar(() => gravar(lista));
  }

  function alternarOculta(etapa: Etapa) {
    executar(() => gravar(etapas.map((e) => (e.valor === etapa.valor ? { ...e, oculta: !e.oculta } : e))));
  }

  function criar() {
    const nome = nova.trim();
    if (!nome) return;
    executar(async () => {
      // Grava a ordem atual antes, pra etapa nova ir mesmo pro fim.
      const erroOrdem = await gravar(etapas);
      if (erroOrdem) return erroOrdem;
      const { error } = await supabase
        .from("funil_etapas")
        .insert({ user_id: tenantId, nome, ordem: etapas.length * 10 });
      if (error) return "Não consegui criar a etapa.";
      setNova("");
      return null;
    });
  }

  function excluir(etapa: Etapa) {
    executar(async () => {
      const { count, error: erroContagem } = await supabase
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("etapa_custom_id", etapa.id!);
      if (erroContagem) return "Não consegui conferir se a etapa está vazia.";
      if (count) return `"${etapa.nome}" tem ${count} lead(s). Mova para outra etapa antes de excluir.`;
      const { error } = await supabase.from("funil_etapas").delete().eq("id", etapa.id!);
      return error ? "Não consegui excluir. Confira se a etapa está vazia." : null;
    });
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={aoFechar}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-black uppercase tracking-tight text-gray-900 flex items-center gap-2">
            Editar funil {ocupado && <Loader2 size={13} className="animate-spin text-gray-400" />}
          </h3>
          <button onClick={aoFechar} className="text-gray-300 hover:text-gray-600" aria-label="Fechar"><X size={18} /></button>
        </div>

        {!disponivel ? (
          <p className="text-sm text-gray-600">A edição do funil ainda não foi ativada nesta conta.</p>
        ) : (
          <>
            <ul className="space-y-2">
              {etapas.map((e, i) => (
                <li key={e.valor} className="flex items-center gap-1.5">
                  <div className="flex flex-col">
                    <button disabled={ocupado || i === 0} onClick={() => moverEtapa(i, -1)} className="text-gray-400 hover:text-gray-900 disabled:opacity-20" aria-label="Subir"><ChevronUp size={13} /></button>
                    <button disabled={ocupado || i === etapas.length - 1} onClick={() => moverEtapa(i, 1)} className="text-gray-400 hover:text-gray-900 disabled:opacity-20" aria-label="Descer"><ChevronDown size={13} /></button>
                  </div>
                  <input
                    key={`${e.valor}:${e.nome}`}
                    defaultValue={e.nome}
                    maxLength={30}
                    disabled={ocupado}
                    onBlur={(ev) => renomear(e, ev.target.value)}
                    onKeyDown={(ev) => { if (ev.key === "Enter") ev.currentTarget.blur(); }}
                    className={`flex-1 min-w-0 text-sm bg-gray-50 rounded-lg px-3 py-2 border border-gray-100 focus:outline-none focus:border-red-300 ${e.oculta ? "text-gray-400 line-through" : "text-gray-800"}`}
                  />
                  {e.chave ? (
                    <button
                      disabled={ocupado || e.chave === "NOVO"}
                      onClick={() => alternarOculta(e)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 disabled:opacity-20"
                      title={e.chave === "NOVO" ? "Todo lead novo entra aqui" : e.oculta ? "Mostrar no Kanban" : "Ocultar no Kanban"}
                    >
                      {e.oculta ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  ) : (
                    <button disabled={ocupado} onClick={() => excluir(e)} className="w-8 h-8 flex items-center justify-center rounded-lg text-red-400 hover:bg-red-50" title="Excluir etapa">
                      <Trash2 size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>

            <div className="flex gap-2 mt-4">
              <input
                value={nova}
                maxLength={30}
                onChange={(e) => setNova(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") criar(); }}
                placeholder="Nova etapa"
                className="flex-1 min-w-0 text-sm text-gray-800 bg-gray-50 rounded-lg px-3 py-2 border border-gray-100 focus:outline-none focus:border-red-300"
              />
              <button disabled={ocupado || !nova.trim()} onClick={criar} className="flex items-center gap-1 px-3 py-2 rounded-lg text-[11px] font-black uppercase tracking-widest bg-gray-900 text-white disabled:opacity-30">
                <Plus size={12} /> Criar
              </button>
            </div>

            {aviso && <p className="mt-3 text-xs text-red-600">{aviso}</p>}

            <p className="mt-4 text-[11px] text-gray-500 leading-relaxed">
              As cinco etapas originais não podem ser excluídas, só renomeadas ou ocultadas. A IA e os relatórios
              usam apenas elas: um lead numa etapa criada por você continua contando na última etapa original em que esteve.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
