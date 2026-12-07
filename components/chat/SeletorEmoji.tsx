"use client";

// Seletor leve: lista fixa dos emojis mais usados numa conversa de loja.
// Sem biblioteca. O emoji entra no campo; não envia nada.

import { useEffect, useRef, useState } from "react";
import { Smile } from "lucide-react";

const EMOJIS = [
  "😀", "😁", "😂", "🤣", "😊", "😍", "😘", "😎", "🤔", "😅",
  "😉", "🙂", "🙏", "👍", "👎", "👏", "🙌", "💪", "👌", "🤝",
  "👋", "✌️", "🤞", "👀", "🔥", "✨", "🎉", "🚗", "🏍️", "🚙",
  "🔑", "📄", "📍", "📞", "💰", "💳", "💵", "🏦", "📸", "🎥",
  "✅", "❌", "⏰", "📅", "🕐", "❤️", "💚", "💬", "📲", "🤗",
  "😢", "😡", "🙄", "😬", "🥳", "💯", "⚠️", "🛡️", "⭐", "🎯",
];

export function SeletorEmoji({ aoEscolher }: { aoEscolher: (emoji: string) => void }) {
  const [aberto, setAberto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setAberto(false); };
    document.addEventListener("mousedown", fora);
    return () => document.removeEventListener("mousedown", fora);
  }, [aberto]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setAberto((v) => !v)}
        className="w-8 h-8 rounded-xl flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-700"
        title="Emoji"
        aria-label="Inserir emoji"
        aria-expanded={aberto}
      >
        <Smile size={16} />
      </button>
      {aberto && (
        <div className="absolute bottom-10 left-0 z-20 w-64 p-2 bg-white rounded-2xl shadow-xl border border-gray-100 grid grid-cols-8 gap-0.5">
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => { aoEscolher(e); setAberto(false); }}
              className="h-7 w-7 rounded-lg text-base hover:bg-gray-100"
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
