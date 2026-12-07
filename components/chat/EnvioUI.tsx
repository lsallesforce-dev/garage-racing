"use client";

// Peças de envio do Chat: anexo com prévia, carro do estoque, status da
// mensagem e aviso das 24h do WhatsApp da Meta.

import { useEffect, useState } from "react";
import { Check, CheckCheck, FileText, X, Car, AlertCircle } from "lucide-react";
import { regraAnexo, NOME_DO_CANAL, type CanalEnvio, type ModeloRetomada } from "@/lib/chat-envio";
import type { ItemEnvio, Pendente } from "./useEnvio";

export type InfoCanal = {
  canal: CanalEnvio | null;
  modelos: ModeloRetomada[];
  modelosIndisponiveis?: boolean;
};

/** Canal do lead aberto (Avisa e Meta têm regras diferentes). */
export function useInfoCanal(leadId: string | null): InfoCanal {
  const [info, setInfo] = useState<{ leadId: string; dados: InfoCanal } | null>(null);
  useEffect(() => {
    if (!leadId) return;
    let ativo = true;
    fetch(`/api/chat/canal?lead_id=${leadId}`)
      .then((r) => r.ok ? r.json() : null)
      .then((dados) => { if (ativo && dados) setInfo({ leadId, dados }); })
      .catch(() => {});
    return () => { ativo = false; };
  }, [leadId]);
  return info && info.leadId === leadId ? info.dados : { canal: null, modelos: [] };
}

function Janela({ titulo, aoFechar, children }: { titulo: string; aoFechar: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") aoFechar(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aoFechar]);
  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={aoFechar} role="dialog" aria-modal="true" aria-label={titulo}>
      <div className="bg-white w-full sm:max-w-md max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-3xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100">
          <h3 className="text-sm font-black uppercase tracking-tight text-gray-900">{titulo}</h3>
          <button onClick={aoFechar} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500" aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

const botaoEnviar = "w-full py-3 rounded-2xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-black uppercase tracking-widest disabled:opacity-40 disabled:cursor-not-allowed";

/** Foto grande ou em formato que o canal não aceita vira JPEG de até 2048px. */
export async function prepararArquivo(arquivo: File): Promise<File> {
  if (!arquivo.type.startsWith("image/")) return arquivo;
  if (["image/jpeg", "image/png"].includes(arquivo.type) && arquivo.size <= 4 * 1024 * 1024) return arquivo;
  try {
    const bitmap = await createImageBitmap(arquivo);
    const escala = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * escala);
    canvas.height = Math.round(bitmap.height * escala);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    return blob ? new File([blob], arquivo.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : arquivo;
  } catch {
    return arquivo; // formato que o navegador não abre: a regra do canal recusa
  }
}

// Gravação do navegador não traz a duração no cabeçalho: pular pro fim faz o
// player calcular, e aí volta pro começo.
function acharDuracao(e: React.SyntheticEvent<HTMLAudioElement>) {
  const a = e.currentTarget;
  if (Number.isFinite(a.duration) && a.duration > 0) return;
  a.addEventListener("timeupdate", () => { a.currentTime = 0; }, { once: true });
  a.currentTime = 1e7;
}

export function PreviaAnexo({ arquivo, canal, aoFechar, aoEnviar }: {
  arquivo: File;
  canal: CanalEnvio;
  aoFechar: () => void;
  aoEnviar: (item: ItemEnvio) => void;
}) {
  const [legenda, setLegenda] = useState("");
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(arquivo);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [arquivo]);
  const regra = regraAnexo(canal, arquivo.type, arquivo.size);

  const confirmar = () => {
    if (!regra.ok) return;
    aoEnviar({
      corpo: { tipo: "anexo", message: legenda.trim() },
      texto: legenda.trim() || arquivo.name,
      tipo: regra.tipo,
      // URL própria: a da prévia é liberada ao fechar a janela.
      url: URL.createObjectURL(arquivo),
      arquivo,
    });
    aoFechar();
  };

  return (
    <Janela titulo={`Enviar pelo ${NOME_DO_CANAL[canal]}`} aoFechar={aoFechar}>
      <div className="space-y-3">
        {url && arquivo.type.startsWith("image/") && <img src={url} alt="Prévia" className="max-h-64 mx-auto rounded-2xl" />}
        {url && arquivo.type.startsWith("video/") && <video src={url} controls className="max-h-64 mx-auto rounded-2xl" />}
        {url && arquivo.type.startsWith("audio/") && <audio src={url} controls preload="metadata" onLoadedMetadata={acharDuracao} className="w-full" />}
        <div className="flex items-center gap-2 text-xs text-gray-500">
          <FileText size={14} className="flex-shrink-0" />
          <span className="truncate">{arquivo.name}</span>
          <span className="flex-shrink-0">{(arquivo.size / 1024 / 1024).toFixed(1)} MB</span>
        </div>
        {regra.ok ? (
          <>
            <textarea
              value={legenda}
              onChange={(e) => setLegenda(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); confirmar(); } }}
              placeholder="Legenda (opcional)"
              rows={2}
              autoFocus
              className="w-full bg-gray-50 border border-gray-100 rounded-2xl px-4 py-3 text-sm text-gray-900 outline-none resize-none"
            />
            {regra.tipo === "audio" && legenda.trim() && <p className="text-[11px] text-gray-400">O texto vai numa mensagem separada do áudio.</p>}
          </>
        ) : (
          <p className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">{regra.erro}</p>
        )}
        <button onClick={confirmar} disabled={!regra.ok} className={botaoEnviar}>Enviar</button>
      </div>
    </Janela>
  );
}

