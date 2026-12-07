// npx tsx scripts/test-chat-canal.ts
// Envio e status do Chat com a rede toda falsa: nada sai da máquina.
import assert from "node:assert/strict";
import { test, before } from "node:test";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://banco.teste";
process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
process.env.UPSTASH_REDIS_REST_URL = "https://redis.teste";
process.env.UPSTASH_REDIS_REST_TOKEN = "x";

type Chamada = { url: string; method: string; corpo: any };
let chamadas: Chamada[] = [];
let resposta: (c: Chamada) => { status?: number; json: unknown };

globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  let corpo: any = init?.body;
  try { corpo = JSON.parse(corpo); } catch { /* não é JSON */ }
  const c = { url, method: init?.method ?? "GET", corpo };
  if (url.includes("redis.teste")) return new Response(JSON.stringify(Array.isArray(corpo?.[0]) ? [{ result: null }] : { result: null }));
  chamadas.push(c);
  const r = resposta(c);
  return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

let canal: typeof import("../lib/chat-canal");
let status: typeof import("../lib/chat-status");
before(async () => {
  canal = await import("../lib/chat-canal");
  status = await import("../lib/chat-status");
});

const meta = () => ({
  canal: "whatsapp_meta" as const, destino: "5517999990000", nomeCliente: "Ana", nomeLoja: "Loja",
  cfg: { meta_phone_id: "123", meta_access_token: "t" }, ultimaDoCliente: new Date().toISOString(),
});

test("Meta: texto longo vai inteiro e devolve o id", async () => {
  chamadas = [];
  resposta = () => ({ json: { messages: [{ id: "wamid.1" }] } });
  const texto = "Uma frase longa. ".repeat(20);
  assert.deepEqual(await canal.enviarTextoCanal(meta(), texto), { ok: true, id: "wamid.1" });
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].corpo.text.body, texto);
});

test("Meta: recusa HTTP vira falha com motivo, sem lançar", async () => {
  resposta = () => ({ status: 400, json: { error: { message: "nope" } } });
  const r = await canal.enviarMidiaCanal(meta(), { tipo: "documento", url: "https://x/a.pdf", mime: "application/pdf", nome: "a.pdf" });
  assert.equal(r.ok, false);
  assert.match(r.erro!, /400/);
});

test("Avisa: resposta com erro não conta como enviada", async () => {
  resposta = () => ({ json: { success: false, message: "sessão caiu" } });
  const c = { ...meta(), canal: "whatsapp_avisa" as const, cfg: { avisa_base_url: "https://avisa.teste", avisa_token: "t" } };
  const r = await canal.enviarMidiaCanal(c, { tipo: "documento", url: "https://x/a.pdf", mime: "application/pdf", nome: "a.pdf" });
  assert.equal(r.ok, false);
  assert.match(r.erro!, /sessão caiu/);
});

test("status 'failed' da Meta marca só mensagem ainda 'enviada', com motivo", async () => {
  chamadas = [];
  resposta = () => ({ json: [{ id: "m1" }] });
  await status.aplicarStatusMeta([{ id: "wamid.9", status: "failed", errors: [{ code: 131047 }] }, { id: "wamid.9", status: "sent" }]);
  assert.equal(chamadas.length, 1);
  const url = decodeURIComponent(chamadas[0].url);
  assert.equal(chamadas[0].method, "PATCH");
  assert.match(url, /canal_msg_id=eq\.wamid\.9/);
  assert.match(url, /status_envio=in\.\(enviada\)/);
  assert.equal(chamadas[0].corpo.status_envio, "falhou");
  assert.match(chamadas[0].corpo.erro_envio, /24h/);
  assert.equal("delivered" in chamadas[0].corpo, false);
});

test("sem a migration (erro do banco) o status é ignorado sem lançar", async () => {
  resposta = () => ({ status: 400, json: { code: "PGRST204", message: "column not found" } });
  await status.aplicarStatusMeta([{ id: "wamid.2", status: "read" }]);
});
