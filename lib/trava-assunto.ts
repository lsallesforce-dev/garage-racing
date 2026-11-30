// A resposta tem que falar do carro que o CLIENTE citou. Caso real (Bonitão,
// f3628a35, 30/11): cliente fala do "Gol branco"; o foco era o Voyage 2022 e a IA
// respondeu "O Gol é 1.6", "Isso, motor 1.6 MSI" (do Voyage; o Gol é EA111) e
// "o Voyage está com 140 mil km", trocando de carro sem avisar. Não existe Gol
// branco no pátio. Na dúvida, pergunta qual é em vez de confirmar.
import { nomeModelo, partes, junta, semAcento, type CarroEstoque } from "@/lib/trava-afirmacoes";

export interface CarroAssunto extends CarroEstoque { cor?: string | null; motor?: string | null; versao?: string | null }

const COR: [string, RegExp][] = [
  ["branc", /\bbranc\w*/], ["prat", /\bprata\w*/], ["pret", /\bpret[oa]\w*/], ["cinz", /\bcinza\w*/],
  ["verme", /\bvermelh\w*/], ["azul", /\bazu(?:l|is)\b/], ["verde", /\bverde\b/], ["amare", /\bamarel\w*/], ["marro", /\bmarrom\b/],
];
/** "São José do Rio Preto" não é cor. */
const corDe = (t: string) => { const s = t.replace(/\b(?:rio|ouro|campo|mato) (?:pret[oa]|branc[oa]|verde)\b/g, " "); return COR.find(([, re]) => re.test(s))?.[0] ?? null; };
const temCor = (v: CarroAssunto, c: string) => !v.cor || semAcento(v.cor).includes(c);

/** Modelos citados, com diminutivo ("Golzinho"). */
function citados(texto: string, por: Map<string, CarroAssunto[]>): string[] {
  const out: string[] = [];
  for (const w0 of semAcento(texto).split(/[^a-z0-9-]+/)) {
    const w = w0.replace(/-/g, "");
    const m = por.has(w) ? w : por.has(w.replace(/z?inh[oa]$/, "")) && /inh[oa]$/.test(w) ? w.replace(/z?inh[oa]$/, "") : null;
    if (m && m.length >= 3 && !out.includes(m)) out.push(m);
  }
  // "T Cross", "HR V": o cliente escreve sem o hífen do cadastro.
  for (const [m, vs] of por) {
    const raiz = semAcento(vs[0]?.modelo ?? "").split(/[\s/]+/)[0];
    if (out.includes(m) || !raiz.includes("-")) continue;
    if (new RegExp(`\\b${raiz.split("-").filter((x) => /^[a-z0-9]+$/.test(x)).join("[\\s-]?")}\\b`).test(semAcento(texto))) out.push(m);
  }
  return out;
}

/** O carro citado é DO CLIENTE ("meu Gol", "tenho um Onix", "pega um HB20"). */
function doCliente(texto: string, modelo: string): boolean {
  return new RegExp(`(?:\\bmeu|\\bminha|\\btenho|\\bpossuo|\\bpega\\w*|\\baceita\\w*|\\bdou|\\bdar|\\btroc\\w+|\\btinha|\\bcomprei|\\bvend[oi]\\w*)\\b[^.,!?]{0,25}\\b${modelo}`).test(semAcento(texto));
}

const ATRIBUTO = /\b(?:motor|cilindr\w+|\d\.\d|msi|tsi|turbo|\d+\s*(?:mil|\.\d{3})?\s*km|quil[oô]metr\w+|rodados?|automatic\w+|manual|completo|completa|flex|diesel|direcao|ar[- ]condicionado|portas?)\b/;
const ALTERNATIVA = /\b(?:temos|tenho|tambem|alem|outr[oa]|parecid\w+|opcao|opcoes)\b/;

const exibe = (v: CarroAssunto) => {
  const nome = (v.modelo ?? "").split(/[\s/]+/).find((w) => semAcento(w).replace(/[^a-z0-9]/g, "") === nomeModelo(v.modelo)) ?? "carro";
  const n = nome === nome.toUpperCase() && nome.length > 3 && !/\d/.test(nome) ? nome[0] + nome.slice(1).toLowerCase() : nome;
  return `${n} ${v.ano_modelo || v.ano || ""}${v.cor ? ` ${semAcento(v.cor)}` : ""}`.replace(/\s+/g, " ").trim();
};

