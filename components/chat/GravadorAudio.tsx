"use client";

// Gravação pelo microfone do navegador. O resultado vira um File que segue o
// caminho de anexo da etapa B (prévia + regra do canal). Não envia nada sozinho.
// Formato: o navegador escolhe. Chrome grava WebM, que o WhatsApp NÃO aceita:
// a prévia avisa e o envio é recusado (não há conversão no navegador).

import { useEffect, useRef, useState } from "react";
import { Mic, Square, X } from "lucide-react";

const PREFERIDOS = ["audio/mp4", "audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm"];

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
          const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
          aoTerminar(new File([blob], `audio-${Date.now()}.${ext}`, { type: mime }));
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

  const parar = () => {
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
      <span className="w-2 h-2 rounded-full bg-red-600 animate-pulse" />
      {erro ? (
        <span className="flex-1 text-[11px] font-bold text-red-700">{erro}</span>
      ) : (
        <>
          <Mic size={14} className="text-red-600" />
          <span className="text-[11px] font-black text-red-700 tabular-nums">Gravando {mmss}</span>
          <span className="flex-1" />
          <button type="button" onClick={parar} className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-red-600 text-white text-[10px] font-black uppercase tracking-wider">
            <Square size={10} /> Parar e revisar
          </button>
        </>
      )}
      <button type="button" onClick={cancelar} className="p-1.5 rounded-lg text-gray-500 hover:bg-white" aria-label="Cancelar gravação">
        <X size={14} />
      </button>
    </div>
  );
}
