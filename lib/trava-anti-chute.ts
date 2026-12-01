// lib/trava-anti-chute.ts
// Guarda anti-chute (process-whatsapp 12b-2): o cliente pediu o carro que a
// resposta oferece? A guarda só olhava a 1ª palavra do modelo. "Quanto tá saindo
// essa Ram?" com uma RAM no pátio (modelo "3500 LARAMIE") levava "qual carro você
// tá procurando?" (APROVE, 01/12). Puro: testar com estoque real.

export interface CarroEstoque { marca: string | null; modelo: string | null }

const semAcento = (s: string) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const palavras = (s: string) => semAcento(s).split(/[^a-z0-9]+/).filter(Boolean);

/** 1ª palavra significativa do modelo: é ela que a guarda usa pra nomear o carro. */
export const tokenDoModelo = (modelo: string | null): string =>
  semAcento(modelo ?? "").split(/\s+/).find((w) => w.length >= 3) ?? "";

// "VW - VolksWagen" e "Volkswagen" são a mesma marca; sem juntar, "vw" pareceria
// marca de um carro só.
function marcaCanonica(marca: string | null): string[] {
  const p = palavras(marca ?? "");
  if (p.some((w) => w === "vw" || w === "volkswagen")) return ["vw", "volkswagen"];
  if (p.some((w) => w === "gm" || w === "chevrolet")) return ["gm", "chevrolet"];
  return p.filter((w) => w.length >= 3);
}

// Ficha, carroceria e palavra comum da fala: não dizem QUAL carro.
const GENERICAS = new Set((
  "flex gasolina etanol alcool diesel gnv hibrido eletrico manual mec automatico automatica automatizado aut cvt turbo tsi tdi dci mpi msi tfsi " +
  "total flexpower flexone fire evo econo completo completa cabine dupla simples estendida hatch sedan furgao pick pickup picape suv " +
  "branca branco prata preto preta cinza vermelho vermelha azul verde marrom bege dourado " +
  "novo nova novos seminovo usado usada carro anos ano edition black plus style like live life action one max grand city sport touring " +
  "tem com sem por para pra uma mas mais"
).split(" "));

// "Tenho um Fiat pra dar na troca" fala do carro DELE.
const POSSE = /\b(tenho|meu|minha|meus|minhas|possuo|dou|entrego|troco|trocar|trocam|troca|vendi|pagando|quitando|quitei)\b/;

/** O cliente disse `w` como palavra inteira, sem ser do próprio carro? */
function disse(texto: string, w: string): boolean {
  for (const m of texto.matchAll(new RegExp(`(?<![a-z0-9])${w}(?![a-z0-9])`, "g"))) {
    if (!POSSE.test(texto.slice(Math.max(0, m.index! - 30), m.index!))) return true;
  }
  return false;
}

/**
 * `token` = carro que a resposta oferece. `falas` = o que o cliente escreveu, uma
 * por item, já sem os blocos de contexto. true = ele apontou ESTE carro pela marca
 * (um único disponível dela) ou por outra palavra do modelo que só este tem.
 */
export function clienteApontouCarro(token: string, falas: string[], estoque: CarroEstoque[]): boolean {
  if (!token) return false;
  const textos = falas.map(semAcento);
  const falou = (w: string) => textos.some((t) => disse(t, w));
  const desteCarro = estoque.filter((v) => tokenDoModelo(v.modelo) === token);

  for (const v of desteCarro) {
    const marca = marcaCanonica(v.marca);
    const daMarca = estoque.filter((x) => marcaCanonica(x.marca).some((w) => marca.includes(w)));
    if (daMarca.length === 1 && marca.some(falou)) return true;
  }

  const distintivas = new Set(desteCarro.flatMap((v) => palavras(v.modelo ?? ""))
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !/^\d+[vpx]\d*$/.test(w) && !GENERICAS.has(w)));
  return [...distintivas].some((w) =>
    falou(w) && !estoque.some((x) => tokenDoModelo(x.modelo) !== token && palavras(`${x.marca ?? ""} ${x.modelo ?? ""}`).includes(w)));
}

/**
 * Carro que o cliente apontou sem escrever: código do anúncio citado (6a2) ou
 * anúncio de onde ele veio. Conta como pedido se é o da resposta e segue em foco
 * (dois carros com o mesmo nome, a resposta pode ter ido pro outro).
 */
export const ehCarroApontado = (
  token: string, apontado: { id: string; modelo: string | null } | null, focoAtualId: string | null,
): boolean => !!apontado && !!token && tokenDoModelo(apontado.modelo) === token && focoAtualId === apontado.id;