/** Motor/versão/km/câmbio ditos na frase batem com este carro? */
function bate(v: CarroAssunto, n: string): boolean {
  const ficha = semAcento([v.modelo, v.versao, v.motor, v.cambio].filter(Boolean).join(" "));
  for (const m of n.matchAll(/\b(\d\.\d)\b(?!\d)/g)) if (!ficha.includes(m[1])) return false;
  for (const t of ["msi", "tsi", "tfsi", "t270", "t200", "ea111", "ea211", "firefly", "gdi", "mpi", "vtec"]) if (new RegExp(`\\b${t}\\b`).test(n) && !new RegExp(`\\b${t}\\b`).test(ficha)) return false;
  const km = Number(v.quilometragem_estimada ?? 0);
  for (const m of n.matchAll(/(\d{1,3}(?:\.\d{3})+)\s*km/g)) if (Number(m[1].replace(/\./g, "")) !== km) return false;
  for (const m of n.matchAll(/(\d{1,3})\s*mil\s*(?:km|quil|rodad)/g)) if (Math.abs(Number(m[1]) * 1000 - km) > 1000) return false;
  if (/\bautomatic\w+/.test(n) && v.cambio && !/autom|cvt/i.test(v.cambio) && !/\b(?:nao|ar)\b[^.!?]{0,20}automatic/.test(n)) return false;
  return true;
}

export function travaAssunto(p: {
  resposta: string; clienteAgora: string; clienteAntes: string[]; agenteAntes: string[];
  estoque: CarroAssunto[]; foco: CarroAssunto | null;
}): { resposta: string; instrucao: string; motivo: string } | null {
  const vende = p.estoque.filter((v) => !v.status_venda || v.status_venda === "DISPONIVEL");
  const por = new Map<string, CarroAssunto[]>();
  for (const v of vende) { const m = nomeModelo(v.modelo); if (m.length >= 3) por.set(m, [...(por.get(m) ?? []), v]); }
  // Já perguntamos qual é: não repete.
  if (p.agenteAntes.slice(-2).some((t) => /qual deles|é esse (?:mesmo )?que você/i.test(t))) return null;

  // Último modelo do NOSSO estoque que o cliente citou (agora ou nas 3 falas antes).
  let alvo: string | null = null, fala = "";
  for (const t of [p.clienteAgora, ...[...p.clienteAntes].reverse().slice(0, 3)]) {
    const cs = citados(t, por).filter((m) => !doCliente(t, m));
    if (cs.length > 1) return null; // comparando carros: não dá pra decidir
    if (cs.length === 1) { alvo = cs[0]; fala = semAcento(t); break; }
  }
  if (!alvo) return null;
  // Resposta que compara carros já deixa claro qual é qual.
  if (citados(p.resposta, por).length > 1) return null;
  const doAlvo = por.get(alvo)!;
  const cor = corDe(fala);
  const comCor = cor ? doAlvo.filter((v) => temCor(v, cor)) : doAlvo;
  const focoEhAlvo = !!p.foco && nomeModelo(p.foco.modelo) === alvo;

  let falhou = "";
  const ps = partes(p.resposta);
  const ficam = ps.filter(({ f }) => {
    const n = semAcento(f);
    if (/\?\s*$/.test(f) || !ATRIBUTO.test(n) || ALTERNATIVA.test(n) || /\b(?:seu|sua)\b/.test(n)) return true;
    const cs = citados(f, por);
    if (cs.length > 1) return true;
    const nomeado = cs[0] ?? null;
    // Cor que não existe: responder qualquer dado é confirmar um carro que não temos.
    if (!comCor.length && (nomeado === alvo || !nomeado)) { falhou = `cliente citou ${alvo} ${cor}, que não existe`; return false; }
    // Outro carro no lugar, sem o cliente ter falado dele.
    if (nomeado && nomeado !== alvo) {
      const pediu = [p.clienteAgora, ...p.clienteAntes.slice(-3)].some((t) => citados(t, por).includes(nomeado));
      if (!pediu) { falhou = `respondeu ${nomeado}, cliente falou de ${alvo}`; return false; }
      return true;
    }
    // Sem nome, o assunto é o do cliente — a menos que o foco já seja esse modelo.
    const cand = focoEhAlvo && p.foco && comCor.some((v) => v.id === p.foco!.id) ? [p.foco, ...comCor] : comCor;
    if (!cand.some((v) => bate(v, n))) { falhou = `"${f.slice(0, 60)}" não bate com nenhum ${alvo}`; return false; }
    return true;
  });
  if (!falhou) return null;

  const opcoes = [...doAlvo.slice(0, 2), ...(p.foco && !focoEhAlvo && vende.some((v) => v.id === p.foco!.id) ? [p.foco] : [])];
  const nomes = [...new Set(opcoes.map(exibe))];
  const pergunta = nomes.length === 1
    ? `${cor && !comCor.length ? `O que tenho aqui é o ${nomes[0]}. ` : `Só pra não te passar dado trocado: `}É esse mesmo que você viu?`.replace("dado trocado: É", `dado trocado, tenho o ${nomes[0]}. É`)
    : `Só pra não te passar dado trocado: tenho o ${nomes.slice(0, -1).join(", o ")} e o ${nomes[nomes.length - 1]}. Qual deles você viu?`;
  return {
    resposta: junta([...ficam, { f: pergunta, sep: " " }]),
    instrucao: `Cliente falou de "${alvo}${cor ? ` (${cor}...)` : ""}" e o dado não bate com o estoque — confirmar de qual carro ele fala.`,
    motivo: falhou,
  };
}
