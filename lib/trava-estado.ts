// Afirmação sobre o estado/histórico do carro só com base no cadastro. Caso real
// (APROVE, 30/11, Jetta GLI sem nenhum campo de estado): "Ele é totalmente
// original". Cada tema tem a SUA base: "manutenção em dia" não sustenta "todo
// revisado". Textos gerados por IA (pontos fortes, detalhes) não são base.
import { frases, partes, junta, semAcento } from "@/lib/trava-afirmacoes";

export interface FatosEstado {
  observacoes_vistoria?: string | null; historico_manutencao?: string | null; historico_sinistros?: string | null;
  restricoes_veiculo?: string | null; passou_leilao?: boolean | null; segundo_dono?: boolean | null;
  qtd_proprietarios?: number | null; estado_pneus?: string | null; procedencia?: string | null;
  textosDaLoja: string[];
}

const NEG = /\b(?:nao|vou|vamos|deixa eu|checar|confirm\w+|verific\w+|perguntar|se (?:e|tem|foi|esta)|preciso|caso)\b/;
const txt = (f: FatosEstado) => [f.observacoes_vistoria, f.historico_manutencao, f.procedencia, ...f.textosDaLoja].filter(Boolean).map((t) => semAcento(String(t)));
const diz = (f: FatosEstado, re: RegExp) => txt(f).some((t) => frases(t).some((s) => re.test(s) && !/\?|\b(?:vou|confirmar|verificar|nao sei)\b/.test(s)));

interface Tema { nome: string; afirma: RegExp; pergunta: RegExp; base: (f: FatosEstado) => boolean }
const R = (s: RegExp) => s.source;
const ORIG = /(?:(?:totalmente|todo|toda|100%|super|bem|inteiro|inteira)\s+)?original(?:zinh[oa]|issim[oa])?(?!\s+(?:de fabrica\s+)?(?:do|da|no|na)\b)/;
const TEMAS: Tema[] = [
  { nome: "originalidade", afirma: ORIG, pergunta: /original/, base: (f) => diz(f, /\boriginal/) },
  { nome: "batida/sinistro", afirma: /nunca (?:foi )?bat(?:ido|ida|eu)|sem (?:nenhuma )?(?:batidas?|sinistros?|colis\w+)|nao (?:foi bat|tem (?:nenhum )?(?:sinistro|batida))\w*|sem registro de (?:batida|sinistro)/, pergunta: /bat(?:ido|ida|eu)|sinistro|colis/,
    base: (f) => /nada consta|sem|nao|nunca|limpo/.test(semAcento(f.historico_sinistros ?? "")) || diz(f, /nunca (?:foi )?bat|sem (?:batida|sinistro)|nao (?:foi bat|tem sinistro)/) },
  { nome: "leilão/restrição", afirma: /(?:sem|nao tem|nunca (?:teve|passou (?:por|em)))\s+(?:nenhum[a]?\s+)?(?:passagem por |historico de )?(?:leilao|restric\w+|gravame|debitos?|multas?)|documenta\w+ (?:esta |ta |toda )?(?:em dia|ok|em ordem|regular\w*|certinha)/, pergunta: /leil|restri|debito|multa|documenta/,
    base: (f) => f.passou_leilao === false || /nada consta|sem|nao|livre/.test(semAcento(f.restricoes_veiculo ?? "")) || diz(f, /sem (?:leilao|restric|debito|multa)|documenta\w+ (?:em dia|ok)/) },
  { nome: "detalhes/pintura", afirma: /sem (?:nenhum )?(?:detalhes?|avarias?|retoques?|risc\w+|amassad\w+)|nao (?:tem|possui) (?:nenhum )?(?:detalhes?|avarias?|retoques?)/, pergunta: /detalhe|avaria|retoque|pintura|risco|amassad/,
    base: (f) => diz(f, /(?:sem|nao (?:possui|tem)) (?:nenhum )?(?:detalhe|avaria|retoque|amassad|risc)/) },
  { nome: "revisões", afirma: /(?:todo|toda|totalmente|tudo) revisad[oa]|(?:foi |esta |ta |recem )revisad[oa]|revis\w+ (?:todas )?(?:em dia|feitas|na concessionaria)/, pergunta: /revis/,
    base: (f) => diz(f, /revis(?:ad|oes|ao)/) },
  { nome: "manutenção", afirma: /manutenc\w+ (?:esta |ta |toda )?(?:em dia|ok|em ordem)/, pergunta: /manuten/, base: (f) => diz(f, /manutenc\w+.{0,12}(?:em dia|ok|em ordem|feita)/) },
  { nome: "número de donos", afirma: /(?:unico|um so|1) dono|de um dono so/, pergunta: /\bdono/, base: (f) => f.segundo_dono === false || f.qtd_proprietarios === 1 || diz(f, /unico dono/) },
  { nome: "pneus", afirma: /(?<!com )pneus (?:esta\w* |tao |sao |todos |estao )*(?:nov\w+|zer\w+|em (?:otimo|bom) estado|seminov\w+)|(?:e|,|km,?) com (?:os )?(?:4 |quatro )?pneus (?:nov|zer)\w+/, pergunta: /pneu/,
    base: (f) => /nov|zer|bom|otimo/.test(semAcento(f.estado_pneus ?? "")) || diz(f, /pneus?.{0,15}(?:nov|zer|bom|otimo)/) },
];
/** Fala do carro DO CLIENTE: não é afirmação sobre o nosso. */
const DO_CLIENTE = /\b(?:seu|sua|seus|suas|teu|tua|o que voce (?:disse|falou)|isso valoriza)\b/;

