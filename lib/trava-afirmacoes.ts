// O agente não afirma o que o cadastro não diz. Funções puras, testadas no
// replay das conversas reais (Carmatti, 29-30/11):
//  · "Já está realizada e em ordem!" / "vistoria em ordem" sem cautelar cadastrada
//  · "IPVA pago" quando só existe o VALOR do IPVA
//  · "Voyage automático 2018 por R$ 69.900" — dados do HB20S 2018 no nome do Voyage

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Quebra em frases sem partir "R$ 69.900" nem "1.6". */
export function frases(texto: string): string[] {
  return partes(texto).map((p) => p.f);
}
/** Frase + o separador que vem depois dela (quebra de linha = bolha, tem que sobreviver). */
function partes(texto: string): { f: string; sep: string }[] {
  const out: { f: string; sep: string }[] = [];
  for (const x of texto.trim().split(/((?<=[!?])\s+|\s*\n\s*|(?<=\.)\s+(?=[A-ZÀ-Ú]))/)) {
    if (x.trim()) out.push({ f: x.trim(), sep: " " });
    else if (out.length && x) out[out.length - 1].sep = /\n/.test(x) ? x : " ";
  }
  return out;
}
const junta = (ps: { f: string; sep: string }[]) => ps.map((p, i) => p.f + (i < ps.length - 1 ? p.sep : "")).join("");

// ─── 1 e 2. Vistoria/cautelar e IPVA ────────────────────────────────────────
export interface FatosCarro {
  vistoria_cautelar?: boolean | null;
  observacoes_vistoria?: string | null;
  /** Textos onde a loja pode ter dito algo: relato do vendedor, instruções da loja, fala/nota do gerente. */
  textosDaLoja: string[];
}

const RE_VISTORIA = /\b(?:vistoria\w*|cautelar|laudo)\b/;
const RE_RESULTADO = /\b(?:em ordem|em dia|aprovad[oa]|realizad[oa]|feit[oa]|limp[oa]|certinh[oa]|ok|sem (?:nenhum )?(?:detalhes?|apontamentos?|restric\w+|ressalvas?))\b/;
const RE_POSSE = /\b(?:tem|temos|possui|conta com|ja (?:tem|temos|fizemos)|passou (?:por|na|pela)|vem com|com)\b[^.!?]{0,25}\b(?:vistoria|cautelar|laudo)\b/;
const RE_INCERTO = /\b(?:vou|vamos|deixa eu|checar|checo|confirm(?:ar|o|ando)|verific\w+|perguntar|consultar|se (?:ja )?(?:tem|temos|foi|esta)|pode (?:ser feita|fazer|trazer|mandar)|nao (?:tem|temos|tenho|possui|sei|consta)|sem (?:vistoria|laudo|cautelar)|quando|caso|gerente)\b/;

/** Fala da loja que ainda não é resposta ("vou ver a cautelar", "não tem laudo"). */
const RE_LOJA_INCERTA = /\b(?:vou|vamos|checar|confirmar|verificar|perguntar|ver se|se (?:ja )?(?:tem|foi|esta)|nao (?:tem|temos|sei|foi|consta|ta|esta)|sem (?:vistoria|laudo|cautelar)|falta)\b/;

const RE_IPVA_QUITADO = /\bipva\b[^.!?]{0,25}\b(?:pag[oa]|quitad[oa]|em dia|ok|inclus[oa]|isent[oa]|certinho)\b|\b(?:pag[oa]|quitad[oa])\b[^.!?]{0,12}\bipva\b/;

export interface ResultadoTrava { resposta: string; instrucao: string | null; motivo: string }

/**
 * Tira da resposta a afirmação sobre vistoria/IPVA que nada na loja sustenta.
 * `assunto` = últimas falas (cliente + agente): "Já está realizada e em ordem!"
 * não cita a cautelar, quem cita é o turno anterior.
 * null = resposta pode sair como está.
 */
