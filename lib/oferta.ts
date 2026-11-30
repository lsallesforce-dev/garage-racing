// Oferta do carro — regra única, usada pelo agente, pelo kit e pela tela.
// No banco: preco_sugerido = preço que vale AGORA; preco_de = preço cheio, só
// preenchido quando o lojista preenche "Oferta mês". Ver migration 078.

/** Selo da capa/legenda quando a loja não definiu o dela (marketing_oferta_selo). */
export const SELO_OFERTA_PADRAO = "OFERTA DO MÊS";

export function seloOferta(v: unknown): string {
  return typeof v === "string" && v.trim() ? v.trim().toUpperCase() : SELO_OFERTA_PADRAO;
}

/** Preços da oferta em reais, ou null se o carro não está em oferta. */
export function precosOferta(v: any): { de: number; por: number } | null {
  const por = Number(v?.preco_sugerido ?? 0);
  const de = Number(v?.preco_de ?? 0);
  return por > 0 && de > por ? { de, por } : null;
}
