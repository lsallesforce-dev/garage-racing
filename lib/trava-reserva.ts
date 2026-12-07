// A IA não reserva carro. Caso real (APROVE, 07/12, Strada Freedom): o cliente
// disse "à vista" e "ok" pra passar na loja; o follow-up das 8h mandou "o Fiat
// Strada Freedom ficou reservado para você ... para fecharmos a documentação".
// Ninguém reservou nada — se outro cliente compra antes, a loja quebrou uma
// promessa que não fez. Antes (08/11): "A placa daquele carro já está separada pra você."
// Replay em 30.588 respostas da IA (ago–dez/2026): só essas 2 batem.
const RE_RESERVA = new RegExp(
  [
    String.raw`reservad[oa]s?`,
    String.raw`reserv(?:ei|amos)`,
    String.raw`(?:vou|posso|vamos|consigo)\s+(?:te\s+)?reservar`,
    String.raw`separad[oa]\s+(?:pra|para)\s+(?:voc[êe]|vc|o\s+senhor|a\s+senhora)`,
    String.raw`segur(?:ei|amos)`,
    String.raw`(?:vou|vamos)\s+segurar`,
    String.raw`guard(?:ei|amos)\s+(?:ele|ela|o\s+carro|a\s+\w+|pra|para)`,
    String.raw`garantid[oa]\s+(?:pra|para)\s+(?:voc[êe]|vc)`,
    String.raw`(?:fechar|fazer)(?:mos)?\s+a\s+documenta[çc][ãa]o`,
    String.raw`fechar(?:mos)?\s+o\s+neg[óo]cio`,
  ].map((r) => String.raw`(?<![\wÀ-ÿ])${r}(?![\wÀ-ÿ])`).join("|"),
  "i",
);
// O cliente pediu pra segurar/reservar: aí o gerente precisa saber.
const RE_PEDIU = /\b(?:reserv|segur[ae]|separ[ae]|guard[ae])\w*/i;

export const afirmaReserva = (t: string) => RE_RESERVA.test(t);
// Sobra só saudação ("Caíque, tudo bem?") → não vale mandar sozinha.
const SO_SAUDACAO = /^(?:[\wÀ-ÿ]+,?\s*)?(?:tudo\s+bem|tudo\s+certo|bom\s+dia|boa\s+tarde|boa\s+noite|oi|ol[áa])\s*[?!.]*$/i;

/** Tira as frases que prometem reserva. null = nada a tirar. */
export function semReserva(resposta: string): string | null {
  if (!RE_RESERVA.test(resposta)) return null;
  const frases = resposta.match(/[^.!?\n]+[.!?]*\s*|\n+/g) ?? [resposta];
  const resto = frases.filter((f) => !RE_RESERVA.test(f)).join("").replace(/\s+$/, "").trim();
  return SO_SAUDACAO.test(resto) ? "" : resto;
}

/** Atendimento: resposta segura, ou null quando a da IA pode sair. */
export function travaReserva(p: { resposta: string; clienteAgora: string }): { resposta: string; instrucao: string | null } | null {
  const resto = semReserva(p.resposta);
  if (resto === null) return null;
  const pediu = RE_PEDIU.test(p.clienteAgora);
  const resposta = resto.length >= 12 ? resto : pediu ? "Vou ver com o gerente se dá pra segurar o carro pra você e já te falo." : "Combinado! Qualquer coisa, me chama aqui.";
  return { resposta, instrucao: pediu ? "Cliente pediu pra reservar/segurar o carro — confirmar se a loja segura e por quanto tempo." : null };
}