type CarroDoChat = { id: string; nome: string; fotos: string[]; texto: string };

export function EnviarCarro({ leadId, aoFechar, aoEnviar }: {
  leadId: string;
  aoFechar: () => void;
  aoEnviar: (itens: ItemEnvio[]) => void;
}) {
  const [busca, setBusca] = useState("");
  const [carros, setCarros] = useState<CarroDoChat[] | null>(null);
  const [erro, setErro] = useState("");
  const [escolhido, setEscolhido] = useState<CarroDoChat | null>(null);

  useEffect(() => {
    let ativo = true;
    const t = setTimeout(async () => {
      const res = await fetch(`/api/chat/carro?lead_id=${leadId}&q=${encodeURIComponent(busca)}`).catch(() => null);
      const dados = await res?.json().catch(() => null);
      if (!ativo) return;
      if (!res?.ok || !dados) { setErro(dados?.error ?? "Não consegui buscar o estoque."); setCarros([]); return; }
      setErro("");
      setCarros(dados.carros);
    }, busca ? 300 : 0);
    return () => { ativo = false; clearTimeout(t); };
  }, [busca, leadId]);

  const confirmar = () => {
    if (!escolhido) return;
    aoEnviar([
      ...escolhido.fotos.map((url, indice): ItemEnvio => ({
        corpo: { tipo: "carro_foto", veiculo_id: escolhido.id, indice },
        texto: escolhido.nome, tipo: "foto", url,
      })),
      { corpo: { tipo: "carro_texto", veiculo_id: escolhido.id }, texto: escolhido.texto },
    ]);
    aoFechar();
  };

  return (
    <Janela titulo="Enviar carro do estoque" aoFechar={aoFechar}>
      {escolhido ? (
        <div className="space-y-3">
          {escolhido.fotos.length > 0 ? (
            <div className="grid grid-cols-4 gap-2">
              {escolhido.fotos.map((u) => <img key={u} src={u} alt="" className="aspect-square object-cover rounded-xl" />)}
            </div>
          ) : <p className="text-xs text-amber-700">Sem foto no cadastro: vai só o texto.</p>}
          <p className="px-4 py-3 rounded-2xl bg-slate-900 text-white text-sm whitespace-pre-wrap break-words">{escolhido.texto}</p>
          <div className="flex gap-2">
            <button onClick={() => setEscolhido(null)} className="px-4 py-3 rounded-2xl bg-gray-100 text-gray-500 text-[11px] font-black uppercase tracking-widest">Voltar</button>
            <button onClick={confirmar} className={botaoEnviar}>Enviar</button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar por marca, modelo ou ano..."
            autoFocus
            className="w-full px-3 py-2 bg-gray-50 border border-gray-100 rounded-xl text-sm text-gray-900 outline-none"
          />
          {erro && <p className="text-xs text-red-600 font-bold">{erro}</p>}
          {carros === null ? <p className="text-xs text-gray-400 py-4 text-center">Buscando...</p>
            : carros.length === 0 && !erro ? <p className="text-xs text-gray-400 py-4 text-center">Nenhum carro disponível encontrado.</p>
            : carros.map((c) => (
              <button key={c.id} onClick={() => setEscolhido(c)} className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-gray-50 text-left">
                {c.fotos[0]
                  ? <img src={c.fotos[0]} alt="" className="w-14 h-14 object-cover rounded-lg flex-shrink-0" loading="lazy" />
                  : <span className="w-14 h-14 rounded-lg bg-gray-100 grid place-items-center flex-shrink-0"><Car size={18} className="text-gray-300" /></span>}
                <span className="min-w-0">
                  <span className="block text-xs font-black uppercase text-gray-900 truncate">{c.nome}</span>
                  <span className="block text-[11px] text-gray-500 truncate">{c.texto.split("\n").slice(1).filter((l) => !l.startsWith("Mais fotos")).join(" · ")}</span>
                </span>
              </button>
            ))}
        </div>
      )}
    </Janela>
  );
}

