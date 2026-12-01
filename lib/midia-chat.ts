// lib/midia-chat.ts
// Como o Chat mostra mídia e marcas de contexto. Puro (roda no navegador e no
// servidor).
//
// Foto que chega pelo direct (Instagram/Messenger) é gravada SÓ em
// `mensagens.media_url`, com `media_tipo` vazio. De propósito: o histórico que
// vai pra IA (colapsarRajadaMidia), o follow-up e as travas de "já mandei foto"
// leem `media_tipo`, e o texto que a IA recebe tem que continuar igual. Quem
// identifica a foto é o próprio endereço, com o prefixo "direto-". Várias fotos
// na mesma mensagem ficam no mesmo campo, uma por linha.

import { codigoDoCarro, type CarroDaMarca } from "@/lib/post-direct";

export const PREFIXO_MIDIA_DIRETO = "direto-";

const URL_DIRETO = /^\/api\/chat-media\/[\w-]+\/[\w-]+\/direto-[\w-]+\.(?:jpg|png|webp)$/;

export const ehMidiaDireto = (url?: string | null): boolean =>
  !!url && URL_DIRETO.test(url.split("\n")[0]);

/** Fotos de uma mensagem do direct. Vazio para todas as outras (WhatsApp, envios da IA). */
export function fotosDoDireto(m: { media_url?: string | null; media_tipo?: string | null }): string[] {
  if (m.media_tipo || !m.media_url) return [];
  return m.media_url.split("\n").filter((u) => URL_DIRETO.test(u));
}

/** Tira da TELA o aviso que a própria foto já substitui. O banco não muda. */
export const textoSemAvisoDeFoto = (content: string): string =>
  String(content ?? "")
    .replace(/^\[(?:Cliente enviou uma foto|mídia enviada pelo (?:Instagram|Messenger))\][ \t]*(?:\n|$)/gm, "")
    .trim();

// ─── Marca de carro: [Contexto do link: "#A1B2C3 Fiat Uno 2021"] ──────────────

const MARCA_CARRO = /\[Contexto do link: "#([0-9a-f]{6})\b[^"\]]*"\]/gi;

export const temMarcaDeCarro = (content: string): boolean =>
  new RegExp(MARCA_CARRO.source, "i").test(String(content ?? ""));

export type ParteDoTexto =
  | { tipo: "texto"; texto: string }
  | { tipo: "carro"; id: string; nome: string };

/**
 * Separa o texto em trechos e cartões. `carros` são os veículos do tenant: código
 * que não casa com exatamente um deles continua como texto.
 */
export function partesDoTexto(content: string, carros: CarroDaMarca[]): ParteDoTexto[] {
  const texto = String(content ?? "");
  const partes: ParteDoTexto[] = [];
  let desde = 0;
  const juntar = (trecho: string) => {
    const limpo = trecho.trim();
    if (limpo) partes.push({ tipo: "texto", texto: limpo });
  };
  for (const m of texto.matchAll(MARCA_CARRO)) {
    const casam = carros.filter((c) => codigoDoCarro(c.id) === m[1].toUpperCase());
    if (casam.length !== 1) continue;
    const c = casam[0];
    juntar(texto.slice(desde, m.index));
    partes.push({ tipo: "carro", id: c.id, nome: [c.marca, c.modelo, c.ano_modelo || c.ano].filter(Boolean).join(" ") });
    desde = (m.index ?? 0) + m[0].length;
  }
  // Nada reconhecido: o texto sai exatamente como veio.
  if (!partes.length) return texto ? [{ tipo: "texto", texto }] : [];
  juntar(texto.slice(desde));
  return partes;
}
