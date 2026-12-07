"use client";

/**
 * Não lidas e avisos de mensagem nova, valendo em qualquer tela do painel.
 * Sem a migration 079 a consulta falha e nada aparece (`disponivel: false`).
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { type NaoLida, totalEmHumano, tituloComTotal, novasParaAvisar, nomeCurto, urlDaConversa } from "@/lib/chat-avisos";
import {
  desinscreverPush, inscreverPush, liberarSom, mostrarAviso, suportaNotificacao, tocarSom,
} from "@/lib/push-client";

const CHAVE_MUDO = "autozap_chat_mudo";
const CHAVE_AVISOS = "autozap_chat_avisos"; // id de quem ligou os avisos neste aparelho

interface NaoLidasValue {
  disponivel: boolean;
  porLead: Map<string, NaoLida>;
  total: number;
  marcarLida: (leadId: string) => void;
  /** Conversa que está na frente do usuário (não toca por ela). */
  definirAberta: (leadId: string | null) => void;
  mudo: boolean;
  alternarSom: () => void;
  avisos: "ligados" | "desligados" | "bloqueados" | "sem-suporte";
  alternarAvisos: () => void;
}

const Contexto = createContext<NaoLidasValue>({
  disponivel: false, porLead: new Map(), total: 0, marcarLida: () => {}, definirAberta: () => {},
  mudo: false, alternarSom: () => {}, avisos: "sem-suporte", alternarAvisos: () => {},
});

export const useNaoLidas = () => useContext(Contexto);

function ler(chave: string): string | null {
  try { return localStorage.getItem(chave); } catch { return null; }
}
function gravar(chave: string, valor: string | null) {
  try {
    if (valor === null) localStorage.removeItem(chave);
    else localStorage.setItem(chave, valor);
  } catch { /* modo privado */ }
}

