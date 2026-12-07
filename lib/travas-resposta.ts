// Todas as travas pós-Gemini do agente, na ordem em que rodam. Uma função só pra
// que produção e replay testem o MESMO caminho (30/11: testei as travas soltas e
// uma frase com dois preços passou em produção). Sem banco aqui: quem chama injeta.
import { travaVistoriaIpva, travaCarroTrocado, carroApresentado, travaCidade, travaKmAfirmado } from "@/lib/trava-afirmacoes";
import { travaEstado } from "@/lib/trava-estado";
import { travaAssunto, type CarroAssunto } from "@/lib/trava-assunto";
import { travaOfertaMidia } from "@/lib/trava-oferta-midia";
import { nomeModelo, semAcento } from "@/lib/trava-afirmacoes";
import { travaPresenca } from "@/lib/trava-presenca";
import { travaReserva } from "@/lib/trava-reserva";
import { travaConviteHoje, semConviteHojeSemHorario, semAbertaSemHorario, type SituacaoLoja } from "@/lib/horario-loja";
import { midiaAfirmadaNoPassado } from "@/lib/midia-citada";

export interface EntradaTravas {
  resposta: string;
  focoId: string | null;
  clienteAgora: string;
  /** Conversa em ordem; `bruto` inclui a legenda do anúncio (preço que o cliente viu). */
  falas: { role: string; texto: string; bruto: string }[];
  userMessageBruta: string;
  estoque: CarroAssunto[];
  /** Mensagens que um humano da loja mandou nesta conversa. */
  humanas: string[];
  textosDaLoja: (string | null | undefined)[];
  instrucaoPendente?: string | null;
  carregado: (id: string) => any | null;
  buscarVeiculo: (id: string) => Promise<any | null>;
  principal: any | null;
  situacao: SituacaoLoja;
  cidadeForte: string | null;
  midiaNoTurno: { foto: boolean; video: boolean };
  /** Pediu foto e o pacote já tinha ido: nada saiu neste turno. */
  fotosJaEnviadas?: boolean;
  /** Mídia DESTE carro já entregue ao lead (fora o que saiu neste turno). */
  midiaDoCarro?: (carro: any) => Promise<{ foto: boolean; video: boolean }>;
  midiaJaEnviada: () => Promise<{ foto: boolean; video: boolean }>;
}
export interface SaidaTravas { resposta: string; focoId: string | null; instrucoes: string[]; log: string[] }

const RE_FINANCIADO = /\bquit(?:ar|a[çc][ãa]o|ad[oa])\b|\bpresta[çc](?:[ãa]o|[õo]es)\b|\b(?:ainda\s+)?(?:est[áa]|t[áa])\s+financiad|\bcarro\s+financiad|\balienad|\bfalta(?:m|ndo)?\s+(?:\d+\s+)?(?:parcelas|pagar)/i;
const RE_CARRO_DELE = /\b(?:meu|minha|dele|nele|ele|t[ôo]\s+com|tenho|estou\s+com|pego\s+outro|trocar|paguei|eu\s+pago|deixar\s+na\s+garagem)\b/i;
const RE_CONVIDA = /\b(?:combinado|passa(?:r)?\s+aqui|traz(?:er)?|vem|venha|te\s+(?:espero|aguardo)|avalia\w*|troca)\b/i;

/** Encaixa a frase antes da pergunta final, se houver. */
function antesDaPergunta(r: string, frase: string): string {
  const m = r.match(/^([\s\S]*[.!]\s+)?([^.!?]*\?)$/);
  return m ? `${m[1] ?? ""}${frase} ${m[2].trim()}` : `${r} ${frase}`;
}

/** Troca de carro financiado: o cliente tem que saber que a quitação está com o gerente (Bonitão 43eb392a, 30/11). */
export function travaTrocaFinanciada(p: { resposta: string; clienteAgora: string; agenteAntes: string[] }): { resposta: string; instrucao: string } | null {
  if (!RE_FINANCIADO.test(p.clienteAgora) || !RE_CARRO_DELE.test(p.clienteAgora)) return null;
  if (!/\b(?:troc|carro|quit|ve[íi]culo|onix|moto)/i.test(p.clienteAgora)) return null;
  if (!RE_CONVIDA.test(p.resposta) || /gerente|quita/i.test(p.resposta)) return null;
  if (p.agenteAntes.slice(-4).some((t) => /gerente[^.!?]{0,60}quita|quita[^.!?]{0,60}gerente/i.test(t))) return null;
  return {
    resposta: antesDaPergunta(p.resposta.trim(), "Já passei pro gerente ver como fica a quitação do seu carro."),
    instrucao: "Cliente quer dar na troca um carro FINANCIADO e baixar a parcela — orientar sobre a quitação antes da visita.",
  };
}

