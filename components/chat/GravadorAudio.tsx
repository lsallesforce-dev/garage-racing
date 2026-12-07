"use client";

// Gravação pelo microfone do navegador, como no WhatsApp: lixeira ou enviar, sem
// janela de prévia. Só o botão enviar entrega o File; sair da tela descarta.
// Nenhum formato de gravação vai cru pro cliente: o servidor converte pro canal
// (lib/chat-audio.ts).

import { useEffect, useRef, useState } from "react";
import { Mic, Send, Trash2 } from "lucide-react";

const PREFERIDOS = ["audio/mp4;codecs=mp4a.40.2", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

function formatoSuportado(): string | undefined {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return undefined;
  return PREFERIDOS.find((m) => MediaRecorder.isTypeSupported(m));
}

export function suportaGravacao(): boolean {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

export function GravadorAudio({ aoTerminar, aoCancelar }: {
  aoTerminar: (arquivo: File) => void;
  aoCancelar: () => void;
}) {
  const [segundos, setSegundos] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const partesRef = useRef<Blob[]>([]);
  const cancelarRef = useRef(false);
  // O onstop nasce com a gravação: sem a ref, enviaria com o estado daquela hora.
  const aoTerminarRef = useRef(aoTerminar);
  useEffect(() => { aoTerminarRef.current = aoTerminar; });

  useEffect(() => {
    let ativo = true;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!ativo) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const tipo = formatoSuportado();
        const rec = new MediaRecorder(stream, tipo ? { mimeType: tipo } : undefined);
        recorderRef.current = rec;
        rec.ondataavailable = (e) => { if (e.data.size) partesRef.current.push(e.data); };
        rec.onstop = () => {
          streamRef.current?.getTracks().forEach((t) => t.stop());
          if (cancelarRef.current) return;
          const mime = rec.mimeType || tipo || "audio/webm";
          const blob = new Blob(partesRef.current, { type: mime });
          if (!blob.size) { setErro("Nada foi gravado. Tente de novo."); return; }
          // WebM (navegador antigo) sobe rotulado como MP4, que o bucket aceita:
          // o servidor reconhece pelo conteúdo e converte.
          const ogg = mime.includes("ogg");
          aoTerminarRef.current(new File([blob], `audio-${Date.now()}.${ogg ? "ogg" : "m4a"}`, { type: ogg ? "audio/ogg" : "audio/mp4" }));
        };
        rec.start(1000);
      } catch {
        if (ativo) setErro("Não consegui usar o microfone. Confira a permissão do navegador.");
      }
    })();
    return () => {
      ativo = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (recorderRef.current?.state === "recording") {
        cancelarRef.current = true;
        recorderRef.current.stop();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (erro) return;
    const t = setInterval(() => setSegundos((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [erro]);

  const enviar = () => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  };
  const cancelar = () => {
    cancelarRef.current = true;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    aoCancelar();
  };

  const mmss = `${String(Math.floor(segundos / 60)).padStart(2, "0")}:${String(segundos % 60).padStart(2, "0")}`;

  return (
    <div className="mb-2 flex items-center gap-3 px-3 py-2 rounded-2xl bg-red-50 border border-red-200">
      <button type="button" onClick={cancelar} className="p-2 rounded-xl text-gray-500 hover:bg-white hover:text-red-600" aria-label="Descartar gravação" title="Descartar">
        <Trash2 size={16} />
      </button>
      <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse" />
      {erro ? (
        <span className="flex-1 text-[11px] font-bold text-red-700">{erro}</span>
      ) : (
        <>
          <Mic size={14} className="text-red-600" />
          <span className="text-[11px] font-black text-red-700 tabular-nums">Gravando {mmss}</span>
          <span className="flex-1" />
          <button type="button" onClick={enviar} className="p-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white" aria-label="Enviar áudio" title="Enviar">
            <Send size={16} />
          </button>
        </>
      )}
    </div>
  );
}