export function StatusMensagem({ status, erro, aoReenviar }: {
  status?: string | null;
  erro?: string | null;
  aoReenviar?: () => void;
}) {
  if (!status) return null;
  if (status === "falhou") {
    return (
      <span className="flex flex-wrap items-center justify-end gap-1 text-[11px] font-bold text-red-600">
        <AlertCircle size={12} /> Não entregue{erro ? `: ${erro}` : ""}
        {aoReenviar && <button onClick={aoReenviar} className="underline uppercase tracking-wider">Tentar de novo</button>}
      </span>
    );
  }
  const rotulo = status === "lida" ? "Lida" : status === "entregue" ? "Entregue" : "Enviada";
  return (
    <span title={rotulo} className={`inline-flex items-center gap-0.5 text-[11px] ${status === "lida" ? "text-blue-500" : "text-gray-400"}`}>
      {status === "enviada" ? <Check size={13} /> : <CheckCheck size={13} />} {rotulo}
    </span>
  );
}

export function BolhaPendente({ p, aoReenviar, aoDescartar }: { p: Pendente; aoReenviar: () => void; aoDescartar: () => void }) {
  const falhou = p.estado === "falhou";
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] sm:max-w-[70%] flex flex-col items-end gap-1">
        {p.url && p.tipo === "foto" && <img src={p.url} alt="" className="max-w-[200px] max-h-[220px] object-cover rounded-2xl opacity-70" />}
        <div className={`px-4 py-3 rounded-2xl rounded-br-sm text-sm leading-relaxed whitespace-pre-wrap break-words ${falhou ? "bg-red-50 border border-red-200 text-red-900" : "bg-slate-900/60 text-white"}`}>
          {p.texto}
        </div>
        {falhou ? (
          <span className="flex flex-wrap items-center justify-end gap-2 px-1 text-[11px] font-bold text-red-600">
            <span className="flex items-center gap-1"><AlertCircle size={12} /> Não enviada{p.erro ? `: ${p.erro}` : ""}</span>
            <button onClick={aoReenviar} className="underline uppercase tracking-wider">Tentar de novo</button>
            <button onClick={aoDescartar} className="underline uppercase tracking-wider text-gray-400">Descartar</button>
          </span>
        ) : (
          <span className="px-1 text-[11px] text-gray-400">Enviando...</span>
        )}
      </div>
    </div>
  );
}

export function AvisoJanela({ info, ocupado, aoEnviarModelo }: {
  info: InfoCanal;
  ocupado: boolean;
  aoEnviarModelo: (m: ModeloRetomada) => void;
}) {
  return (
    <div className="mb-3 px-3 py-2 rounded-xl border bg-amber-50 border-amber-200 text-amber-800 text-[11px] space-y-2">
      <p className="font-bold">O cliente não escreve há mais de 24h. Mensagem livre pelo WhatsApp da Meta não vai chegar.</p>
      {info.modelos.length > 0 ? info.modelos.map((m) => (
        <div key={m.nome} className="flex items-center gap-2">
          <p className="flex-1 min-w-0 italic">“{m.texto}”</p>
          <button
            onClick={() => aoEnviarModelo(m)}
            disabled={ocupado}
            className="flex-shrink-0 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[9px] font-black uppercase tracking-widest disabled:opacity-40"
          >
            Enviar modelo
          </button>
        </div>
      )) : (
        <p>
          {info.modelosIndisponiveis
            ? "Não consegui consultar os modelos da conta agora."
            : "A loja ainda não tem um modelo de retomada aprovado na Meta. Dá para esperar o cliente escrever ou falar com ele por ligação."}
        </p>
      )}
    </div>
  );
}
