"use client";

// Fila de envio do Chat. A mensagem fica na tela como "enviando" e, se falhar,
// continua lá (inclusive depois de recarregar) com "tentar de novo".

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { mimeNormalizado, rotuloDoAnexo, type TipoAnexo } from "@/lib/chat-envio";

export type ItemEnvio = {
  /** Corpo de /api/chat/send, sem o lead_id. */
  corpo: Record<string, any>;
  /** O que aparece na bolha enquanto não vira mensagem. */
  texto: string;
  tipo?: TipoAnexo;
  url?: string;
  /** Só em memória: se a página recarregar antes do upload, precisa anexar de novo. */
  arquivo?: File;
};

export type Pendente = ItemEnvio & {
  localId: string;
  leadId: string;
  estado: "enviando" | "falhou";
  erro?: string;
};

const CHAVE = "chat_envios_pendentes";
const SEM_CONFIRMACAO = "Sem confirmação do envio. Confira se o cliente recebeu antes de reenviar.";

class SemConfirmacao extends Error {}

async function subirArquivo(leadId: string, arquivo: File) {
  const mime = mimeNormalizado(arquivo.type);
  const res = await fetch("/api/chat/anexo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lead_id: leadId, mime, tamanho: arquivo.size }),
  });
  const dados = await res.json().catch(() => null);
  if (!res.ok) throw new Error(dados?.error ?? "Não consegui preparar o upload.");

  if (dados.destino === "r2") {
    const put = await fetch(dados.signedUrl, { method: "PUT", headers: { "Content-Type": dados.mime }, body: arquivo });
    if (!put.ok) throw new Error("O upload do vídeo falhou. Tente de novo.");
  } else {
    const { error } = await supabase.storage.from("fotos-clientes")
      .uploadToSignedUrl(dados.ref, dados.token, new Blob([arquivo], { type: dados.mime }), { contentType: dados.mime });
    if (error) {
      // Antes da migration 080 o bucket só aceita imagem.
      throw new Error(/mime type/i.test(error.message)
        ? "O envio de áudio e PDF ainda não foi liberado no banco (migration 080)."
        : `O upload falhou: ${error.message}`);
    }
  }
  return { ref: dados.ref as string, mime: dados.mime as string, nome: arquivo.name, tamanho: arquivo.size };
}

export function useEnvio(aoEnviar: (leadId: string, mensagem: any) => void) {
  const [pendentes, setPendentes] = useState<Pendente[]>([]);
  const [carregado, setCarregado] = useState(false);
  const ref = useRef<Pendente[]>([]);
  ref.current = pendentes;

  useEffect(() => {
    try {
      const salvos: Pendente[] = JSON.parse(localStorage.getItem(CHAVE) ?? "[]");
      // Ficou "enviando" quando a página fechou: não sabemos se saiu.
      setPendentes(salvos.map((p) => p.estado === "enviando" ? { ...p, estado: "falhou", erro: SEM_CONFIRMACAO } : p));
    } catch { /* armazenamento indisponível */ }
    setCarregado(true);
  }, []);

  useEffect(() => {
    if (!carregado) return;
    try {
      localStorage.setItem(CHAVE, JSON.stringify(pendentes.slice(-30).map(({ arquivo: _a, url, ...p }) =>
        ({ ...p, ...(url && !url.startsWith("blob:") ? { url } : {}) }))));
    } catch { /* idem */ }
  }, [pendentes, carregado]);

  const mudar = (localId: string, dados: Partial<Pendente>) =>
    setPendentes((l) => l.map((p) => p.localId === localId ? { ...p, ...dados } : p));

  const despachar = useCallback(async (p: Pendente): Promise<boolean> => {
    mudar(p.localId, { estado: "enviando", erro: undefined });
    try {
      let corpo = p.corpo;
      if (corpo.tipo === "anexo" && !corpo.anexo?.ref) {
        if (!p.arquivo) throw new Error("O arquivo se perdeu ao recarregar a página. Anexe de novo.");
        corpo = { ...corpo, anexo: await subirArquivo(p.leadId, p.arquivo) };
        mudar(p.localId, { corpo });
      }
      const res = await fetch("/api/chat/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...corpo, lead_id: p.leadId }),
      }).catch(() => { throw new SemConfirmacao(); });
      const dados = await res.json().catch(() => null);
      // Sem JSON = a função caiu ou estourou o tempo: pode ter enviado.
      if (!dados) throw new SemConfirmacao();
      if (!res.ok) throw new Error(dados.error ?? "O envio falhou.");
      setPendentes((l) => l.filter((x) => x.localId !== p.localId));
      if (dados.mensagem) aoEnviar(p.leadId, dados.mensagem);
      if (dados.aviso) alert(dados.aviso);
      return true;
    } catch (e) {
      mudar(p.localId, { estado: "falhou", erro: e instanceof SemConfirmacao ? SEM_CONFIRMACAO : (e as Error).message });
      return false;
    }
  }, [aoEnviar]);

  /** Envia em ordem. Se um falhar, os seguintes ficam como não enviados. */
  const enviar = useCallback(async (leadId: string, itens: ItemEnvio[]) => {
    const novos: Pendente[] = itens.map((i) => ({ ...i, leadId, localId: crypto.randomUUID(), estado: "enviando" }));
    setPendentes((l) => [...l, ...novos]);
    for (let i = 0; i < novos.length; i++) {
      if (await despachar(novos[i])) continue;
      const resto = new Set(novos.slice(i + 1).map((n) => n.localId));
      setPendentes((l) => l.map((p) => resto.has(p.localId)
        ? { ...p, estado: "falhou", erro: "a mensagem anterior falhou." } : p));
      return;
    }
  }, [despachar]);

  const tentarDeNovo = useCallback((localId: string) => {
    const p = ref.current.find((x) => x.localId === localId);
    if (p && p.estado === "falhou") despachar(p);
  }, [despachar]);

  const descartar = useCallback((localId: string) => setPendentes((l) => l.filter((p) => p.localId !== localId)), []);

  return { pendentes, enviar, tentarDeNovo, descartar };
}

/** Como reenviar uma mensagem já gravada que o canal não entregou. */
export function itemDeReenvio(m: { content: string; media_url?: string | null; media_tipo?: string | null }): ItemEnvio | null {
  if (!m.media_url) return { corpo: { tipo: "texto", message: m.content }, texto: m.content };
  const ref = m.media_url.match(/^\/api\/chat-media\/(.+\/painel-[\w-]+\.(\w+))$/)?.[1]
    ?? m.media_url.match(/\/(chat\/[\w-]+\/[\w-]+\/[\w-]+\.mp4)$/)?.[1];
  const tipo = m.media_tipo as TipoAnexo | undefined;
  if (!ref || !tipo) return null; // foto de carro: usar "Enviar carro" de novo
  const MIMES: Record<string, string> = {
    jpg: "image/jpeg", png: "image/png", mp4: "video/mp4", mp3: "audio/mpeg", ogg: "audio/ogg",
    m4a: "audio/mp4", aac: "audio/aac", amr: "audio/amr", wav: "audio/wav", pdf: "application/pdf",
  };
  const nome = m.content.startsWith("📄 ") ? m.content.slice(3).trim() : "";
  const legenda = m.content === rotuloDoAnexo(tipo, nome) ? "" : m.content;
  return {
    corpo: { tipo: "anexo", message: legenda, anexo: { ref, mime: MIMES[ref.split(".").pop()!], nome, tamanho: 1 } },
    texto: m.content,
    tipo,
    url: m.media_url,
  };
}