/** "já te aviso"/"te retorno": a IA não manda mensagem sozinha. Tira só o rabicho da frase. */
export function semPromessaDeRetorno(resposta: string): string | null {
  const r = resposta
    .replace(/(?:(?<=[.!?]\s)|^)Assim que\b[^.!?]*\bte\s+(?:aviso|retorno|falo|chamo)\b[^.!?]*[.!]?\s*/gi, "")
    .replace(/\s*,?\s+(?:e|que)\s+(?:j[áa]\s+|logo\s+|eu\s+)*te\s+(?:aviso|retorno|dou\s+(?:um\s+|o\s+)?retorno)\b(?:\s+(?:por\s+aqui|aqui|logo|em\s+seguida|rapidinho|rapid[ãa]o|certinho|j[áa])|\s+(?:sobre|assim\s+que)\b[^.!?]*)*(?=\s*[.!,?]|\s*$)/gi, "")
    .replace(/(?:(?<=[.!?]\s)|^)(?:J[áa]|Logo)\s+te\s+(?:aviso|retorno)(?:\s+por\s+aqui)?\s*[.!]/g, "").trim();
  return r && r !== resposta.trim() ? r : null;
}

export const FOTOS_JA_ENVIADAS = "As fotos dele já estão aqui em cima na conversa. Se não chegaram, me avisa que mando as fotos de novo.";