export function NaoLidasProvider({
  tenantId, isVendedor, children,
}: { tenantId: string; isVendedor: boolean; children: React.ReactNode }) {
  const [disponivel, setDisponivel] = useState(false);
  const [porLead, setPorLead] = useState<Map<string, NaoLida>>(new Map());
  const [mudo, setMudo] = useState(false);
  const [avisos, setAvisos] = useState<NaoLidasValue["avisos"]>("sem-suporte");
  const vistos = useRef<Map<string, string> | null>(null);
  const aberta = useRef<string | null>(null);
  const mudoRef = useRef(false);
  const avisosRef = useRef(false);
  const falhouEm = useRef(0);

  useEffect(() => { mudoRef.current = mudo; }, [mudo]);
  useEffect(() => { avisosRef.current = avisos === "ligados"; }, [avisos]);

  useEffect(() => {
    setMudo(ler(CHAVE_MUDO) === "1");
    window.addEventListener("pointerdown", liberarSom);
    window.addEventListener("keydown", liberarSom);
    (async () => {
      if (!suportaNotificacao()) return;
      if (Notification.permission === "denied") { setAvisos("bloqueados"); return; }
      const { data: { session } } = await supabase.auth.getSession();
      const ligou = !!session && ler(CHAVE_AVISOS) === session.user.id && Notification.permission === "granted";
      setAvisos(ligou ? "ligados" : "desligados");
      if (ligou) void inscreverPush(); // mantém a inscrição do aparelho em dia
    })();
    return () => {
      window.removeEventListener("pointerdown", liberarSom);
      window.removeEventListener("keydown", liberarSom);
    };
  }, []);

  const atualizar = useCallback(async () => {
    if (!tenantId) return;
    // Sem a migration, não insiste a cada 20s.
    if (falhouEm.current && Date.now() - falhouEm.current < 5 * 60_000) return;
    const { data, error } = await supabase.rpc("chat_nao_lidas", { p_tenant: tenantId });
    if (error) {
      if (error.code === "PGRST202") falhouEm.current = Date.now();
      return;
    }
    falhouEm.current = 0;
    const linhas = (data ?? []) as NaoLida[];
    setDisponivel(true);
    setPorLead(new Map(linhas.map((l) => [l.lead_id, l])));

    const naTela = document.visibilityState === "visible" && document.hasFocus() ? aberta.current : null;
    const r = novasParaAvisar(linhas, vistos.current, { isVendedor, abertaNaTela: naTela, agora: Date.now() });
    vistos.current = r.vistos;
    // Várias abas abertas: só a primeira que perceber toca.
    const minhas = r.avisar.filter((l) => {
      const chave = `autozap_aviso_${l.lead_id}`;
      if (ler(chave) === l.ultima) return false;
      gravar(chave, l.ultima);
      return true;
    });
    if (!minhas.length) return;
    if (!mudoRef.current) tocarSom();
    if (avisosRef.current) {
      for (const l of minhas.slice(0, 3)) {
        void mostrarAviso(nomeCurto(l.nome), "nova mensagem", `lead-${l.lead_id}`, urlDaConversa(l.wa_id));
      }
    }
  }, [tenantId, isVendedor]);

  useEffect(() => {
    if (!tenantId) return;
    vistos.current = null;
    void atualizar();
    let espera: ReturnType<typeof setTimeout> | undefined;
    const canal = supabase
      .channel(`nao-lidas-${tenantId}-${Date.now()}`) // nome único: remontar não reaproveita canal já assinado
      .on("postgres_changes", { event: "*", schema: "public", table: "leads", filter: `user_id=eq.${tenantId}` }, () => {
        clearTimeout(espera);
        espera = setTimeout(() => void atualizar(), 1500);
      })
      .subscribe();
    // Roda com a aba escondida também: é quando o aviso importa.
    const poll = setInterval(() => void atualizar(), 20_000);
    return () => {
      clearTimeout(espera);
      clearInterval(poll);
      supabase.removeChannel(canal);
    };
  }, [tenantId, atualizar]);

  const total = totalEmHumano(porLead.values());

  // "(3) AutoZap" — o Next reescreve o <title> a cada navegação, por isso observa.
  useEffect(() => {
    const aplicar = () => {
      const novo = tituloComTotal(document.title, total);
      if (document.title !== novo) document.title = novo;
    };
    aplicar();
    const obs = new MutationObserver(aplicar);
    obs.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
  }, [total]);

  const marcarLida = useCallback((leadId: string) => {
    setPorLead((prev) => {
      if (!prev.has(leadId)) return prev;
      const novo = new Map(prev);
      novo.delete(leadId);
      return novo;
    });
    void supabase.rpc("chat_marcar_lida", { p_lead: leadId }).then(({ error }) => {
      if (error && error.code !== "PGRST202") console.warn("⚠️ Não marcou como lida:", error.message);
    });
  }, []);

  const definirAberta = useCallback((leadId: string | null) => { aberta.current = leadId; }, []);

  const alternarSom = useCallback(() => {
    setMudo((m) => {
      gravar(CHAVE_MUDO, m ? null : "1");
      return !m;
    });
    liberarSom();
  }, []);

  const alternarAvisos = useCallback(async () => {
    if (!suportaNotificacao()) {
      alert("Este navegador não mostra avisos. No iPhone, instale o AutoZap na Tela de Início e abra por lá.");
      return;
    }
    if (avisos === "ligados") {
      gravar(CHAVE_AVISOS, null);
      setAvisos("desligados");
      await desinscreverPush();
      return;
    }
    const permissao = await Notification.requestPermission();
    if (permissao !== "granted") {
      setAvisos(permissao === "denied" ? "bloqueados" : "desligados");
      if (permissao === "denied") alert("Os avisos estão bloqueados. Libere as notificações deste site nas configurações do navegador.");
      return;
    }
    const { data: { session } } = await supabase.auth.getSession();
    if (session) gravar(CHAVE_AVISOS, session.user.id);
    setAvisos("ligados");
    await inscreverPush();
  }, [avisos]);

  return (
    <Contexto.Provider value={{ disponivel, porLead, total, marcarLida, definirAberta, mudo, alternarSom, avisos, alternarAvisos }}>
      {children}
    </Contexto.Provider>
  );
}

/** Contador vermelho do menu (conversas em humano com mensagem não lida). */
export function BolhaNaoLidas({ className = "" }: { className?: string }) {
  const { total } = useNaoLidas();
  if (!total) return null;
  return (
    <span
      title={`${total} conversa(s) em atendimento humano com mensagem não lida`}
      className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-black leading-none ${className}`}
    >
      {total > 99 ? "99+" : total}
    </span>
  );
}
