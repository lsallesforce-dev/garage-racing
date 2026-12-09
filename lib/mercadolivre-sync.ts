// lib/mercadolivre-sync.ts
// Traz pro AutoZap todos os anúncios da conta ML do tenant — inclusive os criados
// direto no painel do ML — com status, qualidade e visitas. Casa cada item com o
// veículo do estoque por ml_item_id ou pela placa (LICENSE_PLATE).

import { supabaseAdmin } from "@/lib/supabase-admin";
import { getMLToken, mlHeaders, ML_API } from "@/lib/mercadolivre";

const soPlaca = (p: string | null | undefined) => (p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// Atributos de carro elétrico (e o horário de contato) não contam pra ficha de carro a combustão:
// a S10 com nota 66 só não tinha esses — e o ML não cobrava nada da ficha dela.
const ATTR_IGNORADOS = /^(BATTERY_|CHARGE|CHARGER_|CARS_BATTERY_|CONTACT_SCHEDULE$)/;

type Objetivo = { tipo: "ficha" | "video" | "fotos"; texto: string };

// A API do ML não expõe os objetivos de qualidade pra classificado de veículo
// (/item/{id}/performance → "Item classified is not supported"; health/actions → 403).
// Estimativa calibrada nos anúncios reais da APROVE (28/10): nota 50 = "2 objetivos" no painel
// (ficha técnica + vídeo); a S10 com ficha completa = 66, "1 objetivo" (vídeo). Descrição curta
// NÃO conta — os de 50 têm 256–370 caracteres e o painel mostra só 2.
function objetivosQualidade(it: any, attrsCategoria: { id: string; name: string }[]): Objetivo[] {
  const preenchidos = new Set((it.attributes ?? []).filter((a: any) => a.value_name).map((a: any) => a.id));
  const relevantes  = attrsCategoria.filter(a => !ATTR_IGNORADOS.test(a.id));
  // Equipamentos (HAS_*/WITH_*) primeiro nos exemplos — é o que o lojista sabe responder
  const faltando    = relevantes.filter(a => !preenchidos.has(a.id))
    .sort((a, b) => Number(/^(HAS|WITH)_/.test(b.id)) - Number(/^(HAS|WITH)_/.test(a.id)));
  const obj: Objetivo[] = [];
  const pct = Math.round(((relevantes.length - faltando.length) / relevantes.length) * 100);
  // Fiesta foi de 50 pra 66 com 92% (faltando só itens que ninguém lista) — o ML não exige 100%.
  if (pct < 90) {
    const ex  = faltando.slice(0, 5).map(a => a.name.toLowerCase()).join(", ");
    obj.push({ tipo: "ficha", texto: `Completar a ficha técnica (${pct}% preenchida — faltam ${faltando.length} itens, ex.: ${ex})` });
  }
  if (!it.video_id) obj.push({ tipo: "video", texto: "Adicionar vídeo do YouTube ao anúncio" });
  if ((it.pictures ?? []).length < 10) obj.push({ tipo: "fotos", texto: `Só ${(it.pictures ?? []).length} fotos — o ML favorece 10 ou mais` });
  return obj;
}

const STATUS_ML: Record<string, string> = {
  active:       "ativo",
  paused:       "pausado",
  closed:       "removido",
  under_review: "pendente",
  // Recém-criado: ML ainda baixando fotos / confirmando a cota do pacote
  not_yet_active: "pendente",
  inactive:     "pausado",
};

const ATTRS_ITEM = "id,title,price,status,health,date_created,pictures,attributes,permalink,video_id,category_id,seller_custom_field";
const espera = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Lê itens do ML tolerando o 403 "ResourceDeprecated" intermitente do multiget
 * (GET /items?ids=…): desde dezembro/2026 ele falha ~50–70% das vezes, qualquer que seja o
 * tamanho do lote, e a sync lia 0 de 40 anúncios da APROVE. O item único não é afetado.
 * Estratégia: multiget com até 3 tentativas; se ainda falhar, lê o lote 1 a 1.
 *
 * `naoLidos` = o ML não respondeu (NÃO significa que o item sumiu — quem chama não pode
 * fechar nem remover nada com base nisso). `naoExistem` = 404 de verdade.
 */
export async function lerItensML(token: string, ids: string[]): Promise<{ lidos: any[]; naoExistem: string[]; naoLidos: string[] }> {
  const lidos: any[] = [];
  const naoExistem: string[] = [];
  const naoLidos: string[] = [];
  const H = mlHeaders(token);

  const um = async (id: string) => {
    for (let t = 0; t < 3; t++) {
      const r = await fetch(`${ML_API}/items/${id}?attributes=${ATTRS_ITEM}`, { headers: H }).catch(() => null);
      if (r?.ok) { const j = await r.json().catch(() => null); if (j?.id) { lidos.push(j); return; } }
      else if (r?.status === 404) { naoExistem.push(id); return; }
      await espera(400 * (t + 1));
    }
    naoLidos.push(id);
  };

  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    let arr: any[] | null = null;
    for (let t = 0; t < 3 && !arr; t++) {
      const r = await fetch(`${ML_API}/items?ids=${lote.join(",")}&attributes=${ATTRS_ITEM}`, { headers: H }).catch(() => null);
      const j = r?.ok ? await r.json().catch(() => null) : null;
      if (Array.isArray(j) && j.length === lote.length) arr = j;
      else await espera(500 * (t + 1));
    }
    if (arr) {
      // O multiget responde na ordem pedida; o corpo do 404 não traz o id
      const falhos: string[] = [];
      arr.forEach((x, k) => {
        if (x?.code === 200) lidos.push(x.body);
        else if (x?.code === 404) naoExistem.push(lote[k]);
        else falhos.push(lote[k]);
      });
      for (let k = 0; k < falhos.length; k += 5) await Promise.all(falhos.slice(k, k + 5).map(um));
      continue;
    }
    console.warn(`⚠️ ML sync: multiget instável (${lote.length} itens) — lendo 1 a 1`);
    for (let k = 0; k < lote.length; k += 5) await Promise.all(lote.slice(k, k + 5).map(um));
  }
  return { lidos, naoExistem, naoLidos };
}

