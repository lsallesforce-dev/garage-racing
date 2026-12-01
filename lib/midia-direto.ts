// lib/midia-direto.ts
// Guarda a foto que chega pelo direct do Instagram e pelo Messenger no mesmo
// lugar da foto do WhatsApp: bucket PRIVADO "fotos-clientes", servido só por
// /api/chat-media (dono do lead logado). O endereço da Meta expira e não é gravado.
//
// Roda em paralelo ao atendimento: nada aqui é esperado antes de gravar a
// mensagem ou responder, e nenhuma falha sai daqui. Falhou = a mensagem fica só
// com o texto.
//
// Só foto: o bucket aceita apenas JPEG, PNG e WebP.

import { randomUUID } from "crypto";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { PREFIXO_MIDIA_DIRETO } from "@/lib/midia-chat";

const BUCKET = "fotos-clientes";
// Domínios de onde a Meta serve anexo de mensagem (o próprio ou subdomínio).
const HOSTS_META = ["fbcdn.net", "cdninstagram.com", "fbsbx.com"];
export const MAX_BYTES_FOTO = 10 * 1024 * 1024;
const MAX_FOTOS = 10;
const PRAZO_MS = 15_000;
const MAX_REDIRECIONAMENTOS = 3;

/** Motivo de recusa. A mensagem vai pro log, então nunca leva endereço. */
export class MidiaRecusada extends Error {}

/** https, sem usuário/porta, em domínio de mídia da Meta. */
export function urlDeMidiaMeta(endereco: string): URL | null {
  let u: URL;
  try { u = new URL(endereco); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  return HOSTS_META.some((h) => host === h || host.endsWith(`.${h}`)) ? u : null;
}

/** Endereços das fotos anexadas à mensagem, na ordem. */
export function enderecosDeFoto(msg: any): string[] {
  return (Array.isArray(msg?.attachments) ? msg.attachments : [])
    .filter((a: any) => a?.type === "image" && typeof a?.payload?.url === "string" && a.payload.url)
    .map((a: any) => a.payload.url as string)
    .slice(0, MAX_FOTOS);
}

/** Tipo pelos primeiros bytes — o header da resposta não é considerado. */
export function tipoDaFoto(b: Buffer): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", mime: "image/png" };
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

/** Baixa um anexo conferindo o domínio a cada salto, com teto de tamanho e prazo. */
export async function baixarFoto(endereco: string, buscar: typeof fetch = fetch): Promise<Buffer> {
  const signal = AbortSignal.timeout(PRAZO_MS);
  let atual = urlDeMidiaMeta(endereco);
  for (let salto = 0; salto <= MAX_REDIRECIONAMENTOS; salto++) {
    if (!atual) throw new MidiaRecusada(salto ? "redirecionou para fora da Meta" : "endereço fora da Meta");
    const res: Response = await buscar(atual.href, { redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      const destino = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      atual = destino ? urlDeMidiaMeta(new URL(destino, atual).href) : null;
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new MidiaRecusada(`HTTP ${res.status}`);
    }
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES_FOTO) {
      await res.body.cancel().catch(() => {});
      throw new MidiaRecusada("arquivo grande demais");
    }
    const leitor = res.body.getReader();
    const pedacos: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES_FOTO) {
        await leitor.cancel().catch(() => {});
        throw new MidiaRecusada("arquivo grande demais");
      }
      pedacos.push(value);
    }
    return Buffer.concat(pedacos);
  }
  throw new MidiaRecusada("redirecionamentos demais");
}

export interface DepsMidia {
  buscar: typeof fetch;
  subir: (caminho: string, dados: Buffer, mime: string) => Promise<void>;
  gravar: (mensagemId: string, leadId: string, mediaUrl: string) => Promise<void>;
}

const DEPS: DepsMidia = {
  buscar: (...args) => fetch(...args),
  subir: async (caminho, dados, mime) => {
    const { error } = await supabaseAdmin.storage.from(BUCKET).upload(caminho, dados, { contentType: mime });
    if (error) throw new MidiaRecusada(`storage: ${error.message}`);
  },
  gravar: async (mensagemId, leadId, mediaUrl) => {
    const { error } = await supabaseAdmin.from("mensagens")
      .update({ media_url: mediaUrl }).eq("id", mensagemId).eq("lead_id", leadId);
    if (error) throw new MidiaRecusada(`banco: ${error.message}`);
  },
};

const motivo = (e: unknown): string =>
  e instanceof MidiaRecusada ? e.message
    : (e as any)?.name === "TimeoutError" ? "tempo esgotado" : "falha de rede";

/**
 * Começa a baixar as fotos da mensagem na hora e devolve:
 *   - `vincular`: chamar quando a linha em `mensagens` existir (não espera nada);
 *   - `fim`: promessa dos envios em andamento, pra função serverless não morrer antes.
 * null = mensagem sem foto.
 */
export function capturarFotosDireto(tenantUserId: string, msg: any, deps: DepsMidia = DEPS) {
  const enderecos = enderecosDeFoto(msg);
  if (!enderecos.length) return null;

  const baixadas = Promise.all(enderecos.map((u, i) =>
    baixarFoto(u, deps.buscar)
      .then((dados) => {
        const tipo = tipoDaFoto(dados);
        if (!tipo) throw new MidiaRecusada("conteúdo não é JPEG, PNG nem WebP");
        return { dados, ...tipo };
      })
      .catch((e) => {
        console.warn(`⚠️ [Direct mídia] foto ${i + 1}/${enderecos.length} não baixada: ${motivo(e)}`);
        return null;
      })));

  const envios: Promise<void>[] = [];
  return {
    vincular(mensagemId: string, leadId: string): void {
      envios.push((async () => {
        const urls: string[] = [];
        for (const foto of await baixadas) {
          if (!foto) continue;
          const caminho = `${tenantUserId}/${leadId}/${PREFIXO_MIDIA_DIRETO}${randomUUID()}.${foto.ext}`;
          try {
            await deps.subir(caminho, foto.dados, foto.mime);
            urls.push(`/api/chat-media/${caminho}`);
          } catch (e) {
            console.warn(`⚠️ [Direct mídia] mensagem ${mensagemId}: upload falhou: ${motivo(e)}`);
          }
        }
        if (urls.length) await deps.gravar(mensagemId, leadId, urls.join("\n"));
      })().catch((e) => console.warn(`⚠️ [Direct mídia] mensagem ${mensagemId}: ${motivo(e)}`)));
    },
    fim: async (): Promise<void> => { await Promise.all(envios); },
  };
}
