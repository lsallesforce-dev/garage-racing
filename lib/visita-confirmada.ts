// Só vira compromisso na agenda o dia que o CLIENTE confirmou. Casos reais
// (29-30/11): "hj não consigo" → visita amanhã 10:00 (APROVE aab31025); "vou
// tentar passar amanhã ou terça" → amanhã 10:00; "vou final de semana" → sábado
// 10:00 (Carmatti dacec4cc, 49ef043b).
const TZ = "America/Sao_Paulo";
const n = (s: string) => (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const SEM: Array<[RegExp, number]> = [
  [/\bdomingo\b/, 0], [/\b(?:segunda|seg)\b/, 1], [/\b(?:terca|ter)\b/, 2], [/\b(?:quarta|qua)\b/, 3],
  [/\b(?:quinta|qui)\b/, 4], [/\b(?:sexta|sex)\b/, 5], [/\bsabado\b|\bsab\b/, 6],
];

function hojeUTC(agora: Date): Date {
  const [a, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(agora).split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d));
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

const ORD: Record<string, string> = { "2": "segunda", "3": "terca", "4": "quarta", "5": "quinta", "6": "sexta" };
function semNegados(t: string): string {
  return t
    .replace(/\b(?:hoje|hj|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:[- ]feira)?\s*,?\s*(?:eu\s+|ja\s+|a loja\s+)*(?:nao|n|fechamos|fechou|(?:ta|esta|estamos|estara) fechad\w)(?![a-z0-9])/g, " ")
    .replace(/\b(?:nao|n) (?:consigo|posso|vou|da|abrimos)(?: ir| pra ir| comprar)? (?:n[oa] )?(?:hoje|hj|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:[- ]feira)?(?![a-z])/g, " ");
}

/** Datas (YYYY-MM-DD) distintas citadas no texto, resolvidas a partir de `agora`. */
export function diasCitados(texto: string, agora: Date): string[] {
  const base = hojeUTC(agora); const out = new Set<string>();
  // Dia negado não conta: "Hoje não / Mas amanhã dá certo", "Amanhã não consigo, vou
  // sábado", "Hoje já fechamos". "2a"/"2ª" (com feira ou no fim da frase) é segunda.
  const t = semNegados(n(texto).replace(/\b([2-6])[aª](?:\.?\s*feira(?![a-z])|(?=\s*(?:$|[.,!?\n])))/g, (_, d) => ORD[d]));
  const mais = (k: number) => iso(new Date(base.getTime() + k * 86400000));
  if (/\bhoje\b|\bhj\b|\bdaqui a pouco\b|\bagora\b|\b(?:to|estou|ja estou) indo\b/.test(t)) out.add(mais(0));
  const semDepois = t.replace(/\bdepois de amanha\b/g, () => { out.add(mais(2)); return " "; });
  if (/\bamanha\b|\bamnha\b|\bamanh\b/.test(semDepois)) out.add(mais(1));
  for (const [re, dia] of SEM) if (re.test(semDepois)) {
    // "amanhã, segunda" é um dia só: resolve a data e o Set deduplica.
    // Dito na própria terça, "terça" sem "hoje" é a da semana que vem.
    let k = (dia - base.getUTCDay() + 7) % 7;
    if (k === 0) { if (out.has(mais(0))) continue; k = 7; }
    out.add(mais(k));
  }
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), Number(m[2]) - 1, Number(m[1])));
    if (d.getTime() >= base.getTime() - 86400000) out.add(iso(d));
  }
  for (const m of t.matchAll(/\bdia (\d{1,2})\b(?!\s*\/)/g)) {
    let d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), Number(m[1])));
    if (d < base) d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, Number(m[1])));
    out.add(iso(d));
  }
  return [...out];
}

const RE_INCERTO = /\b(?:vou tentar|talvez|se der|se eu conseguir|qualquer (?:dia|coisa)|nao (?:sei|tenho como|vai dar)|depois (?:eu )?(?:vejo|falo|aviso)|vou ver|te aviso|ou (?:n[oa] )?(?:amanha|hoje|segunda|terca|quarta|quinta|sexta|sabado|domingo)|final de semana|fim de semana|fds|semana que vem|proxima semana|essa semana|esses dias)\b/;
const RE_SIM = /^(?:sim|pode ser|pode|combinado|fechado|fechou|ok+|okay|blz|beleza|certo|isso|claro|bora|consigo(?: sim)?|da sim|ta (?:bom|certo|otimo)|perfeito|show|confirmado|vou sim|com certeza)\b|^👍/u;
const RE_HORA = /\b(?:as\s*)?\d{1,2}(?:[:h]\d{0,2}|\s*(?:hs|hrs|horas|da manha|da tarde))|\bde (?:manha|tarde)\b|\b(?:a|de) tarde\b|\bcedo\b|\bdepois do almoco\b|\bfim da tarde\b/;

/**
 * Dia (YYYY-MM-DD) confirmado pelo cliente, ou null.
 * - a mensagem cita UM dia só, sem dúvida nem negativa; ou
 * - é um "sim/combinado" à pergunta do agente com UM dia; ou
 * - é só a hora, e o dia foi confirmado numa das últimas falas dele.
 * Pergunta ("abre sábado?") não confirma.
 */
export function diaConfirmado(p: { cliente: string; ultimaDoAgente: string; clienteAntes: string[]; agora?: Date }): string | null {
  const agora = p.agora ?? new Date();
  const t = n(p.cliente).trim();
  if (!t || RE_INCERTO.test(t)) return null;
  const dias = diasCitados(t, agora);
  if (dias.length > 1) return null;
  if (dias.length === 1) {
    const soPergunta = /\?\s*$/.test(t) && !/\b(?:posso (?:ir|ver|passar)|vou|passo|consigo ir|da pra ir|pode ser)\b/.test(t);
    return soPergunta ? null : dias[0];
  }
  if (RE_SIM.test(t) && t.length <= 60) {
    const d = /\?/.test(p.ultimaDoAgente) ? diasCitados(p.ultimaDoAgente, agora) : [];
    if (d.length === 1) return d[0];
  }
  if (RE_HORA.test(t) || (RE_SIM.test(t) && RE_HORA.test(n(p.ultimaDoAgente)))) {
    for (const ant of [...p.clienteAntes].reverse().slice(0, 3)) {
      const a = n(ant);
      const d = diasCitados(a, agora);
      if (!d.length) continue;
      return d.length === 1 && !RE_INCERTO.test(a) ? d[0] : null;
    }
    const d = diasCitados(p.ultimaDoAgente, agora);
    if (d.length === 1 && /\?/.test(p.ultimaDoAgente)) return d[0];
  }
  return null;
}
