// npx tsx scripts/test-chat-envio.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  regraAnexo, statusAnteriores, motivoMeta, janelaFechada,
  modelosDeRetomada, textoDoCarro, fotosDoCarro,
} from "../lib/chat-envio";

const MB = 1024 * 1024;

test("anexo: tipo, formato e tamanho por canal", () => {
  assert.equal(regraAnexo("whatsapp_meta", "image/jpeg", MB).ok, true);
  assert.equal(regraAnexo("whatsapp_meta", "audio/x-m4a", MB).ok, true);
  assert.equal(regraAnexo("whatsapp_meta", "video/quicktime", MB).ok, false);
  assert.equal(regraAnexo("whatsapp_meta", "video/mp4", 17 * MB).ok, false);
  assert.equal(regraAnexo("instagram", "video/mp4", 17 * MB).ok, true);
  assert.equal(regraAnexo("instagram", "application/pdf", MB).ok, false);
  assert.equal(regraAnexo("facebook", "application/pdf", MB).ok, true);
  assert.equal(regraAnexo("instagram", "audio/mpeg", MB).ok, false);
  assert.equal(regraAnexo("instagram", "audio/ogg", MB).ok, true);
  assert.equal(regraAnexo("whatsapp_avisa", "text/html", MB).ok, false);
});

test("status só avança", () => {
  assert.deepEqual(statusAnteriores("lida"), ["enviada", "entregue"]);
  assert.deepEqual(statusAnteriores("falhou"), ["enviada"]);
  assert.deepEqual(statusAnteriores("enviada"), []);
  assert.match(motivoMeta(131047), /24h/);
  assert.match(motivoMeta(999, "Algo"), /Algo \(código 999\)/);
});

test("janela de 24h só vale no WhatsApp da Meta", () => {
  const agora = Date.parse("2026-12-07T12:00:00Z");
  const velha = "2026-12-06T11:00:00Z";
  assert.equal(janelaFechada("whatsapp_meta", velha, agora), true);
  assert.equal(janelaFechada("whatsapp_meta", "2026-12-06T13:00:00Z", agora), false);
  assert.equal(janelaFechada("whatsapp_meta", null, agora), true);
  assert.equal(janelaFechada("whatsapp_avisa", velha, agora), false);
  assert.equal(janelaFechada(null, velha, agora), false);
});

test("retomada: só aprovado com nome retomada*, sem variável fora do corpo", () => {
  const t = (name: string, text: string, extra: object = {}) =>
    ({ name, status: "APPROVED", language: "pt_BR", components: [{ type: "BODY", text }], ...extra });
  const r = modelosDeRetomada([
    t("retomada_atendimento", "Oi {{1}}, aqui é da {{2}}."),
    t("retomada_curta", "Aqui é da {{1}}."),
    t("alerta_gerente", "{{1}}"),
    t("retomada_pendente", "x", { status: "PENDING" }),
    t("retomada_tres", "{{1}} {{2}} {{3}}"),
  ], "Ana Paula", "Loja X");
  assert.deepEqual(r.map((m) => m.texto), ["Oi Ana, aqui é da Loja X.", "Aqui é da Loja X."]);
  assert.deepEqual(r[0].params, ["Ana", "Loja X"]);
});

test("carro: só dado do cadastro", () => {
  const v = { id: "abc", marca: "VW", modelo: "Polo Track", versao: "Track", ano: 2023, ano_modelo: 2024, quilometragem_estimada: 45000, preco_sugerido: 69990 };
  assert.equal(textoDoCarro(v, "https://loja.com"), "VW Polo Track\nAno: 2023/2024\nKm: 45.000\nPreço: R$ 69.990\nMais fotos: https://loja.com/abc");
  assert.equal(textoDoCarro({ id: "x", marca: "Fiat", modelo: "Uno" }, null), "Fiat Uno");
  assert.match(textoDoCarro({ ...v, preco_de: 75000 }, null), /de R\$ 75\.000 por R\$ 69\.990/);
  assert.equal(fotosDoCarro({ fotos: ["https://a/1", "https://a/2", "https://a/3", "https://a/4", "https://a/5"] }).length, 4);
  assert.deepEqual(fotosDoCarro({ fotos: [], capa_marketing_url: "https://a/c" }), ["https://a/c"]);
});
