// Rascunho por conversa: sobrevive a trocar de conversa e a recarregar a página.
// localStorage pode estar bloqueado (modo privado, cota): nunca quebra a tela.

export type ModoRascunho = "msg" | "nota";

const chave = (leadId: string, modo: ModoRascunho) => `chat_rascunho:${modo}:${leadId}`;

export function lerRascunho(leadId: string, modo: ModoRascunho): string {
  try {
    return localStorage.getItem(chave(leadId, modo)) ?? "";
  } catch {
    return "";
  }
}

export function gravarRascunho(leadId: string, modo: ModoRascunho, texto: string): void {
  try {
    if (texto) localStorage.setItem(chave(leadId, modo), texto.slice(0, 4000));
    else localStorage.removeItem(chave(leadId, modo));
  } catch { /* armazenamento indisponível */ }
}