export function travaEstado(p: { resposta: string; fatos: FatosEstado; clienteAgora: string }): { resposta: string; instrucao: string | null; motivo: string } | null {
  const cli = semAcento(p.clienteAgora);
  const barrados = new Set<string>();
  let ficam: { f: string; sep: string }[] = [];
  for (const pt of partes(p.resposta)) {
    let f = pt.f, cai = false;
    if (!/\?\s*$/.test(f) && !DO_CLIENTE.test(semAcento(f))) {
      for (const t of TEMAS) {
        const n = semAcento(f);
        const m = n.match(t.afirma);
        if (!m || t.base(p.fatos)) continue;
        // "não é original", "vou confirmar se..." antes da afirmação: não é afirmação.
        // ("não tem sinistro" já é a própria afirmação, por isso só o que vem ANTES.)
        if (NEG.test(n.slice(0, m.index))) continue;
        barrados.add(t.nome);
        // semAcento só tira diacrítico combinante de letra latina: índices batem 1:1.
        const a = m.index!, b = a + m[0].length;
        let ini = f.slice(0, a), fim = f.slice(b);
        // "Ele é ORIGINAL, com 59 km" → "Ele tem 59 km"
        const comTem = /\s(?:é|está|tá)\s*$/i.test(ini) && /^\s*(?:,\s*com|\s+com|,?\s+e\s+(?:tem|está com|tá com))\s+/i.test(fim);
        if (comTem) f = ini.replace(/\s(?:é|está|tá)\s*$/i, "") + " tem " + fim.replace(/^\s*(?:,\s*com|\s+com|,?\s+e\s+(?:tem|está com|tá com))\s+/i, "");
        else if (/(?:,|\se)\s*(?:com\s+|é\s+|está\s+|tá\s+|os\s+|de\s+|é\s+de\s+)?$/i.test(ini) && /^\s*(?:[.,!]|\se\s|$)/.test(fim)) f = ini.replace(/\s*(?:,|\se)\s*(?:com\s+|é\s+|está\s+|tá\s+|os\s+|de\s+|é\s+de\s+)?$/i, "") + fim;
        else { cai = true; break; }
      }
    }
    if (!cai) ficam.push({ f: f.trim(), sep: pt.sep });
  }
  if (!barrados.size) return null;
  ficam = ficam.filter((x) => /[a-zà-ú]{2}/i.test(x.f));
  const perguntados = TEMAS.filter((t) => barrados.has(t.nome) && t.pergunta.test(cli)).map((t) => t.nome);
  const consulta = perguntados.length || !ficam.length ? perguntados.length ? perguntados : [...barrados] : [];
  if (consulta.length) {
    const nova = { f: `Sobre ${consulta.join(" e ")}, preciso confirmar aqui antes de te afirmar.`, sep: " " };
    const ult = ficam[ficam.length - 1];
    ficam = ult && /\?\s*$/.test(ult.f) ? [...ficam.slice(0, -1), nova, ult] : [...ficam, nova];
  }
  return { resposta: junta(ficam), instrucao: consulta.length ? `Cliente quer saber do carro: ${consulta.join(", ")}. O cadastro não informa.` : null, motivo: [...barrados].join("+") };
}