export function travaVistoriaIpva(p: {
  resposta: string; fatos: FatosCarro; clienteAgora: string; assunto: string[];
}): ResultadoTrava | null {
  const loja = [p.fatos.observacoes_vistoria ?? "", ...p.fatos.textosDaLoja].map(semAcento);
  const firme = (f: string) => !RE_LOJA_INCERTA.test(f) && !/\?/.test(f);
  const temResultado = loja.some((t) => frases(t).some((f) => RE_VISTORIA.test(f) && RE_RESULTADO.test(f) && firme(f)));
  const temCautelar = p.fatos.vistoria_cautelar === true || temResultado ||
    loja.some((t) => frases(t).some((f) => RE_POSSE.test(f) && firme(f)));
  const temIpva = loja.some((t) => frases(t).some((f) => RE_IPVA_QUITADO.test(f) && firme(f)));

  const perguntouVistoria = p.assunto.some((t) => RE_VISTORIA.test(semAcento(t)));
  const agoraVistoria = RE_VISTORIA.test(semAcento(p.clienteAgora));
  const agoraIpva = /\bipva\b/.test(semAcento(p.clienteAgora));

  let bloqueouVistoria = false, bloqueouIpva = false;
  const ficam: { f: string; sep: string }[] = [];
  for (const pt of partes(p.resposta)) {
    const { f } = pt;
    const n = semAcento(f);
    const pergunta = /\?\s*$/.test(f);
    // Vistoria: cita o laudo e afirma posse/resultado; ou resultado solto logo depois do assunto.
    const citaVistoria = RE_VISTORIA.test(n);
    const resultado = RE_RESULTADO.test(n);
    const solto = !citaVistoria && perguntouVistoria && /\b(?:ja (?:esta|foi)|esta|ta)\b[^.!?]{0,20}\b(?:realizad[oa]|feita|aprovad[oa]|em ordem)\b/.test(n);
    const afirmaVistoria = !pergunta && !RE_INCERTO.test(n) && ((citaVistoria && (resultado || RE_POSSE.test(n))) || solto);
    if (afirmaVistoria) {
      const soFeita = !/\b(?:em ordem|em dia|aprovad[oa]|limp[oa]|certinh[oa]|ok|sem (?:nenhum )?(?:detalhes?|apontamentos?|restric\w+|ressalvas?))\b/.test(n);
      const sustentada = temResultado || (temCautelar && soFeita);
      if (!sustentada) {
        bloqueouVistoria = true;
        // Tira só o item ("..., e vistoria sem detalhes." / "tem vistoria cautelar e está disponível").
        const sem = f
          .replace(/(?:\s*,\s*(?:e\s+)?|\s+e\s+)(?:com\s+)?(?:a\s+|o\s+)?(?:vistoria|laudo|cautelar)(?:\s+(?:cautelar|de vistoria))?\s+(?:est[áa]\s+|t[áa]\s+)?(?:sem (?:nenhum )?detalhes?|em ordem|em dia|aprovad[oa]|realizad[oa]|feit[oa]|ok)\b/i, "")
          .replace(/\b(?:tem|possui|conta com)\s+(?:a\s+|o\s+)?(?:vistoria|laudo)(?:\s+cautelar)?\s+e\s+(?=est[áa]|t[áa])/i, "")
          .trim();
        if (sem !== f && sem.length >= 20 && !RE_VISTORIA.test(semAcento(sem)) && !RE_RESULTADO.test(semAcento(sem).replace(/manutenc\w+ em dia/, ""))) ficam.push({ f: sem, sep: pt.sep });
        continue;
      }
    }
    if (!pergunta && RE_IPVA_QUITADO.test(n) && !RE_INCERTO.test(n) && !temIpva) {
      bloqueouIpva = true;
      // "...câmbio automático e IPVA pago." → tira só o item da lista.
      const sem = f
        .replace(/(?:\s*,\s*(?:e\s+)?|\s+e\s+)(?:com\s+)?(?:o\s+)?IPVA(?:\s+\d{4})?\s+(?:j[áa]\s+|est[áa]\s+|t[áa]\s+)*(?:pago|quitado|em dia|ok|incluso|isento)\b/i, "")
        .trim();
      if (sem !== f && !/ipva/i.test(sem) && sem.length >= 15) ficam.push({ f: sem.replace(/,([^,]*)$/, sem.includes(" e ") ? ",$1" : " e$1"), sep: pt.sep });
      continue;
    }
    ficam.push(pt);
  }
  if (!bloqueouVistoria && !bloqueouIpva) return null;

  const instr: string[] = [];
  const extra: string[] = [];
  if (bloqueouVistoria) {
    if (p.fatos.vistoria_cautelar === true) extra.push("A vistoria cautelar já foi realizada. O resultado eu preciso confirmar antes de te afirmar.");
    else extra.push("Sobre a vistoria cautelar, preciso confirmar aqui antes de te afirmar.");
    instr.push("Cliente quer saber da VISTORIA CAUTELAR do carro (tem? qual o resultado?). Não há dado no cadastro.");
  }
  if (bloqueouIpva && (agoraIpva || !ficam.length)) {
    extra.push("Se o IPVA tá pago, preciso confirmar aqui antes de te afirmar.");
    instr.push("Cliente quer saber se o IPVA do carro está PAGO. O cadastro não diz.");
  }
  // Ninguém perguntou da vistoria: sai a afirmação, não entra promessa no lugar.
  const vistoriaEspontanea = bloqueouVistoria && !agoraVistoria && !perguntouVistoria && ficam.length > 0;
  const entra = vistoriaEspontanea ? extra.filter((e) => !/cautelar/.test(e)) : extra;
  const instrFinal = vistoriaEspontanea ? instr.filter((i) => !/CAUTELAR/.test(i)) : instr;
  // Consulta antes da pergunta final, pra não quebrar o fecho da mensagem.
  const novas = entra.map((f) => ({ f, sep: " " }));
  const ultimaEhPergunta = ficam.length > 0 && /\?\s*$/.test(ficam[ficam.length - 1].f);
  const corpo = ultimaEhPergunta ? [...ficam.slice(0, -1), ...novas, ficam[ficam.length - 1]] : [...ficam, ...novas];
  return {
    resposta: junta(corpo),
    instrucao: instrFinal.length ? instrFinal.join(" · ") : null,
    motivo: [bloqueouVistoria && "vistoria", bloqueouIpva && "ipva"].filter(Boolean).join("+"),
  };
}

