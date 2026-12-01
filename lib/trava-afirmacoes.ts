// O agente não afirma o que o cadastro não diz. Funções puras, testadas no
// replay das conversas reais (Carmatti, 29-30/11):
//  · "Já está realizada e em ordem!" / "vistoria em ordem" sem cautelar cadastrada
//  · "IPVA pago" quando só existe o VALOR do IPVA
//  · "Voyage automático 2018 por R$ 69.900" — dados do HB20S 2018 no nome do Voyage

export const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Quebra em frases sem partir "R$ 69.900" nem "1.6". */
export function frases(texto: string): string[] {
  return partes(texto).map((p) => p.f);
}
/** Frase + o separador que vem depois dela (quebra de linha = bolha, tem que sobreviver). */
export function partes(texto: string): { f: string; sep: string }[] {
  const out: { f: string; sep: string }[] = [];
  for (const x of texto.trim().split(/((?<=[!?])\s+|\s*\n\s*|(?<=\.)\s+(?=[A-ZÀ-Ú]))/)) {
    if (x.trim()) out.push({ f: x.trim(), sep: " " });
    else if (out.length && x) out[out.length - 1].sep = /\n/.test(x) ? x : " ";
  }
  return out;
}
export const junta = (ps: { f: string; sep: string }[]) => ps.map((p, i) => p.f + (i < ps.length - 1 ? p.sep : "")).join("");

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

const RE_IPVA_QUITADO = /\bipva\b[^.!?]{0,25}\b(?:pag[oa]|quitad[oa]|em dia|em ordem|ok|inclus[oa]|isent[oa]|certinho|regular\w*|zerad[oa]|liquidad[oa]|acertad[oa]|resolvid[oa]|sem (?:debitos?|pendencias?)|atualizad[oa]|feito|vence|venceu)\b|\b(?:pag[oa]|quitad[oa])\b[^.!?]{0,12}\bipva\b/;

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
    // IPVA por sentido, não por lista de palavras: fora o VALOR, qualquer afirmação
    // ("em ordem", "regular", "quitado"...) precisa de base (APROVE 30/11: "IPVA em ordem").
    if (!pergunta && /\bipva\b/.test(n) && !RE_INCERTO.test(n) && !temIpva && !(/r\$\s*\d/.test(n) && !RE_IPVA_QUITADO.test(n))) {
      bloqueouIpva = true;
      // "...câmbio automático e IPVA pago." → tira só o item da lista.
      const sem = f
        .replace(/(?:\s*,\s*(?:e\s+)?|\s+e\s+)(?:com\s+)?(?:o\s+)?IPVA\b[^,.!?]*/i, "")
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
  preco_sugerido?: number | null; preco_de?: number | null; quilometragem_estimada?: number | null; cambio?: string | null; status_venda?: string | null;
}

