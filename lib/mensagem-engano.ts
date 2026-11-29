/**
 * Cliente avisando que mandou mensagem / clicou no anúncio POR ENGANO.
 *
 * Caso real (Carmatti, 29/11, anúncio do City 2020): "Desculpe, eu mandei
 * errado. Apertei no lugar errado." → a IA respondeu "Sem problema. Qual sua
 * dúvida sobre o City?" e insistiu. Quem clicou sem querer tem que levar uma
 * resposta curta, sem pergunta, e sair do follow-up.
 *
 * NÃO é engano (o atendimento segue normal): erro de digitação, nome do carro
 * trocado ("errei o nome, queria o Civic"), desculpa pela demora.
 * Usado no agente (lib/process-whatsapp.ts) e no cron de follow-up.
 */

const ENGANO = [
  // "mandei errado", "mandei por engano", "enviei sem querer", "mandei pra pessoa errada"
  // "errad[oa]" colado no verbo (ou com "a mensagem"/"isso") — "mandei da Van
  // errada, é a 2016" é correção de carro, não engano (visto em produção).
  /\b(?:mandei|enviei|mandou|enviou|escrevi)\s+(?:(?:isso|essa\s+(?:msg|mensagem)|a\s+(?:msg|mensagem)|aqui)\s+)?errad[oa]\b/i,
  /\b(?:mandei|enviei|mandou|enviou|escrevi|chamei)\b.{0,25}\b(?:por\s+engano|sem\s+querer|no\s+lugar\s+errado|pra\s+pessoa\s+errada|pro\s+n[uú]mero\s+errado|pra\s+(?:loja|conversa)\s+errada)\b/i,
  // "apertei/cliquei/toquei no lugar errado / sem querer / por engano"
  /\b(?:apertei|cliquei|toquei|clicou|apertou|encostei|esbarrei)\b.{0,35}\b(?:errad[oa]|sem\s+querer|por\s+engano|no\s+lugar\s+errado)\b/i,
  /\b(?:cliquei|apertei|toquei)\s+(?:no\s+an[uú]ncio\s+)?sem\s+querer\b/i,
  // "foi engano", "foi sem querer", "é engano"
  /\b(?:foi|[eé]|era)\s+(?:um\s+)?(?:engano|sem\s+querer)\b/i,
  /^\s*(?:desculp[ae]\s*,?\s*)?(?:por\s+)?engano[\s!.]*$/i,
  // "número errado", "contato errado", "pessoa errada"
  /\b(?:n[uú]mero|contato|pessoa|conversa)\s+errad[oa]\b/i,
  // "não era pra você(s)/aqui/esse número"
  /\bn[ãa]o\s+era\s+(?:pra|para)\s+(?:voc[eê]s?|vc|vcs|aqui|esse\s+n[uú]mero|essa\s+loja|vossa)(?![a-zà-ú])/i,
];

// Corrigiu o pedido / segue interessado → não é engano de contato.
const CONTINUA = /(?<!n[ãa]o\s)\b(?:queria|quero|[eé]\s+(?:o|a)\s+\d|na\s+verdade|o\s+certo|era\s+(?:o|a|um|uma)\s+\w|digo|me\s+refiro|tem\s+(?:o|a|um|uma)|interess)/i;
// Erro de digitação / nome trocado / demora → não é engano de contato.
const NAO_E_ENGANO = /\b(?:digitei|escrevi\s+o\s+nome|errei\s+o\s+(?:nome|modelo|ano|carro)|nome\s+errado|modelo\s+errado|ano\s+errado|corretor|demora|demorei)\b|\b(?:nenhum|nenhuma|nada|n[ãa]o)\s+(?:foi|[eé])\s+(?:um\s+)?engano\b/i;

export function mandouPorEngano(mensagem: string): boolean {
  const t = (mensagem ?? "")
    .replace(/\[(?:Lead veio do an[uú]ncio|Contexto do link)[\s\S]*?\]/g, " ")
    .trim();
  if (!t || t.length > 300) return false;
  if (NAO_E_ENGANO.test(t) || CONTINUA.test(t)) return false;
  return ENGANO.some((re) => re.test(t));
}

/** Resposta pronta quando o modelo, mesmo avisado, ainda insiste com pergunta. */
export const RESPOSTA_ENGANO = "Sem problema! Se um dia quiser ver algum carro, é só chamar por aqui.";
