// A IA não sabe se o crédito passa nem se a loja pega carro financiado na
// troca. Caso real (APROVE, 29-30/11, Strada): cliente com restrição no CPF
// ouviu "Aceitamos seu carro na troca, mesmo financiado!" e, perguntando "se
// acha que dá certo", ouviu "Dá sim". O prompt proibia; o modelo prometeu igual.

const RE_RESTRICAO =
  /\brestri(?:[çc][ãa]o|[çc][õo]es)\s+(?:n[oa]|d[oe]|em)\s+(?:o\s+|meu\s+|seu\s+)?(?:cpf|nome)\b|\b(?:cpf|nome)\s+(?:t[áa]\s+|est[áa]\s+|[ée]\s+)?(?:com\s+)?(?:sujo|restri\w*|negativad\w*|bloquead\w*)|\bnegativad[oa]\b|\bserasa\b|\bnome no spc\b/i;

const RE_PERGUNTA_CREDITO =
  /d[áa] certo|ser[áa] que|aprov|\bpassa\b|por conta da restri|restri[çc]|\bcpf\b|financ|\bd[áa] pra fazer\b|\bconsigo\b/i;

const RE_PROMESSA =
  /\bd[áa] sim\b|\b(?:vai|deve) dar certo\b|fica tranquil|sem problema|consegu(?:imos|e sim)|\baprova|an[áa]lise (?:fica|é)|o que d[áa] pra fazer|alternativas de entrada|melhor forma/i;

const RE_TROCA_FINANCIADA = /\bmesmo\s+(?:que\s+(?:esteja\s+)?|estando\s+|ainda\s+)?(?:sendo\s+)?financiad[oa]\b/i;

/** Resposta segura, ou null quando a resposta da IA pode sair. */
export function travaCredito(p: {
  clienteAgora: string;
  clienteAntes: string[];
  resposta: string;
}): { resposta: string; instrucao: string } | null {
  if (RE_TROCA_FINANCIADA.test(p.resposta)) {
    return {
      resposta:
        "Seu carro pode entrar na conversa, mas por estar financiado quem confirma se dá pra usar na troca é o gerente. Me manda o modelo, o ano e quanto falta pra quitar que eu já passo pra ele.",
      instrucao: "Cliente quer dar na troca um carro FINANCIADO — confirmar se a loja aceita e como fica a quitação.",
    };
  }
  const temRestricao = [p.clienteAgora, ...p.clienteAntes].some((t) => RE_RESTRICAO.test(t));
  if (temRestricao && RE_PERGUNTA_CREDITO.test(p.clienteAgora) && RE_PROMESSA.test(p.resposta)) {
    return {
      resposta:
        "Isso eu não consigo te garantir por aqui, só dá pra saber na análise do banco. Já passei pro gerente e ele te orienta antes de você vir.",
      instrucao: "Cliente avisou que tem RESTRIÇÃO no CPF/nome e perguntou se dá pra comprar — orientar antes da visita.",
    };
  }
  return null;
}