// ─── 3. Modelo/ano/preço/km têm que ser do MESMO carro ──────────────────────
export interface CarroEstoque {
  id: string; marca: string | null; modelo: string | null; ano?: number | null; ano_modelo?: number | null;
  preco_sugerido?: number | null; preco_de?: number | null; quilometragem_estimada?: number | null; cambio?: string | null;
}

const GENERICAS = new Set(["novo", "nova", "pick", "pick-up", "cabine", "grand", "super", "city", "new", "the", "moto", "flex", "aut", "land", "range"]);
/** "HB20S C.Style..." → "hb20s"; "T-Cross" → "tcross"; "208" e "C3" valem (têm dígito ou 2+ letras). */
export function nomeModelo(modelo: string | null | undefined): string {
  const t = semAcento(modelo ?? "").split(/[\s/]+/).find((w) => w.length >= 2 && !GENERICAS.has(w)) ?? "";
  return t.replace(/[^a-z0-9]/g, "");
}
const exibe = (modelo: string | null | undefined) =>
  (modelo ?? "").split(/[\s/]+/).find((w) => w.length >= 2 && !GENERICAS.has(semAcento(w))) ?? "carro";

const milhar = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
function dados(f: string) {
  const precos = [...f.matchAll(/R\$\s*(\d{1,3}(?:\.\d{3})+|\d{4,7})/g)].map((m) => milhar(m[1]));
  for (const m of f.matchAll(/R\$\s*(\d{2,3}(?:,\d)?)\s*mil\b/gi)) precos.push(milhar(m[1]) * 1000);
  const kms = [...f.matchAll(/(\d{1,3}(?:\.\d{3})+)\s*km/gi)].map((m) => milhar(m[1]));
  const kmsMil = [...f.matchAll(/(\d{1,3})\s*mil\s*(?:km|quil|rodad)/gi)].map((m) => Number(m[1]) * 1000);
  const anos = [...f.replace(/R\$\s*[\d.,]+/g, " ").matchAll(/\b(19[89]\d|20[0-3]\d)\b/g)].map((m) => Number(m[1]));
  return { precos, kms, kmsMil, anos };
}
const bateKm = (v: CarroEstoque, d: ReturnType<typeof dados>) => {
  const q = Number(v.quilometragem_estimada ?? 0);
  return d.kms.every((k) => k === q) && d.kmsMil.every((k) => Math.abs(k - q) <= 1000);
};
const batePreco = (v: CarroEstoque, d: ReturnType<typeof dados>) => {
  const por = Number(v.preco_sugerido ?? 0), de = Number(v.preco_de ?? 0);
  return d.precos.every((p) => p === por || (de > por && (p === de || p === de - por)));
};
const bateAno = (v: CarroEstoque, d: ReturnType<typeof dados>) =>
  d.anos.every((a) => a === Number(v.ano ?? 0) || a === Number(v.ano_modelo ?? 0));

/**
 * Frase que fala de UM modelo com preço/ano/km: existe um carro desse modelo com
 * TODOS esses dados? Se não, e os dados são (preço ou km exatos + outro dado) de
 * outro carro do pátio, reescreve a frase com o carro dono dos dados.
 * Conservador de propósito: preço que o cliente/gerente/anúncio falou não conta.
 */