/** Há carro cadastrado com o ano no lugar do modelo. ("2008" da Peugeot fica de fora: ambíguo.) */
const EH_ANO = /^(?:19|20)\d{2}$/;
const GENERICAS = new Set(["novo", "nova", "pick", "pick-up", "cabine", "grand", "super", "city", "new", "the", "moto", "sedan", "hatch", "suv", "picape", "pickup", "flex", "aut", "land", "range"]);
/** "HB20S C.Style..." → "hb20s"; "T-Cross" → "tcross"; "208" e "C3" valem (têm dígito ou 2+ letras). */
export function nomeModelo(modelo: string | null | undefined): string {
  const t = semAcento(modelo ?? "").split(/[\s/]+/).find((w) => w.length >= 2 && !GENERICAS.has(w) && !EH_ANO.test(w)) ?? "";
  return t.replace(/[^a-z0-9]/g, "");
}
const exibe = (modelo: string | null | undefined) =>
  (modelo ?? "").split(/[\s/]+/).find((w) => w.length >= 2 && !GENERICAS.has(semAcento(w)) && !EH_ANO.test(w)) ?? "carro";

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
    // Uma frase pode apresentar vários carros ("um Gol 2013 por R$ 36.900 e um Gol
    // Joy 2018 por R$ 48.900" — Bonitão 5a4cf6f9): cada oferta é checada sozinha.
    // Oferta sem nome herda o modelo da anterior: "temos a Master 2021 por X, a Furgão 2022 por Y".
    let herdado: string | null = null;
    return ofertas(f, porModelo).map((o) => {
      const m = modelosNoTexto(o, porModelo);
      if (m.length === 1) herdado = m[0]; else if (m.length > 1) herdado = null;
      return checaOferta(o, herdado);
    }).join("");
  });
  // "Temos duas opções de Gol: ..." deixa de valer quando uma delas era outro carro.
  return trocou ? { resposta: junta(saida.map((f, k) => ({ f: f.replace(/\b(?:Temos|Tenho)\s+(?:\d|duas|tr[êe]s|quatro|algumas)\s+op[çc][õo]es\s+d[eo]\s+[\wÀ-ú-]+:\s*/i, "Temos "), sep: ps[k].sep }))), carroId, motivo } : null;

  function checaOferta(f: string, modelo: string | null): string {
    const d = dados(f);
    const n = semAcento(f);
    // Só oferta: preço do carro. Entrada, troca, parcela, FIPE e desconto são outro assunto.
    if (!d.precos.length || /\b(?:entrada|parcel\w*|fipe|financi\w*|desconto|diferenca|volta|proposta|\d+x|seu|sua)\b/.test(n)) return f;
    if (d.precos.some((x) => x < 8000 || ditoFora.has(x))) return f;
    if (d.precos.length > 1 && !/\bde\s+r\$/.test(n)) return f;
    if (!modelo) return f;
    const citados = [modelo];
    const doModelo = porModelo.get(modelo)!;
    const ok = (v: CarroEstoque) => batePreco(v, d) && bateAno(v, d) && bateKm(v, d);
    if (doModelo.some(ok)) return f;
    const vende = (v: CarroEstoque) => !v.status_venda || v.status_venda === "DISPONIVEL";
    const auto = /autom/.test(n);
    const doisDados = (d.anos.length ? 1 : 0) + (d.kms.length + d.kmsMil.length ? 1 : 0) >= 1;
    const donos = !doisDados ? [] : p.estoque.filter((v) => vende(v) && nomeModelo(v.modelo) !== citados[0] && ok(v) && (!auto || !v.cambio || /autom|cvt/i.test(v.cambio)));
    const doFoco = donos.find((v) => v.id === p.focoId);
    const disp = doModelo.filter(vende);
    const porPreco = disp.filter((v) => batePreco(v, d));
    const porAno = d.anos.length ? disp.filter((v) => bateAno(v, d)) : [];
    // Ordem: dono dos dados → mesmo modelo pelo preço (ano/km trocados) → pelo ano
    // (preço errado) → os carros desse modelo que existem (dado inventado).
    const certos = doFoco ? [doFoco] : (donos.length ? donos : porPreco.length ? porPreco : porAno.length ? porAno : disp).slice(0, 2);
    if (!certos.length) return f;
    trocou = true;
    if (certos.length === 1 && ofertas(p.resposta, porModelo).filter((x) => dados(x).precos.length).length === 1) carroId = certos[0].id;
    motivo = `"${f.slice(0, 90)}" → ${certos.map((v) => v.modelo).join(" / ")}`;
    const ficha = (v: CarroEstoque) => {
      const ano = v.ano_modelo || v.ano;
      return `${exibe(v.modelo)}${auto && /autom|cvt/i.test(v.cambio ?? "") ? " automático" : ""}${ano ? ` ${ano}` : ""} por R$ ${Number(v.preco_sugerido).toLocaleString("pt-BR")}` +
        (v.quilometragem_estimada ? `, com ${Number(v.quilometragem_estimada).toLocaleString("pt-BR")} km` : "");
    };
    const texto = [...new Set(certos.map(ficha))].join(", e ");
    // Oferta no meio da frase mantém o conector; frase inteira vira "Temos X".
    const con = f.match(/^\s*(?:(?:,\s*)?e\s+|,\s*|ou\s+)?(?:tamb[ée]m\s+)?(?:tem(?:os)?\s+)?(?:o|a|um|uma)?\s*/i)?.[0] ?? "";
    const meio = con.trim() !== "" && /^\s*(?:,|e\b|ou\b)/i.test(con);
    const fecha = f.match(/[.!?]\s*$/)?.[0].trim() ?? "";
    if (meio) return `${/^\s*,/.test(con) ? ", " : " e "}${texto}${fecha ? "." : ""}`;
    return `Temos ${texto}${fecha ? "." : ""}${fecha === "?" ? " Quer ver as fotos?" : ""}`;
  }
}

