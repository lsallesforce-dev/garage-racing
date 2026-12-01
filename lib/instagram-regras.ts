// lib/instagram-regras.ts
// Regras puras do direct/Messenger: quem falou primeiro, mensagem automática e
// robô. Sem banco, sem Redis e sem rede — dá pra testar com replay.

export interface MsgHistorico {
  deLoja: boolean;
  texto: string;
  /** epoch ms */
  em: number;
}

/** Até quando uma fala da loja ainda conta como "a loja está nessa conversa". */
export const JANELA_LOJA_MS = 30 * 86_400_000;
/** Resposta da loja tão rápida ao 1º contato é automática (saudação do Instagram). */
export const AUTOMATICA_MS = 4_000;
/** A Meta põe uma mensagem própria junto da resposta privada do Facebook. */
const JUNTO_DA_PRIVADA_MS = 15_000;

const norm = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();

/**
 * Alguém da loja falou com esta pessoa ANTES da mensagem dela? Só conta o que
 * não saiu do sistema: a resposta privada a comentário é nossa (texto igual), e
 * a mensagem que a Meta cola junto dela também.
 *
 * O horário da API tem precisão de segundo, por isso a folga de 1s: a saudação
 * automática sai no mesmo segundo da mensagem do cliente e não pode contar.
 */
export function lojaFalouAntes(msgs: MsgHistorico[], antesDe: number, textosDoSistema: string[]): boolean {
  const doSistema = new Set(textosDoSistema.map(norm).filter(Boolean));
  const daLoja = msgs.filter((m) => m.deLoja && m.em <= antesDe - 1000 && m.em >= antesDe - JANELA_LOJA_MS);
  const privadas = daLoja.filter((m) => doSistema.has(norm(m.texto))).map((m) => m.em);
  return daLoja.some((m) =>
    !doSistema.has(norm(m.texto)) && !privadas.some((p) => Math.abs(p - m.em) <= JUNTO_DA_PRIVADA_MS));
}

/** Eco logo depois do 1º contato: saudação automática, não alguém digitando. */
export function ehEcoAutomatico(ecoEm: number, primeiroContatoEm: number | null): boolean {
  if (!primeiroContatoEm || !Number.isFinite(ecoEm)) return false;
  const d = ecoEm - primeiroContatoEm;
  return d >= 0 && d <= AUTOMATICA_MS;
}

// Medido em 01/12 sobre 120 dias de WhatsApp (~2.450 leads): a sequência mais
// longa de respostas em até 12s à fala do agente foi 6, e era gente. No caso
// IA×IA as respostas vinham em 8-10s, sempre.
/**
 * Texto de alerta sem o id da rede no lugar do telefone ("+ig:123…"). Lead de
 * WhatsApp sai exatamente como entrou. O link do Chat (id codificado) fica.
 */
export function semTelefoneSocial(texto: string, waId: string | null | undefined): string {
  const m = String(waId ?? "").match(/^(ig|fb):\w+$/);
  if (!m) return texto;
  const rede = m[1] === "fb" ? "Messenger" : "Instagram";
  return texto
    .replace(new RegExp(`(?:Número:\\s*)?\\+${waId}(?!\\w)`, "g"), `sem telefone (conversa no ${rede})`)
    .replace(new RegExp(`(?<![\\w=%])${waId}(?!\\w)`, "g"), `cliente do ${rede}`);
}

export const ROBO_MAX_SEGUNDOS = 12;
export const ROBO_TURNOS = 8;

export interface MsgTurno { remetente: string; humano?: boolean | null; em: number }

/**
 * Quantos turnos SEGUIDOS, até agora, a pessoa respondeu o agente em poucos
 * segundos. Rajada conta como um turno só: só a 1ª mensagem depois da fala do
 * agente é comparada. Resposta demorada ou fala humana da loja zera.
 * `msgs` em ordem cronológica, já com a mensagem atual no fim.
 */
export function turnosRapidosSeguidos(msgs: MsgTurno[]): number {
  let seguidos = 0;
  for (let i = 1; i < msgs.length; i++) {
    const a = msgs[i - 1], m = msgs[i];
    if (m.remetente === "agente" && m.humano) { seguidos = 0; continue; }
    if (m.remetente !== "usuario" || a.remetente !== "agente" || a.humano) continue;
    seguidos = (m.em - a.em) <= ROBO_MAX_SEGUNDOS * 1000 ? seguidos + 1 : 0;
  }
  return seguidos;
}