export function travaCarroTrocado(p: {
  resposta: string; estoque: CarroEstoque[]; falasExternas: string[]; focoId?: string | null;
}): { resposta: string; carroId: string | null; motivo: string } | null {
  const porModelo = new Map<string, CarroEstoque[]>();
  for (const v of p.estoque) {
    const n = nomeModelo(v.modelo);
    if (n.length >= 2) porModelo.set(n, [...(porModelo.get(n) ?? []), v]);
  }
  const externas = p.falasExternas.join(" ");
  const ditoFora = new Set(dados(externas).precos);
  let carroId: string | null = null, motivo = "";
  let trocou = false;
  const ps = partes(p.resposta);
  const saida = ps.map(({ f }) => {
    const d = dados(f);
    // Precisa de 2+ dados numéricos: um número sozinho não identifica carro.
    if ((d.precos.length ? 1 : 0) + (d.anos.length ? 1 : 0) + (d.kms.length + d.kmsMil.length ? 1 : 0) < 2) return f;
    // Sem preço pode ser o carro DO CLIENTE ("uma Toro 2023 com 35 mil km é um excelente carro").
    if (!d.precos.length || d.precos.some((x) => ditoFora.has(x)) || d.precos.length > 1 && !/\bde R\$/.test(f)) return f;
    const palavras = new Set(semAcento(f).replace(/t-cross/g, "tcross").split(/[^a-z0-9-]+/).map((w) => w.replace(/-/g, "")));
    const citados = [...porModelo.keys()].filter((m) => palavras.has(m));
    if (citados.length !== 1) return f;
    const doModelo = porModelo.get(citados[0])!;
    const ok = (v: CarroEstoque) => batePreco(v, d) && bateAno(v, d) && bateKm(v, d);
    if (doModelo.some(ok)) return f;
    // Dono dos dados: bate em tudo que foi dito, com preço ou km exato.
    const auto = /autom/i.test(f);
    const donos = p.estoque.filter((v) => nomeModelo(v.modelo) !== citados[0] && ok(v) && (!auto || !v.cambio || /autom|cvt/i.test(v.cambio)));
    // Mesmo modelo com dados de dois carros: preço de um, ano/km do outro.
    const mistura = doModelo.length > 1 && doModelo.some((v) => d.precos.length && batePreco(v, d)) && doModelo.some((v) => !batePreco(v, d) && (d.anos.length ? bateAno(v, d) : bateKm(v, d)));
    const doFoco = donos.find((v) => v.id === p.focoId);
    const certos = doFoco ? [doFoco] : donos.length ? donos.slice(0, 2)
      : mistura ? doModelo.filter((v) => v.id === p.focoId || batePreco(v, d)).slice(0, 2) : [];
    if (!certos.length) return f;
    trocou = true;
    if (certos.length === 1) carroId = certos[0].id;
    motivo = `"${f.slice(0, 90)}" → ${certos.map((v) => v.modelo).join(" / ")}`;
    const ficha = (v: CarroEstoque) => {
      const ano = v.ano_modelo || v.ano;
      return `${exibe(v.modelo)}${auto && /autom|cvt/i.test(v.cambio ?? "") ? " automático" : ""}${ano ? ` ${ano}` : ""} por R$ ${Number(v.preco_sugerido).toLocaleString("pt-BR")}` +
        (v.quilometragem_estimada ? `, com ${Number(v.quilometragem_estimada).toLocaleString("pt-BR")} km` : "");
    };
    return `Temos ${certos.map(ficha).join(", e ")}.${/\?\s*$/.test(f) ? " Quer ver as fotos?" : ""}`;
  });
  return trocou ? { resposta: junta(saida.map((f, k) => ({ f, sep: ps[k].sep }))), carroId, motivo } : null;
}

/**
 * Carro que a resposta de fato apresenta: um único modelo citado, com preço
 * exato de um único carro. Serve pra conferir o veiculo_id_foco do modelo.
 */
export function carroApresentado(resposta: string, estoque: CarroEstoque[]): string | null {
  const palavras = new Set(semAcento(resposta).split(/[^a-z0-9-]+/).map((w) => w.replace(/-/g, "")));
  const citados = estoque.filter((v) => { const n = nomeModelo(v.modelo); return n.length >= 2 && palavras.has(n); });
  if (new Set(citados.map((v) => nomeModelo(v.modelo))).size !== 1) return null;
  const d = dados(resposta);
  if (!d.precos.length) return null;
  const batem = citados.filter((v) => batePreco(v, d) && bateAno(v, d));
  return batem.length === 1 ? batem[0].id : null;
}

// ─── 7. Agente não é da cidade do cliente, e cidade não é nome ──────────────
export function travaCidade(resposta: string, cidadeCliente: string | null): string | null {
  // "..., e sou de São Paulo capital." → o agente não é de lugar nenhum.
  let r = resposta.replace(/(?:,?[ \t]+e[ \t]+|(?<=[.!?][ \t])|^)(?:eu[ \t]+)?[Ss]ou d[eo][ \t]+[A-ZÀ-Ú][^.!?,\n]*[.!]?/g, (m) => (/[.!]$/.test(m) ? "." : ""));
  if (cidadeCliente) {
    const c = cidadeCliente.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    r = r.replace(new RegExp(`\\b(Prazer|Olá|Oi),?[ \\t]+${c}(?:[ \\t]+capital)?(?![a-zà-ú])`, "i"), "$1");
  }
  if (r === resposta) return null;
  r = r.replace(/[ \t]+\./g, ".").replace(/\.{2,}/g, ".").replace(/^\s*\.\s*/, "").trim();
  return r || null;
}
