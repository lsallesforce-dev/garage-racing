// A IA não tem corpo: não sai, não desce, não recebe ninguém na porta. Caso real
// (APROVE, 30/11, Jetta GLI): o cliente, lojista, disse "Estou na loja agora" (a
// loja DELE); a IA entendeu a nossa e respondeu "Já estou saindo aqui pra te
// receber!". Se fosse a nossa, ele ficaria esperando por ninguém.
const RE_ACAO_FISICA = new RegExp(
  [
    String.raw`(?:estou|t[ôo])\s+(?:j[áa]\s+)?(?:saindo|descendo|chegando|a\s+caminho|indo\s+(?:a[íi]|at[ée]|te|l[áa]))(?![\wÀ-ÿ])`,
    String.raw`vou\s+(?:a[íi]|at[ée]\s+(?:a[íi]|voc[êe])|descer|te\s+(?:receber|buscar|encontrar))(?![\wÀ-ÿ])`,
    String.raw`(?:pra|para)\s+te\s+receber(?![\wÀ-ÿ])`,
    String.raw`(?:estou|t[ôo])\s+(?:aqui\s+)?(?:na\s+(?:porta|entrada|frente|recep[çc][ãa]o))(?![\wÀ-ÿ])`,
  ].map((r) => String.raw`(?<![\wÀ-ÿ])${r}`).join("|"),
  "i",
);
// O cliente falou que está em alguma loja / chegou (a nossa ou não).
const RE_CHEGOU =
  /(?:estou|t[ôo]|tou)\s+(?:aqui\s+|a[íi]\s+)?(?:na|em\s+frente)\s*(?:[àa]\s+)?(?:loja|frente|porta|entrada)|^\s*cheguei\b/im;

/** Resposta segura, ou null quando a resposta da IA pode sair. */
export function travaPresenca(p: {
  resposta: string;
  clienteAgora: string;
  clienteAntes: string[];
}): { resposta: string; instrucao: string | null } | null {
  if (!RE_ACAO_FISICA.test(p.resposta)) return null;
  const chegou = [p.clienteAgora, ...p.clienteAntes.slice(-3)].some((t) => RE_CHEGOU.test(t));
  if (chegou) {
    return {
      resposta: "Você já está aqui na nossa loja? Se estiver, pode chamar o pessoal que te atendem.",
      instrucao: "Cliente disse que está na loja (confirmar se é a nossa) — alguém pode receber?",
    };
  }
  return { resposta: "Combinado! Quando chegar na loja, o pessoal te atende.", instrucao: null };
}
