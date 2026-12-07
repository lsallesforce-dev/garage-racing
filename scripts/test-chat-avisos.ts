// npx tsx scripts/test-chat-avisos.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  totalEmHumano, tituloComTotal, novasParaAvisar, nomeCurto,
  destinatarioPush, endpointDePushValido, type NaoLida,
} from "../lib/chat-avisos";

const AGORA = Date.parse("2026-12-07T12:00:00Z");
const linha = (id: string, extra: Partial<NaoLida> = {}): NaoLida => ({
  lead_id: id, qtd: 1, ultima: "2026-12-07T11:59:00Z", humano: true, nome: "Ana", wa_id: "5517", ...extra,
});
const opts = { isVendedor: false, abertaNaTela: null, agora: AGORA };

test("total conta conversas em humano, não mensagens nem as da IA", () => {
  assert.equal(totalEmHumano([linha("a", { qtd: 7 }), linha("b"), linha("c", { humano: false, qtd: 3 })]), 2);
  assert.equal(totalEmHumano([]), 0);
});

test("título ganha, troca e perde o prefixo", () => {
  assert.equal(tituloComTotal("AutoZap", 3), "(3) AutoZap");
  assert.equal(tituloComTotal("(3) AutoZap", 5), "(5) AutoZap");
  assert.equal(tituloComTotal("(99+) AutoZap", 0), "AutoZap");
  assert.equal(tituloComTotal("AutoZap", 150), "(99+) AutoZap");
});

test("primeira carga não toca; depois só o que é novo", () => {
  const primeira = novasParaAvisar([linha("a")], null, opts);
  assert.equal(primeira.avisar.length, 0);
  assert.equal(novasParaAvisar([linha("a")], primeira.vistos, opts).avisar.length, 0);
  const depois = novasParaAvisar([linha("a", { ultima: "2026-12-07T11:59:30Z", qtd: 2 }), linha("b")], primeira.vistos, opts);
  assert.deepEqual(depois.avisar.map((l) => l.lead_id), ["a", "b"]);
});

test("conversa lida que reaparece com a mesma mensagem não toca de novo", () => {
  const { vistos } = novasParaAvisar([linha("a")], null, opts);
  const semA = novasParaAvisar([], vistos, opts);
  assert.equal(novasParaAvisar([linha("a")], semA.vistos, opts).avisar.length, 0);
});

test("dono: IA não toca; vendedor: toca nas dele mesmo com IA", () => {
  const ia = [linha("a", { humano: false })];
  assert.equal(novasParaAvisar(ia, new Map(), opts).avisar.length, 0);
  assert.equal(novasParaAvisar(ia, new Map(), { ...opts, isVendedor: true }).avisar.length, 1);
});

test("conversa aberta na tela e mensagem velha não tocam", () => {
  assert.equal(novasParaAvisar([linha("a")], new Map(), { ...opts, abertaNaTela: "a" }).avisar.length, 0);
  assert.equal(novasParaAvisar([linha("a", { ultima: "2026-12-07T09:00:00Z" })], new Map(), opts).avisar.length, 0);
});

test("nome do aviso não vaza telefone nem sobrenome", () => {
  assert.equal(nomeCurto("Maria Aparecida da Silva"), "Maria");
  assert.equal(nomeCurto("5517999998888"), "Cliente");
  assert.equal(nomeCurto("@loja_x"), "Cliente");
  assert.equal(nomeCurto(null), "Cliente");
});

const lead = { user_id: "dono", em_atendimento_humano: true, ia_liberada: null, vendedor_id: "v1" };
const vend = { id: "v1", user_id: "dono", auth_user_id: "auth-v1" };

test("push: vendedor atribuído; sem vendedor ou sem login, o dono", () => {
  assert.equal(destinatarioPush(lead, vend), "auth-v1");
  assert.equal(destinatarioPush({ ...lead, vendedor_id: null }, null), "dono");
  assert.equal(destinatarioPush(lead, { ...vend, auth_user_id: null }), "dono");
});

test("push: IA atendendo ou contato pessoal não avisa ninguém", () => {
  assert.equal(destinatarioPush({ ...lead, em_atendimento_humano: false }, vend), null);
  assert.equal(destinatarioPush({ ...lead, ia_liberada: false }, vend), null);
});

test("push: vendedor de outro tenant nunca recebe", () => {
  assert.equal(destinatarioPush(lead, { ...vend, user_id: "outro" }), "dono");
});

test("endpoint só dos serviços de push (SSRF)", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://web.push.apple.com/QA",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-by3p.notify.windows.com/w/?token=x",
  ]) assert.equal(endpointDePushValido(ok), true, ok);
  for (const ruim of [
    "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.com/x", "https://localhost/x",
    "https://169.254.169.254/", "https://evilpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "", null,
  ]) assert.equal(endpointDePushValido(ruim), false, String(ruim));
});
