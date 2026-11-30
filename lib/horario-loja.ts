// Lê o horario_funcionamento cadastrado ("Seg a Sex das 8h às 18hs, Sab das 8h
// às 12hrs") e responde se a loja abre num dia. Caso real (APROVE, domingo
// 29/11): "Consegue passar aqui na loja hoje?" com a loja fechada — o prompt
// tinha a regra e o dia da semana, e o modelo convidou mesmo assim.
import { feriadoNacional } from "@/lib/feriados-br";

const TZ = "America/Sao_Paulo";
const NOMES = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const DIA: Record<string, number> = { dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6 };
export type Faixa = { abre: number; fecha: number };
export type Semana = Map<number, Faixa>;

/** null = não cadastrado ou não deu pra entender (aí ninguém afirma nada). */
export function lerHorario(texto: string | null | undefined): Semana | null {
  const t = (texto ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (!t.trim()) return null;
  const semana: Semana = new Map();
  const D = "(dom|seg|ter|qua|qui|sex|sab)\\w*(?:-feira)?";
  const H = "(\\d{1,2})(?:[:h](\\d{2}))?\\s*(?:hrs?|hs|h|horas)?";
  const re = new RegExp(`${D}(?:\\s*(?:a|ate|-)\\s*${D})?\\s*:?\\s*(?:das|de)?\\s*${H}\\s*(?:as|a|ate|-)\\s*${H}`, "g");
  for (const m of t.matchAll(re)) {
    const ini = DIA[m[1]], fim = m[2] ? DIA[m[2]] : ini;
    const faixa = { abre: Number(m[3]) + Number(m[4] ?? 0) / 60, fecha: Number(m[5]) + Number(m[6] ?? 0) / 60 };
    if (faixa.fecha <= faixa.abre) return null;
    for (let d = ini, i = 0; i < 7; d = (d + 1) % 7, i++) { semana.set(d, faixa); if (d === fim) break; }
  }
  return semana.size ? semana : null;
}

function partes(agora: Date) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(agora);
  const n = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return { ano: n("year"), mes: n("month"), dia: n("day"), hora: n("hour") + n("minute") / 60 };
}