export async function aplicarTravas(p: EntradaTravas): Promise<SaidaTravas> {
  let r = p.resposta, focoId = p.focoId;
  const instrucoes: string[] = [], log: string[] = [];
  const marca = (nome: string, nova: string, instr?: string | null) => { log.push(`${nome}: "${r.slice(0, 120)}"`); r = nova; if (instr) instrucoes.push(instr); };

  const trocado = travaCarroTrocado({
    resposta: r, estoque: p.estoque, focoId,
    falasExternas: [p.userMessageBruta, ...p.falas.filter((f) => f.role === "user").map((f) => f.bruto), ...p.humanas],
  });
  if (trocado) marca("carro trocado", trocado.resposta);
  const apresentado = carroApresentado(r, p.estoque);
  if (apresentado && apresentado !== focoId) { log.push(`foco: ${focoId} → ${apresentado}`); focoId = apresentado; }

  const doEstoque = (id: string | null) => p.estoque.find((v) => v.id === id) ?? null;
  const assunto = travaAssunto({
    resposta: r, clienteAgora: p.clienteAgora, estoque: p.estoque, foco: doEstoque(p.focoId) ?? doEstoque(p.principal?.id ?? null),
    clienteAntes: p.falas.filter((f) => f.role === "user").map((f) => f.texto),
    agenteAntes: p.falas.filter((f) => f.role === "model").map((f) => f.texto),
  });
  if (assunto) { log.push(`assunto(${assunto.motivo})`); marca("carro do assunto", assunto.resposta, assunto.instrucao); }

  let foco = focoId ? p.carregado(focoId) : p.principal;
  if (!foco && focoId && /vistoria|cautelar|laudo|ipva|original|bat(?:ido|ida)|sinistro|leil|restri|detalhe|avaria|retoque|revis|manuten|dono|pneu|documenta/i.test(r)) foco = await p.buscarVeiculo(focoId);
  const textosDaLoja = [
    foco?.transcricao_vendedor, foco?.historico_manutencao, foco?.procedencia, (foco?.opcionais ?? []).join(". "), ...p.textosDaLoja,
    /^Gerente:/i.test(p.instrucaoPendente ?? "") ? p.instrucaoPendente : null,
    ...p.falas.filter((f) => /^\[Nota interna/.test(f.texto)).map((f) => f.texto), ...p.humanas,
  ].filter((t): t is string => typeof t === "string" && !!t.trim());

  const semBase = travaVistoriaIpva({
    resposta: r, clienteAgora: p.clienteAgora, assunto: [...p.falas.slice(-4).map((f) => f.texto), p.clienteAgora],
    fatos: { vistoria_cautelar: foco?.vistoria_cautelar, observacoes_vistoria: foco?.observacoes_vistoria, textosDaLoja },
  });
  if (semBase) marca(semBase.motivo, semBase.resposta, semBase.instrucao);

  const estado = travaEstado({ resposta: r, clienteAgora: p.clienteAgora, fatos: { ...(foco ?? {}), textosDaLoja } });
  if (estado) marca(`estado(${estado.motivo})`, estado.resposta, estado.instrucao);

  const km = travaKmAfirmado({ resposta: r, clienteAgora: p.clienteAgora, estoque: p.estoque, foco: foco ?? doEstoque(focoId), textosDaLoja });
  if (km) marca("km afirmado", km.resposta, km.instrucao);

  const presenca = travaPresenca({ resposta: r, clienteAgora: p.clienteAgora, clienteAntes: p.falas.filter((f) => f.role === "user").map((f) => f.texto) });
  if (presenca) marca("presença", presenca.resposta, presenca.instrucao);

  const reserva = travaReserva({ resposta: r, clienteAgora: p.clienteAgora });
  if (reserva) marca("reserva", reserva.resposta, reserva.instrucao);

  const fin = travaTrocaFinanciada({ resposta: r, clienteAgora: p.clienteAgora, agenteAntes: p.falas.filter((f) => f.role === "model").map((f) => f.texto) });
  if (fin) marca("troca financiada", fin.resposta, fin.instrucao);

  const convite = travaConviteHoje(r, p.situacao) ?? semConviteHojeSemHorario(semAbertaSemHorario(r, p.situacao) ?? r, p.situacao, p.clienteAgora) ?? semAbertaSemHorario(r, p.situacao);
  if (convite) marca("convite hoje", convite);

  const cidade = travaCidade(r, p.cidadeForte);
  if (cidade) marca("cidade", cidade);

  const retorno = semPromessaDeRetorno(r);
  if (retorno) marca("promessa de retorno", retorno);

  // Nada saiu agora: "Confere aí!" / "estão chegando" seria mentira.
  if (p.fotosJaEnviadas && !/\b(?:aqui em cima|acima|mais em cima)\b/i.test(r) || p.fotosJaEnviadas && /chegando|a caminho|segue|te mando agora|estou (?:te )?(?:mandando|enviando)/i.test(r)) {
    marca("fotos já enviadas", FOTOS_JA_ENVIADAS);
  }

  const carroOferta = (focoId ? p.carregado(focoId) : null) ?? p.principal;
  if (/\b(?:fotos?|v[íi]deos?)\b/i.test(r) && /\?/.test(r)) {
    const antes = carroOferta && p.midiaDoCarro ? await p.midiaDoCarro(carroOferta) : { foto: false, video: false };
    const ja = { foto: antes.foto || p.midiaNoTurno.foto, video: antes.video || p.midiaNoTurno.video };
    const meu = nomeModelo(carroOferta?.modelo);
    const oferta = travaOfertaMidia({
      resposta: r, ja, saiuAgora: p.midiaNoTurno.foto || p.midiaNoTurno.video,
      // "Quer ver as fotos do Onix?" com outro carro em foco é outra oferta.
      citaOutroCarro: (f) => { const ws = new Set(semAcento(f).split(/[^a-z0-9-]+/).map((w) => w.replace(/-/g, ""))); return p.estoque.some((v) => { const m = nomeModelo(v.modelo); return m.length >= 3 && m !== meu && ws.has(m); }); },
    });
    if (oferta) marca("oferta de mídia já enviada", oferta);
  }

  const passado = midiaAfirmadaNoPassado(r);
  if (!p.fotosJaEnviadas && (passado.video && !p.midiaNoTurno.video) || !p.fotosJaEnviadas && (passado.foto && !p.midiaNoTurno.foto)) {
    const ja = await p.midiaJaEnviada();
    const faltou = passado.video && !p.midiaNoTurno.video && !ja.video ? "o vídeo" : passado.foto && !p.midiaNoTurno.foto && !ja.foto ? "as fotos" : null;
    if (faltou) marca("mídia não enviada", `Quer que eu te mande ${faltou}?`);
  }
  return { resposta: r, focoId, instrucoes, log };
}
