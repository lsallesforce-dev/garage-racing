// Regras de não lidas e avisos do Chat. Funções puras (navegador e servidor),
// testadas em scripts/test-chat-avisos.ts.

export interface NaoLida {
  lead_id: string;
  qtd: number;
  ultima: string;
  humano: boolean;
  nome: string | null;
  wa_id: string;
}

/**
 * Total do menu e do título da aba: CONVERSAS em atendimento humano com
 * mensagem não lida. Conversa que a IA está respondendo ganha contador na
 * lista, mas não entra no total — ninguém precisa agir nela.
 */
export function totalEmHumano(linhas: Iterable<NaoLida>): number {
  let total = 0;
  for (const l of linhas) if (l.humano && l.qtd > 0) total++;
  return total;
}

export function tituloComTotal(titulo: string, total: number): string {
  const limpo = titulo.replace(/^\(\d+\+?\)\s*/, "");
  if (total <= 0) return limpo;
  return `(${total > 99 ? "99+" : total}) ${limpo}`;
}

/** Mensagem mais velha que isto não toca som (ex.: lead antigo recém-atribuído). */
const AVISO_VALE_MS = 10 * 60_000;

/**
 * O que acabou de chegar e merece som/aviso. `vistos` guarda a última mensagem
 * já conhecida de cada conversa e é atualizado aqui; `null` = primeira carga,
 * que só memoriza. Vendedor recebe de qualquer conversa dele (a lista já vem só
 * com as dele); o dono, só das que estão em atendimento humano.
 */
export function novasParaAvisar(
  linhas: NaoLida[],
  vistos: Map<string, string> | null,
  opts: { isVendedor: boolean; abertaNaTela: string | null; agora: number },
): { avisar: NaoLida[]; vistos: Map<string, string> } {
  const proximo = new Map(vistos ?? []);
  const avisar: NaoLida[] = [];
  for (const l of linhas) {
    const antes = proximo.get(l.lead_id);
    const chegou = antes === undefined || Date.parse(l.ultima) > Date.parse(antes);
    if (!chegou) continue;
    proximo.set(l.lead_id, l.ultima);
    if (!vistos) continue;
    if (l.lead_id === opts.abertaNaTela) continue;
    if (!l.humano && !opts.isVendedor) continue;
    if (opts.agora - Date.parse(l.ultima) > AVISO_VALE_MS) continue;
    avisar.push(l);
  }
  return { avisar, vistos: proximo };
}

/** Primeiro nome, sem telefone nem @ — o aviso aparece na tela bloqueada. */
export function nomeCurto(nome: string | null | undefined): string {
  const primeiro = (nome ?? "").trim().split(/\s+/)[0] ?? "";
  if (!primeiro || /\d|@/.test(primeiro)) return "Cliente";
  return primeiro.slice(0, 20);
}

export function urlDaConversa(waId: string): string {
  return `/chat?wa_id=${encodeURIComponent(waId)}`;
}

export interface LeadDoPush {
  user_id: string;
  em_atendimento_humano?: boolean | null;
  ia_liberada?: boolean | null;
  vendedor_id?: string | null;
}

/**
 * Quem recebe o push de uma mensagem do cliente: só conversa em atendimento
 * humano; o vendedor atribuído (se tiver login), senão o dono. Contato pessoal
 * nunca avisa. `null` = ninguém.
 */
export function destinatarioPush(
  lead: LeadDoPush,
  vendedor: { id: string; user_id: string; auth_user_id: string | null } | null,
): string | null {
  if (lead.em_atendimento_humano !== true || lead.ia_liberada === false) return null;
  if (
    lead.vendedor_id && vendedor && vendedor.id === lead.vendedor_id &&
    vendedor.user_id === lead.user_id && vendedor.auth_user_id
  ) {
    return vendedor.auth_user_id;
  }
  return lead.user_id;
}

// O servidor faz POST no endpoint que o navegador informou: só aceita os
// serviços de push dos navegadores (SSRF).
const HOSTS_DE_PUSH = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

export function endpointDePushValido(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && HOSTS_DE_PUSH.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}
