// "o vídeo que te mandei" / "Segue o vídeo" só pode sair se houve envio
// registrado. Casos reais (APROVE, 29/11): o follow-up perguntou do vídeo que
// nunca foi (aab31025) e o recado do gerente "Tem vídeo ?" virou "Segue o vídeo
// do veículo, Márcio!" sem anexo nenhum (cef72c8d).
const V = String.raw`v[íi]deos?`, F = String.raw`fotos?`;
const ENVIO = String.raw`(?:segue[m]?|aqui\s+est[aãáà]o?|estou\s+(?:te\s+)?(?:enviando|mandando)|t[oô]\s+(?:te\s+)?(?:enviando|mandando)|vou\s+(?:te\s+)?(?:enviar|mandar)|te\s+(?:envio|mando)|acabei\s+de\s+(?:te\s+)?(?:enviar|mandar))`;
const PASSADO = String.raw`(?:(?:te|lhe)\s+)?(?:mandei|enviei)`;
const tem = (m: string, t: string) =>
  new RegExp(`${ENVIO}[^.!?\\n]{0,40}\\b${m}`, "i").test(t) ||
  new RegExp(`\\b${m}[^.!?\\n]{0,40}\\b${PASSADO}`, "i").test(t) ||
  new RegExp(`\\b${PASSADO}[^.!?\\n]{0,25}\\b${m}`, "i").test(t);

/** Que mídia o texto diz que foi/está sendo enviada. */
export function midiaAfirmada(texto: string): { foto: boolean; video: boolean } {
  return { foto: tem(F, texto), video: tem(V, texto) };
}

/** Só o passado ("que te mandei") — o presente é da rede de segurança 12c do agente. */
export function midiaAfirmadaNoPassado(texto: string): { foto: boolean; video: boolean } {
  const p = (m: string) =>
    new RegExp(`\\b${m}[^.!?\\n]{0,40}\\b(?:te|lhe)\\s+(?:mandei|enviei)`, "i").test(texto) ||
    new RegExp(`\\b(?:te|lhe)\\s+(?:mandei|enviei)[^.!?\\n]{0,25}\\b${m}`, "i").test(texto);
  return { foto: p(F), video: p(V) };
}