type PorModelo = Map<string, CarroEstoque[]>;
const palavrasDe = (f: string) => semAcento(f).split(/[^a-z0-9-]+/).map((w) => w.replace(/-/g, ""));
function modelosNoTexto(f: string, por: PorModelo): string[] {
  const ws = new Set(palavrasDe(f));
  return [...por.keys()].filter((m) => ws.has(m));
}
/** Parte a frase em ofertas: cada menção a modelo do estoque abre uma, desde que a anterior já tenha preço ou ano. */
export function ofertas(f: string, por: PorModelo): string[] {
  const cortes: number[] = [];
  for (const m of f.matchAll(/[A-Za-zÀ-ú0-9][A-Za-zÀ-ú0-9-]*/g)) {
    if (!por.has(semAcento(m[0]).replace(/-/g, ""))) continue;
    const ini = cortes.length ? cortes[cortes.length - 1] : 0;
    if (!/R\$\s*\d|\b(?:19|20)\d\d\b/.test(f.slice(ini, m.index))) continue;
    // recua pra levar junto o conector: ", e um ", " e o ", " ou a "
    const con = f.slice(0, m.index).match(/(?:,\s*|\s+)?(?:(?:e|ou)\s+)?(?:tamb[ée]m\s+)?(?:(?:tem|temos)\s+)?(?:(?:o|a|um|uma)\s+)?(?:[A-Z][\wÀ-ú-]*\s+)?$/)?.[0] ?? "";
    cortes.push(m.index! - con.length);
  }
  // Lista do mesmo modelo: ", a Furgão 2022 de R$..." / " e uma 2017 por R$..." depois de um preço.
  for (const m of f.matchAll(/(?:,\s*(?:e\s+)?|\s+(?:e|ou)\s+)(?:o|a|um|uma|outr[oa])\s+(?=[^,!?]{0,70}R\$)/g)) {
    const antes = Math.max(0, ...cortes.filter((x) => x < m.index!));
    if (/R\$\s*\d/.test(f.slice(antes, m.index)) && !cortes.some((x) => Math.abs(x - m.index!) <= 3)) cortes.push(m.index!);
  }
  cortes.sort((x, y) => x - y);
  const out: string[] = []; let a = 0;
  for (const c of cortes) { if (c > a) out.push(f.slice(a, c)); a = c; }
  out.push(f.slice(a));
  return out;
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

// ─── 8. "Zero km" / "pouco rodado" só com km que sustente ───────────────────
// Caso real (APROVE, direct, 01/12): "o LT Turbo 2025 é zero praticamente" com
// quilometragem_estimada = 51.966. Mesma resolução de carro da trava 3 (modelo
// citado na frase → carros desse modelo), mais versão/ano quando a frase não
// diz o modelo; sem pista, o carro em foco.
const VERBO_KM = "(?:(?:esta com|ta com|anda com|conta com|e|sao|esta|estao|ta|fica|ficou|anda|parece|veio|tem|possui|apresenta|com)\\s+)?(?:(?:um|uma|muito|bem|super)\\s+)?(?:(?:carro|veiculo)\\s+)?";
const RE_ALEGA_KM = new RegExp(
  `${VERBO_KM}(?:` +
  `(?<zero>zero\\s*-?\\s*km|(?<![\\d.,])0\\s*km|(?:um\\s+)?carro\\s+zero)(?:\\s+praticamente)?` +
  `|(?<perto>zero\\s+praticamente|praticamente\\s+(?:zero|novo(?:zinh[oa])?)(?:\\s*km)?|quase\\s+(?:zero|novo)(?:\\s*km)?|semi-?\\s*zero)` +
  `|(?<pouco>(?:muito\\s+|bem\\s+|super\\s+)?pouc[oa]s?\\s+(?:rodad[oa]s?|usad[oa]s?|uso|km|quilometragem|rodagem)|pouquissim[oa]\\s+(?:uso|rodad\\w+|km|quilometragem)|baix(?:o|a|issim[oa])\\s+(?:km|quilometragem|rodagem)|(?:km|quilometragem|rodagem)\\s+(?:muito\\s+)?baix(?:a|o|issim[oa])|rodou\\s+pouco|quase\\s+sem\\s+uso)` +
  `)\\b`, "g");
/** Outro assunto: "entrada zero", "IPVA zero", "interior zero km", "zero detalhes". */
const RE_ZERO_OUTRO = /\b(?:entrada|taxa|taxas|ipva|juros|detalhes?|arranh\w+|risc\w+|amassad\w+|burocracia|custo|multas?|debitos?|pendenc\w+|desconto|parcelas?|tarifa|iof|tac|pneus?|bateria|interior|bancos?|estofad\w+|painel|motor|som|pintura|lataria|volante|suspensao|freios?|transmissao|cambio|ar condicionado|multimidia|couro|retoques?)\b/;
const RE_NEGA_KM = /\b(?:nao|nunca|sem|jamais|nem|longe de|dificil|improvavel)\b/;
const RE_HIPOTESE_KM = /\b(?:procur\w+|busc\w+|quer\w*|queria|prefer\w+|interess\w+|se voce|caso|igual|parecid\w+|tipo|voce (?:disse|falou)|pergunt\w+|pedi\w*)\b/;
const RE_DO_CLIENTE_KM = /\b(?:seu|sua|seus|suas|teu|tua|meu|minha)\b/;
const FEMININOS = new Set(["strada", "saveiro", "hilux", "ranger", "s10", "frontier", "montana", "toro", "amarok", "kombi", "master", "spin", "sprinter"]);

type CarroKm = CarroEstoque & { versao?: string | null };
const kmDe = (v: CarroEstoque) => (v.quilometragem_estimada == null ? null : Number(v.quilometragem_estimada));
const fmtKm = (n: number) => n.toLocaleString("pt-BR");

/** O cadastro sustenta a alegação? zero: ≤100 km · "praticamente zero/novo": ≤1.000 km ·
 *  pouco rodado: ≤8.000 km por ano de uso (mín. 1 ano) e ≤50.000 km no total. Descrição da loja vale. */
function kmSustenta(tipo: "zero" | "perto" | "pouco", v: CarroEstoque, lojaDiz: boolean, anoAtual: number): boolean {
  if (lojaDiz) return true;
  const km = kmDe(v);
  if (km == null) return false;
  if (tipo === "zero") return km <= 100;
  if (tipo === "perto") return km <= 1000;
  const idade = Math.max(1, anoAtual - Number(v.ano_modelo || v.ano || anoAtual));
  return km <= Math.min(50000, 8000 * idade);
}

/** Carros de que o TRECHO fala. Modelo: o do trecho; sem modelo, o da frase inteira. Versão/ano separam os carros. `multi` = citou mais de um modelo. */
function carrosDaFrase(frase: string, trecho: string, estoque: CarroKm[], foco: CarroKm | null): { cars: CarroKm[]; multi: boolean } {
  const modelosEm = (t: string) => {
    const ws = new Set(palavrasDe(t)); const out = new Map<string, CarroKm[]>();
    for (const v of estoque) { const m = nomeModelo(v.modelo); if (m.length >= 2 && ws.has(m)) out.set(m, [...(out.get(m) ?? []), v]); }
    return out;
  };
  const noTrecho = modelosEm(trecho);
  const doModelo = noTrecho.size ? noTrecho : modelosEm(frase);
  const tw = new Set(palavrasDe(trecho));
  const anos = [...trecho.matchAll(/\b(19[89]\d|20[0-3]\d)\b/g)].map((m) => Number(m[1]));
  const temAno = (v: CarroKm) => anos.includes(Number(v.ano)) || anos.includes(Number(v.ano_modelo));
  if (doModelo.size >= 2) return { cars: [...doModelo.values()].flat(), multi: true };
  const pool = doModelo.size === 1 ? [...doModelo.values()][0] : estoque;
  const pontos = (v: CarroKm) =>
    semAcento(`${v.versao ?? ""} ${v.modelo ?? ""}`).split(/[^a-z0-9]+/).filter((w, i, a) => w.length >= 2 && !GENERICAS.has(w) && !/^\d+$/.test(w) && a.indexOf(w) === i && w !== nomeModelo(v.modelo)).filter((w) => tw.has(w)).length
    + (temAno(v) ? 1 : 0);
  const ps = pool.map((v) => ({ v, p: pontos(v) }));
  const top = Math.max(0, ...ps.map((x) => x.p));
  let cars = top > 0 ? ps.filter((x) => x.p === top).map((x) => x.v) : doModelo.size === 1 ? pool : [];
  if (foco && (!cars.length || cars.some((v) => v.id === foco.id))) cars = [foco];
  return { cars, multi: false };
}

/**
 * Tira da resposta "zero km / pouco rodado" que o cadastro não confirma. Reescreve com
 * o km real do carro certo; sem km (ou vários carros na frase), só remove a alegação.
 */
export function travaKmAfirmado(p: {
  resposta: string; clienteAgora: string; estoque: CarroKm[]; foco: CarroKm | null; textosDaLoja: string[]; anoAtual?: number;
}): ResultadoTrava | null {
  const anoAtual = p.anoAtual ?? new Date().getFullYear();
  const loja = p.textosDaLoja.map(semAcento);
  const lojaFirma = (tipo: "zero" | "perto" | "pouco") => loja.some((t) => frases(t).some((s) => {
    if (/\?|\b(?:vou|confirmar|verificar|nao sei)\b/.test(s)) return false;
    RE_ALEGA_KM.lastIndex = 0;
    const m = RE_ALEGA_KM.exec(s);
    return !!m && !RE_NEGA_KM.test(s.slice(Math.max(0, m.index - 25), m.index)) && (tipo === "pouco" || !!m.groups?.zero || !!m.groups?.perto);
  }));
  const vende = (v: CarroKm) => !v.status_venda || v.status_venda === "DISPONIVEL";
  const estoque = p.estoque.filter(vende).length ? p.estoque.filter(vende) : p.estoque;
  const ponto = (s: string) => (/[.!?]\s*$/.test(s) ? s : s + ".");

  let mexeu = false, semKm = false;
  const ficam: { f: string; sep: string }[] = [];
  for (const pt of partes(p.resposta)) {
    const { f } = pt;
    const n = semAcento(f);
    RE_ALEGA_KM.lastIndex = 0;
    const m = !/\?\s*$/.test(f) && !RE_DO_CLIENTE_KM.test(n) ? RE_ALEGA_KM.exec(n) : null;
    if (!m) { ficam.push(pt); continue; }
    const a = m.index, b = a + m[0].length;
    const antes = n.slice(0, a);
    const clausula = antes.split(/[.,;:!?]/).pop() ?? "";
    // Outro assunto, negação ("não temos"), hipótese ("procura zero km?"): não é afirmação sobre o carro.
    if (RE_NEGA_KM.test(clausula) || RE_HIPOTESE_KM.test(clausula) || /\b(?:nao|nem)\s+(?:temos|tem|tenho|trabalhamos|ha)\b/.test(n)
      || RE_ZERO_OUTRO.test(antes.slice(-30)) || (m.groups?.zero && RE_ZERO_OUTRO.test(n.slice(b, b + 12)))) { ficam.push(pt); continue; }
    const tipo = m.groups?.zero ? "zero" : m.groups?.perto ? "perto" : "pouco";
    const relativo = /^[\s,]*(?:pra|para|pela|pro|pelo)\s+(?:a\s+|o\s+|um\s+)?(?:idade|ano|carro)/.test(n.slice(b));

    // Trecho = a oração da alegação ("e o LT Turbo 2025 é zero praticamente").
    const f0 = f.slice(0, a);
    const ultimaDivisao = [...antes.matchAll(/(?:,\s*(?:e\s+)?|;\s*|\s+(?:e|mas)\s+)/g)].pop();
    const { cars: carsTodos, multi: multiFrase } = carrosDaFrase(n, n, estoque, p.foco);
    const corte = !multiFrase && ultimaDivisao ? ultimaDivisao.index! + ultimaDivisao[0].length : 0;
    const head = f0.slice(0, corte), subj = f0.slice(corte);
    const { cars, multi } = multiFrase ? { cars: carsTodos, multi: true } : carrosDaFrase(n, semAcento(subj + m[0]), estoque, p.foco);
    if (!cars.length) { ficam.push(pt); continue; } // não sei de que carro fala: não mexo
    const sustentada = cars.every((v) => {
      if (kmSustenta(tipo, v, p.foco?.id === v.id && lojaFirma(tipo), anoAtual)) return true;
      // "rodou pouco pra idade": relativo, vale a média por ano sem o teto absoluto.
      const km = kmDe(v);
      return tipo === "pouco" && relativo && km != null && km <= 8000 * Math.max(1, anoAtual - Number(v.ano_modelo || v.ano || anoAtual));
    });
    if (sustentada) { ficam.push(pt); continue; }

    mexeu = true;
    const kms = new Set(cars.map(kmDe));
    const km = !multi && kms.size === 1 ? [...kms][0] : null;
    const carro = km != null && km > 0 ? cars[0] : null;
    const fim = f.slice(b);
    const resto = fim.replace(/^[\s,;]+(?:e\s+)?/, "").trim();
    const fimSoPonto = !resto.replace(/[.!]/g, "").trim();
    const sujeitoCurto = semAcento(subj).split(/\s+/).filter(Boolean).length <= 7 && !/R\$|\bkm\b|\d{2,3}\.\d{3}|\d{5}/i.test(subj);
    const soConector = !subj.trim();

    // "compensa pelo baixo km e ser completo": a alegação é complemento, não predicado.
    const comVerbo = /^(?:esta com|ta com|anda com|conta com|e|sao|esta|estao|ta|fica|ficou|anda|parece|veio|tem|possui|apresenta)\s|^rodou/.test(n.slice(a));
    const complemento = !comVerbo && /\b(?:pel[oa]s?|por|de|com|em|n[oa]s?|d[oa]s?|ao|a|o|um|uma|seu|sua|esse|essa)\s*$/.test(antes);
    if (complemento && /R\$/.test(f)) {
      const sem = f0.replace(/\s+(?:pel[oa]s?|por|de|com|em|n[oa]s?|d[oa]s?|ao|a|o|um|uma|seu|sua|esse|essa)\s*$/i, "").replace(/[\s,;]*(?:\b(?:e|mas)\b[\s,]*)?$/i, "");
      ficam.push({ f: `${sem}${/^\s*[.!,;]/.test(fim) || !fim.trim() ? "" : " "}${fim.replace(/^\s+/, "")}`.replace(/\s+([.,!;])/g, "$1").trim(), sep: pt.sep });
      continue;
    }
    if (complemento) {
      // Sem preço na frase: vira o fato do cadastro (ou sai, avisando que confirma).
      if (carro) {
        const nome = exibe(carro.modelo).replace(/^([A-ZÀ-Ú])([A-ZÀ-Ú]{3,})$/, (_x, c, r) => c + r.toLowerCase());
        const ano = carro.ano_modelo || carro.ano;
        ficam.push({ f: `${FEMININOS.has(semAcento(nome)) ? "A" : "O"} ${nome}${ano ? ` ${ano}` : ""} tem ${fmtKm(km!)} km${/[!]\s*$/.test(f) ? "!" : "."}`, sep: pt.sep });
      } else semKm = true;
      continue;
    }
    if (sujeitoCurto && !(soConector && corte > 0)) {
      // A oração inteira é "<sujeito> é zero km": vira o fato do cadastro, ou sai.
      const headLimpa = head.replace(/[\s,;]*(?:\b(?:e|mas)\b[\s,]*)?$/i, "");
      const liga = /(?:\b(?:e|mas)\b\s*|[;])\s*$/i.test(head);
      if (carro) {
        const nome = exibe(carro.modelo).replace(/^([A-ZÀ-Ú])([A-ZÀ-Ú]{3,})$/, (_x, c, r) => c + r.toLowerCase());
        const fem = FEMININOS.has(semAcento(nome));
        const ano = carro.ano_modelo || carro.ano;
        const jaTemKm = /\d\s*(?:mil\s*)?km\b/i.test(fim);
        const inline = !headLimpa || liga || headLimpa.split(/\s+/).length <= 2;
        const art = inline && headLimpa ? (fem ? "a" : "o") : (fem ? "A" : "O");
        const sujeito = `${art} ${nome}${ano ? ` ${ano}` : ""}`;
        const dado = jaTemKm ? `tem ${resto.replace(/^com\s+/i, "")}` : fimSoPonto ? `tem ${fmtKm(km!)} km${resto.match(/[.!]+$/)?.[0] ?? "."}` : `tem ${fmtKm(km!)} km${/^\s*[,;]/.test(fim) ? "," : /^\s*e\s/i.test(fim) ? " e" : ""} ${resto}`;
        const oracao = `${sujeito} ${dado}`.replace(/\s+([.,!])/g, "$1");
        if (!inline) { ficam.push({ f: ponto(headLimpa), sep: " " }, { f: oracao, sep: pt.sep }); }
        else ficam.push({ f: `${head}${oracao}`, sep: pt.sep });
      } else {
        semKm = true;
        const sobra = headLimpa ? headLimpa + (fimSoPonto || /^\s*[,.;!]/.test(fim) ? fim.replace(/^[\s,;]+/, "") : " " + resto) : resto.replace(/^./, (c) => c.toUpperCase());
        if (headLimpa ? true : sobra.replace(/[.!]/g, "").trim().length >= 8) ficam.push({ f: ponto(sobra.trim()), sep: pt.sep });
      }
      continue;
    }
    // Alegação solta numa frase com preço etc.: sai só ela.
    const ini2 = f0.replace(/[\s,;]*(?:\b(?:e|mas|porem)\b[\s,]*)?$/i, "");
    let nova = `${ini2}${/^\s*[.!,;]/.test(fim) || !fim.trim() ? "" : " "}${fim.replace(/^\s+/, "")}`.replace(/\s+([.,!;])/g, "$1").trim();
    if (carro && km != null && !/\d\s*(?:mil\s*)?km\b/i.test(nova)) nova = nova.replace(/\s*([.!]?)\s*$/, `, com ${fmtKm(km)} km$1`);
    ficam.push({ f: nova, sep: pt.sep });
  }
  if (!mexeu) return null;
  let corpo = ficam.filter((x) => /[a-zà-ú]{2}/i.test(x.f));
  const consulta = semKm || !corpo.length;
  if (consulta) {
    const nova = { f: "Sobre a quilometragem, preciso confirmar aqui antes de te afirmar.", sep: " " };
    const ult = corpo[corpo.length - 1];
    corpo = ult && /\?\s*$/.test(ult.f) ? [...corpo.slice(0, -1), nova, ult] : [...corpo, nova];
  }
  return { resposta: junta(corpo), instrucao: consulta ? "Cliente quer saber a quilometragem do carro (zero/pouco rodado?). O cadastro não confirma." : null, motivo: "km" };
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