/** Faixa do dia `somar` dias à frente de hoje (SP); null = fechada. */
export function faixaDoDia(semana: Semana, agora: Date, somar = 0): { faixa: Faixa | null; nome: string; motivo: string } {
  const { ano, mes, dia } = partes(agora);
  const d = new Date(Date.UTC(ano, mes - 1, dia + somar));
  const feriado = feriadoNacional(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  const nome = NOMES[d.getUTCDay()];
  return { faixa: feriado ? null : semana.get(d.getUTCDay()) ?? null, nome, motivo: feriado ? `feriado (${feriado})` : nome };
}

export interface SituacaoLoja { conhecida: boolean; abertaHoje: boolean | null; proximoDia: string | null; texto: string }
const h = (n: number) => `${Math.floor(n)}h${n % 1 ? String(Math.round((n % 1) * 60)).padStart(2, "0") : ""}`;

/** Situação de hoje, calculada no código — o modelo não precisa deduzir. `abertaHoje` = ainda dá pra vir hoje. */
export function situacaoLoja(horario: string | null | undefined, agora: Date = new Date()): SituacaoLoja {
  const semana = lerHorario(horario);
  if (!semana) {
    return {
      conhecida: false, abertaHoje: null, proximoDia: null,
      texto: horario?.trim() ? "" :
        "HORÁRIO DA LOJA: NÃO CADASTRADO. ⛔ Não afirme que a loja está aberta ou fechada, nem horário, nem que abre hoje/domingo/feriado. Se perguntarem, diga só que vai confirmar o horário (sem 'já te aviso' nem 'te retorno') e use precisa_instrucao. Pra visita, pergunte o dia, sem sugerir hoje.",
    };
  }
  const { hora } = partes(agora);
  const hoje = faixaDoDia(semana, agora);
  let proximoDia: string | null = null;
  for (let i = 1; i <= 7 && !proximoDia; i++) {
    const x = faixaDoDia(semana, agora, i);
    if (x.faixa) proximoDia = i === 1 ? `amanhã (${x.nome})` : x.nome;
  }
  const aberta = !!hoje.faixa && hora < hoje.faixa.fecha;
  const texto = !hoje.faixa
    ? `SITUAÇÃO AGORA: hoje (${hoje.motivo}) a loja NÃO ABRE. ⛔ Não convide pra hoje. Próximo dia aberto: ${proximoDia}.`
    : !aberta
      ? `SITUAÇÃO AGORA: a loja JÁ FECHOU hoje (${h(hoje.faixa.fecha)}). ⛔ Não convide pra hoje. Próximo dia aberto: ${proximoDia}.`
      : `SITUAÇÃO AGORA: hoje (${hoje.nome}) a loja abre das ${h(hoje.faixa.abre)} às ${h(hoje.faixa.fecha)}.`;
  return { conhecida: true, abertaHoje: aberta, proximoDia, texto };
}

const RE_CONVITE_HOJE = /\b(?:passar?|passe|passa|passada|vir|vem|venha|visita\w*|te (?:espero|aguardo)|estamos (?:aqui|abertos)|consegue|quer|pode)\b[^.!?\n]{0,60}\b(?:hoje|agora)\b|\bhoje\b[^.!?\n]{0,40}\b(?:passar|vir|vem|visita\w*|te (?:espero|aguardo)|estamos abertos)\b/i;
const RE_VISITA = /\b(?:loja|aqui|visita\w*|passar?|passe|passada|vir|vem|venha|espero|aguardo)\b/i;

/** Convite pra hoje com a loja fechada → convite pro próximo dia aberto. null = resposta ok. */
export function travaConviteHoje(resposta: string, s: SituacaoLoja): string | null {
  if (s.abertaHoje !== false || !s.proximoDia) return null;
  let mudou = false;
  // Split com captura: o separador (quebra de linha = bolha) volta igual.
  const r = resposta.split(/((?<=[.!?])\s+|\n+)/).map((f) => {
    if (/n[ãa]o (?:abr|estamos|funciona|atend)|fechad|fechou|amanh[ãa]/i.test(f)) return f;
    if (!RE_CONVITE_HOJE.test(f) || !RE_VISITA.test(f)) return f;
    mudou = true;
    return `Hoje a loja tá fechada. Fica bom pra você passar aqui ${s.proximoDia}?`.replace(/aqui (domingo|s[áa]bado)/, "aqui no $1").replace(/aqui (\w+-feira)/, "aqui na $1");
  }).join("");
  return mudou ? r : null;
}

/** Loja SEM horário cadastrado: a IA não sugere "hoje" por conta própria (Bonitão, domingo: "Prefere vir hoje?"). */
export function semConviteHojeSemHorario(resposta: string, s: SituacaoLoja, clienteAgora: string): string | null {
  if (s.conhecida || !s.texto || /\b(?:hoje|hj|agora)\b/i.test(clienteAgora) && !/\?/.test(clienteAgora)) return null;
  let mudou = false;
  const r = resposta.split(/((?<=[.!?])\s+|\n+)/).map((f) => {
    if (!RE_CONVITE_HOJE.test(f) && !/\b(?:prefere|quer|consegue|pode)\b[^.!?]{0,20}\b(?:vir|passar)\b[^.!?]{0,15}\bhoje\b/i.test(f)) return f;
    if (!RE_VISITA.test(f) || /n[ãa]o (?:abr|funciona)|fechad/i.test(f)) return f;
    mudou = true;
    return "Que dia fica bom pra você passar aqui?";
  }).join("");
  return mudou ? r.replace(/(Que dia fica bom pra você passar aqui\?\s*)+/g, "Que dia fica bom pra você passar aqui? ").trim() : null;
}

/** Sem horário cadastrado, "pode vir que estamos por aqui" afirma que está aberta. Tira a frase. */
export function semAbertaSemHorario(resposta: string, s: SituacaoLoja): string | null {
  if (s.conhecida || !s.texto) return null;
  const ABERTA = /\bestamos\s+(?:por\s+aqui|aqui|abert\w+)|\b(?:loja|gente)\s+(?:est[áa]|t[áa])\s+abert|\babert[oa]s?\s+(?:hoje|at[ée]|agora)/i;
  let tirou = false;
  // Split com captura: separador (quebra de linha = bolha) volta igual.
  const r = resposta.split(/((?<=[.!?])\s+|\n+)/).filter((f) => {
    if (!ABERTA.test(f) || /\?\s*$/.test(f) || /\b(?:confirm|verific|chec)\w*/i.test(f)) return true;
    tirou = true;
    return false;
  }).join("").trim();
  if (!tirou) return null;
  return /\b(?:confirm|verific|chec)\w*/i.test(r) ? r : `${r} Preciso confirmar o horário da loja.`.trim();
}
