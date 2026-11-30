// Cliente pedindo desconto ou fazendo contraproposta → lead QUENTE + aviso ao
// gerente. Recebe o texto do cliente já SEM o bloco do anúncio ("De R$ X por
// R$ Y"). Calibrado no replay das mensagens reais de 30/10 a 30/11/2026: a
// primeira versão perdia "não consegue melhorar esse valor?" e "quanto você faz
// no dinheiro?", e pegava "fechar negócio" e "menor valor de entrada".
// Mudou aqui? Refaça o replay antes de subir.

const VALOR = String.raw`(?:r\$\s*)?\d{2,3}(?:[.,]\d{3}(?:,\d{2})?|\s*(?:mil|k|contos?)\b|\s*\$)`;
const PEDE = String.raw`(?:consegu\w*|consigo|da (?:certo|pra|para|de)|tem (?:como|jeito)|pode\w*|teria|tem|sera que)`;

const REGRAS: RegExp[] = [
  /\bdescont(?:o|os|inho|ao)\b/,
  // "menor preço", "último valor", "preço melhor"
  /(?<!\bde )\b(?:menor|ultimo|melhor)\s+(?:preco|valor)\b/,
  /\b(?:preco|valor|condicao)\s+melhor\b/,
  // "melhorar esse valor", "consegue melhorar?"
  /\bmelhor(?:a|ar|aria)\b[^.?!\n]{0,20}\b(?:preco|valor|pouco|pouquinho)\b/,
  new RegExp(String.raw`\b${PEDE}\b[^.?!\n]{0,15}\bmelhorar\b`),
  // "baixar um pouco", "abaixa o preço", "enxuga no preço"
  // (não "km mais baixa nesse valor" nem "reduz um pouco", que é da parcela)
  /(?<!mais )\b(?:a?baix(?:a|ar|aria)|abat(?:e|er)|reduzir|enxug(?:a|ar))\b[^.?!\n]{0,15}\b(?:preco|valor|pouco|pouquinho)\b/,
  new RegExp(String.raw`\b(?:a?baixa|a?baixar)\s+(?:pra|para|por)\s+${VALOR}`),
  // "faz um pouquinho menos", "não sai mais barato?"
  /\b(?:faz|faria|fazem|consegue\w*|sai|deixa)\b[^.?!\n]{0,15}\b(?:menos|mais barato|mais em conta)\b/,
  // "conseguimos negociar?", "valor à vista teria negociação?"
  new RegExp(String.raw`\b(?:${PEDE}|aceita\w*)\b[^.?!\n]{0,15}\bnegocia(?:r|cao)\b`),
  // proposta DO CLIENTE (não "qual a proposta", que é a do banco)
  /\bcontra\s?-?proposta\b|\bminha proposta\b|\bfazer uma proposta\b|\baceita\w* (?:uma )?proposta\b|\b(?:eu )?tenho uma proposta de\b/,
  /\bmaximo que (?:pode|consegue|da pra|voce)/,
  // "faz 95 mil", "aceita 140 mil?", "esse não consegue chegar em 45 mil?"
  new RegExp(String.raw`\b(?:faz|faria|fecha|fecho|fecharia|aceita|aceitaria|consegue|conseguiria|chega|chegar|deixa|deixaria|topa)\b[^.?!\n]{0,22}?\b${VALOR}`),
  new RegExp(String.raw`\b(?:sai|sairia|vende|venderia|pago|compro|levo)\s+(?:ela |ele )?(?:por|em)\s+${VALOR}`),
  /\b(?:faz|fecha|aceita|topa)\s+(?:por\s+|em\s+)?\d{2,3}\s*\?*\s*$/m,
  // sem "-" nem ":" no meio: conta bancária "cc 111.944-3 ... pix"
  new RegExp(String.raw`\b${VALOR}(?!-)[^.?!\n:\-]{0,12}\b(?:dinheiro|a\s?vista|pix)\b`),
  // "à vista sai quanto?", "quanto você faz no dinheiro?"
  /\ba\s?vista\b[^.?!\n]{0,20}\b(?:sai|fica|faz|fazem|cai)\b/,
  /\ba\s?vista\b[^.?!\n]{0,20}\bquanto\b/,
  /\b(?:quanto|o que)\b[^.?!\n]{0,20}\b(?:faz|fazem|sai|fica|cai)\b[^.?!\n]{0,20}\b(?:dinheiro|a\s?vista|pix)\b/,
];

// Frase sobre entrada, parcela ou troca é outro assunto — tem fluxo próprio.
const OUTRO_ASSUNTO = /\bentrada\b|\bparcel|\bfinanc|\bsimula|\btroca\b|\bquitar\b|\bquitacao\b/;

export function propostaDoCliente(texto: string): boolean {
  const t = (texto || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\d+(?:[.,]\d+)*\s*(?:mil\s*)?(?:km|quilometr\w*)\b/g, " ");
  // Por frase: "aceita 80 mil? tenho um Gol pra troca" ainda é proposta. Ponto
  // dentro de número (32.800) não separa frase.
  return t
    .split(/(?:[?!\n]|\.(?!\d))+/)
    .some((f) => !OUTRO_ASSUNTO.test(f) && REGRAS.some((r) => r.test(f)));
}