export async function syncAnunciosML(
  userId: string,
): Promise<{ sincronizados: number; semVeiculo: string[]; lidos: number; total: number; naoLidos: number } | null> {
  const token = await getMLToken(userId);
  if (!token) return null;

  const { data: cfgRows } = await supabaseAdmin
    .from("config_garage")
    .select("ml_user_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(1);
  const mlUserId = cfgRows?.[0]?.ml_user_id;
  if (!mlUserId) return null;

  // 1. Todos os itens da conta (paginado; search devolve ativos + pausados + em revisão)
  const ids: string[] = [];
  for (let offset = 0; offset < 1000; offset += 50) {
    const r = await fetch(`${ML_API}/users/${mlUserId}/items/search?limit=50&offset=${offset}`, { headers: mlHeaders(token) });
    if (!r.ok) { console.error("❌ ML sync: items/search falhou", r.status); return null; }
    const j = await r.json();
    ids.push(...(j.results ?? []));
    if (ids.length >= (j.paging?.total ?? 0) || !(j.results ?? []).length) break;
  }

  // 2. Detalhe de cada item (multiget com retentativa; cai pra leitura 1 a 1 — ver lerItensML)
  const leitura = await lerItensML(token, ids);
  const itens: any[] = leitura.lidos;
  let naoLidos = leitura.naoLidos.length;
  if (naoLidos) console.error(`❌ ML sync ${userId}: ${naoLidos} de ${ids.length} itens sem leitura — ficam como estão`);

  // 2b. Anúncio que o AutoZap tem e a busca não trouxe: pergunta direto ao ML. A busca
  // da conta demora a indexar item novo — a BMW publicada às 19:14:32 foi marcada
  // "removido" 4 s depois só por ainda não estar nela (APROVE, 04/11/2026).
  const { data: existentes } = await supabaseAdmin
    .from("anuncios")
    .select("veiculo_id, portal_ad_id, descricao, publicado_em, status")
    .eq("user_id", userId)
    .eq("portal", "mercadolivre");
  const naBusca = new Set(ids);
  const fora = (existentes ?? [])
    // "removido" também é reconferido: pode ter sido marcado pela busca atrasada (T-Cross, 04/11)
    .filter(a => a.portal_ad_id && !naBusca.has(a.portal_ad_id) && a.status !== "deletado")
    .map(a => a.portal_ad_id as string);
  // Item que o ML não respondeu fica como está: na dúvida, não mexe
  const leituraFora = fora.length ? await lerItensML(token, fora) : { lidos: [], naoExistem: [], naoLidos: [] };
  itens.push(...leituraFora.lidos);                   // existe: entra no upsert com o status real
  const naoExistem: string[] = leituraFora.naoExistem;
  naoLidos += leituraFora.naoLidos.length;

  // 3. Visitas — o endpoint só aceita 1 id por chamada
  const visitas: Record<string, number> = {};
  await Promise.all(itens.map(async it => {
    const r = await fetch(`${ML_API}/visits/items?ids=${it.id}`, { headers: mlHeaders(token) }).catch(() => null);
    if (r?.ok) visitas[it.id] = Number((await r.json())?.[it.id] ?? 0);
  }));

  // Atributos visíveis da categoria — base da ficha técnica (endpoint público)
  const attrsCategoria: { id: string; name: string }[] = await fetch(`${ML_API}/categories/MLB1744/attributes`)
    .then(r => (r.ok ? r.json() : []))
    .then((l: any[]) => l.filter(a => !a.tags?.hidden && !a.tags?.read_only).map(a => ({ id: a.id, name: a.name })))
    .catch(() => []);

  // 4. Casa com o estoque: ml_item_id primeiro, depois placa
  const { data: veiculos } = await supabaseAdmin
    .from("veiculos")
    .select("id, placa, ml_item_id, relatorio_ia, detalhes_inspecao, fotos, status_venda")
    .eq("user_id", userId);
  const porItem  = new Map((veiculos ?? []).filter(v => v.ml_item_id).map(v => [v.ml_item_id as string, v]));
  const porPlaca = new Map((veiculos ?? []).filter(v => soPlaca(v.placa)).map(v => [soPlaca(v.placa), v]));
  const idsEstoque = new Set((veiculos ?? []).map(v => v.id as string));

  // Fecha no ML. Nunca lança: o sync não pode parar por causa de um item.
  const fechar = async (it: any, motivo: string) => {
    const r = await fetch(`${ML_API}/items/${it.id}`, { method: "PUT", headers: mlHeaders(token), body: JSON.stringify({ status: "closed" }) }).catch(() => null);
    if (r?.ok) { it.status = "closed"; console.log(`🗑️ ML sync ${userId}: ${it.id} "${it.title}" fechado — ${motivo}`); }
    else console.error(`❌ ML sync ${userId}: fechar ${it.id} (${motivo}) falhou`, r?.status);
    return !!r?.ok;
  };

  const existente = new Map((existentes ?? []).map(a => [a.veiculo_id, a]));

  const semVeiculo: string[] = [];
  const agora = new Date().toISOString();
  let sincronizados = 0;

  for (const it of itens) {
    const placa = soPlaca(it.attributes?.find((a: any) => a.id === "LICENSE_PLATE")?.value_name);
    const v = porItem.get(it.id) ?? (placa ? porPlaca.get(placa) : undefined);
    const noAr = it.status === "active" || it.status === "paused";
    // seller_custom_field = id do carro, gravado pelo AutoZap ao publicar (ou abaixo, quando casa).
    // Só anúncio com essa marca é fechado sem carro: criado à mão no painel do ML não entra.
    const marcaAutoZap = /^[0-9a-f-]{36}$/i.test(it.seller_custom_field ?? "") ? it.seller_custom_field as string : null;
    if (!v) {
      if (noAr && marcaAutoZap && !idsEstoque.has(marcaAutoZap)) await fechar(it, "carro apagado do estoque");
      else semVeiculo.push(`${it.id} ${it.title}`);
      continue;
    }
    // Carro vendido com anúncio no ar: a venda fecha na hora (lib/veiculo-vendido), isto pega o que escapou
    if (noAr && v.status_venda === "VENDIDO") await fechar(it, "carro vendido");
    if (it.seller_custom_field !== v.id) {
      await fetch(`${ML_API}/items/${it.id}`, { method: "PUT", headers: mlHeaders(token), body: JSON.stringify({ seller_custom_field: v.id }) })
        .catch(() => null);
    }

    const status = STATUS_ML[it.status] ?? it.status;
    const antes  = existente.get(v.id);
    const { error } = await supabaseAdmin.from("anuncios").upsert({
      user_id:      userId,
      veiculo_id:   v.id,
      portal:       "mercadolivre",
      portal_ad_id: it.id,
      status,
      titulo:       it.title,
      descricao:    antes?.descricao ?? (v.relatorio_ia || v.detalhes_inspecao || null),
      preco:        it.price,
      // Card mostra a foto do estoque (capa escolhida pela loja); a do ML só se o carro não tiver
      fotos:        (Array.isArray(v.fotos) && v.fotos.filter(Boolean).length
                      ? v.fotos.filter(Boolean)
                      : (it.pictures ?? []).map((p: any) => p.secure_url ?? p.url).filter(Boolean)).slice(0, 25),
      snapshot: {
        listing_type: "silver",
        category:     it.category_id ?? "MLB1744",
        permalink:    it.permalink,
        qualidade:    it.health != null ? Math.round(Number(it.health) * 100) : null,
        visitas:      visitas[it.id] ?? null,
        ml_status:    it.status,
        // Objetivos calibrados na ficha de carro (MLB1744); moto tem outra ficha
        objetivos:    attrsCategoria.length && it.category_id === "MLB1744" ? objetivosQualidade(it, attrsCategoria) : null,
        sincronizado_em: agora,
      },
      publicado_em:  antes?.publicado_em ?? it.date_created,
      atualizado_em: agora,
    }, { onConflict: "veiculo_id,portal" });
    if (error) { console.error("❌ ML sync: upsert anuncios", it.id, error.message); continue; }

    if (v.ml_item_id !== it.id || status === "removido") {
      await supabaseAdmin.from("veiculos")
        .update({ ml_item_id: status === "removido" ? null : it.id, status_ml: status === "ativo" ? "publicado" : status })
        .eq("id", v.id);
    }
    sincronizados++;
  }

  // 5. Só vira "removido" sem passar pelo upsert o item que o ML diz que não existe (404).
  // Encerrado no painel volta como "closed" no 2b e já cai em "removido" pelo STATUS_ML.
  const sumidos = naoExistem.filter(Boolean);
  if (sumidos.length) {
    await supabaseAdmin.from("anuncios")
      .update({ status: "removido", atualizado_em: agora })
      .eq("user_id", userId).eq("portal", "mercadolivre").in("portal_ad_id", sumidos).neq("status", "deletado");
  }

  if (semVeiculo.length) console.warn(`⚠️ ML sync ${userId}: ${semVeiculo.length} anúncio(s) sem veículo no estoque (placa não bate):`, semVeiculo.join(" | "));
  console.log(`🔄 ML sync ${userId}: ${itens.length} itens lidos (${ids.length} na conta), ${sincronizados} gravados, ${naoLidos} sem leitura`);
  return { sincronizados, semVeiculo, lidos: itens.length, total: ids.length + fora.length, naoLidos };
}
