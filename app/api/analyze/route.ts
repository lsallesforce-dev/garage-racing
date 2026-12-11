import { geminiFlashSales, generateEmbedding } from "@/lib/gemini";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { rateLimit } from "@/lib/redis";
import { NextRequest, NextResponse } from "next/server";
import { agendarVideoWhatsApp } from "@/lib/video-whatsapp";

// Vercel Pro: 300s | Hobby: 60s
// Análise de vídeo com Gemini Vision pode levar 2-5 min para vídeos grandes
import { gateLimiteCarros } from "@/lib/plano-servidor";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const { videoUrl, vendedorId, veiculoId } = await req.json();

    if (!videoUrl || !vendedorId) {
      return NextResponse.json(
        { error: "Missing videoUrl or vendedorId" },
        { status: 400 }
      );
    }

    // Pega o user_id da sessão autenticada
    const serverClient = await createSupabaseServerClient();
    const { data: { user } } = await serverClient.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
    }
    const role = user.app_metadata?.role ?? user.user_metadata?.role;
    const ownerId = user.app_metadata?.owner_user_id ?? user.user_metadata?.owner_user_id;
    const userId = role === "vendedor" ? (ownerId ?? user.id) : user.id;

    // Rate limit: 10 análises por minuto por usuário (Gemini é caro)
    const rl = await rateLimit(`analyze:${userId}`, 10, 60);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Muitas requisições. Aguarde antes de analisar outro vídeo." },
        { status: 429 }
      );
    }

    // Carro novo: checa o limite do plano ANTES de gastar Gemini com o vídeo.
    if (!veiculoId) {
      const limite = await gateLimiteCarros(userId);
      if (limite) return limite;
    }

    // 1. Fetch video from URL — valida host para evitar SSRF
    const allowedHosts = [
      process.env.R2_PUBLIC_URL,
      process.env.NEXT_PUBLIC_SUPABASE_URL,
    ].filter(Boolean).map((h) => new URL(h!).hostname);

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(videoUrl);
    } catch {
      return NextResponse.json({ error: "videoUrl inválida" }, { status: 400 });
    }
    if (parsedUrl.protocol !== "https:" || !allowedHosts.includes(parsedUrl.hostname)) {
      return NextResponse.json({ error: "videoUrl não permitida" }, { status: 400 });
    }

    const videoResp = await fetch(videoUrl);
    if (!videoResp.ok) {
      throw new Error(`Failed to fetch video: ${videoResp.statusText}`);
    }
    const videoBuffer = await videoResp.arrayBuffer();

    // 2. PROMPT DE ENGENHARIA "SUPER AVALIADOR MULTIMODAL"
    const promptSistema = `Você é o Avaliador Chefe da AutoZap. Analise o VÍDEO e o ÁUDIO.

    CRITÉRIOS DE ELITE:
    1. AMBIENTE: Identifique se é "CONCESSIONÁRIA" (Showroom, luz forte, banners) ou "PÁTIO/RUA".
    2. CONDIÇÃO: Identifique se é "0KM" (fala do vendedor, pneus novos, sem placa) ou "USADO".
    3. ESCUTA ATIVA: O vendedor citou valores? (Ex: R$ 488,00 de parcela, consórcio, bônus). Extraia exatamente o que foi dito no áudio.
    4. TÉCNICO: Se for Moto, cite cilindrada, torque, estilo (Naked, Sport). Se for Carro, cite tração, acessórios e opcionais.
    5. PONTOS FORTES: Liste fatos curtos e diretos como um vendedor de garagem falaria. Máximo 4 palavras por item. Sem frases completas, sem predicado, sem floreio. Exemplos corretos: "Pneus novos", "Motor turbo diesel", "Interior impecável", "IPVA 2026 pago", "Único dono", "Sem multas", "Completa de opcionais". Exemplos ERRADOS (não use): "Pneus novos garantindo segurança", "Interior impecavelmente conservado proporcionando conforto".
    6. OPCIONAIS: Com base no vídeo E no seu conhecimento sobre o modelo/versão identificado, liste TODOS os itens e equipamentos presentes neste veículo. Use EXATAMENTE os nomes desta lista (se o item não estiver aqui, não inclua):
       Segurança: "Airbag motorista", "Airbag passageiro", "Airbag lateral", "Airbag de cortina", "Freio ABS", "Controle de estabilidade (ESP)", "Controle de tração", "Assistente de partida em rampa", "Câmera de ré", "Sensor de ré", "Sensor dianteiro", "Alerta de ponto cego", "Alerta de colisão frontal", "Frenagem autônoma de emergência", "Alarme", "Trava elétrica"
       Conforto: "Ar condicionado", "Ar condicionado dual zone", "Ar quente", "Bancos em couro", "Bancos em tecido", "Bancos esportivos", "Banco do motorista elétrico", "Banco com ajuste lombar", "Volante multifuncional", "Volante com ajuste de altura", "Retrovisores elétricos", "Retrovisores com rebatimento elétrico", "Vidros elétricos", "Teto solar", "Teto panorâmico", "Desembaçador traseiro", "Limpador traseiro", "Direção hidráulica", "Direção elétrica"
       Tecnologia: "Central multimídia", "Tela touch", "Apple CarPlay", "Android Auto", "GPS / Navegação", "Bluetooth", "Entrada USB", "Entrada auxiliar", "Cruise control", "Cruise control adaptativo", "Chave presencial (keyless)", "Partida por botão (push start)", "Carregamento wireless", "Som premium", "Câmera 360°"
       Performance: "Tração 4x4", "Tração integral", "Tração dianteira", "Tração traseira", "Reduzida", "Diferencial traseiro bloqueável", "Modo off-road", "Suspensão a ar", "Freio a disco nas 4 rodas", "Pneus novos"
       Visual: "Rodas de liga leve", "Faróis de LED", "Faróis de xenônio", "Lâmpadas de neblina", "Rack de teto", "Estribo lateral", "Capota marítima", "Para-brisa térmico", "Grade cromada", "Pintura metálica", "Engate reboque"

    RETORNE APENAS JSON PURO:
    {
      "marca": "string",
      "modelo": "string",
      "versao": "string",
      "ano_modelo": number,
      "condicao": "0KM ou USADO",
      "local": "CONCESSIONÁRIA ou PÁTIO",
      "preco_sugerido": "number ou null — SÓ se o vendedor falou o preço no áudio ou ele aparece escrito no vídeo. NUNCA estime pela FIPE ou pelo mercado: sem preço dito, null",
      "parcelas": "string (ex: A partir de R$ 488 no consórcio)",
      "quilometragem_estimada": number,
      "cor": "string",
      "combustivel": "string (ex: Flex, Diesel, Elétrico)",
      "motor": "string (ex: 1.0 Turbo, 2.8 Diesel 4x4)",
      "categoria": "string — APENAS uma destas: Hatch, Sedan, SUV, Pick-up, Esportivo",
      "tipo_banco": "string (ex: Couro, Tecido, Bancos esportivos)",
      "estado_pneus": "string (ex: Novos, Bom estado, Desgastados)",
      "segundo_dono": "boolean (true se mencionado que é segundo dono)",
      "final_placa": "string (último dígito da placa se visível, senão null)",
      "pontos_fortes_venda": ["fato curto (máx 4 palavras)", "fato curto", "fato curto"],
      "opcionais": ["item exato da lista acima", "..."],
      "detalhes_inspecao": "Relatório técnico-comercial rico e persuasivo.",
      "transcricao_vendedor": "string",
      "tags_busca": "string"
    }`;

    const result = await geminiFlashSales.generateContent([
      promptSistema,
      {
        inlineData: {
          data: Buffer.from(videoBuffer).toString("base64"),
          mimeType: "video/mp4",
        },
      },
    ]);

    // 3. Limpeza e Parse do JSON
    const text = result.response.text();

    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error("IA não retornou um JSON válido: " + text);
    }

    const cleanJson = jsonMatch[0]
      .replace(/```json|```/g, "")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, " ")
      .trim();

    const carData = JSON.parse(cleanJson);

    // 4. Coerção de Dados
    const parsedData = {
      ...carData,
      ano_modelo: parseInt(String(carData.ano_modelo).replace(/\D/g, "")) || null,
      quilometragem_estimada: parseInt(String(carData.quilometragem_estimada).replace(/\D/g, "")) || 0,
      preco_sugerido: parseFloat(String(carData.preco_sugerido).replace(/[^\d.]/g, "")) || 0,
      condicao: String(carData.condicao || "USADO"),
      local: String(carData.local || "PÁTIO"),
      parcelas: String(carData.parcelas || ""),
    };

    // 5. Gerar Embedding para RAG (não-bloqueante — falha não impede o cadastro)
    const summaryForEmbedding = `${parsedData.categoria} ${parsedData.marca} ${parsedData.modelo} ${parsedData.versao} de cor ${parsedData.cor} ${parsedData.condicao} | opcionais: ${parsedData.pontos_fortes_venda?.join(", ")} | ${parsedData.detalhes_inspecao} ${parsedData.tags_busca}`;
    const embedding = await generateEmbedding(summaryForEmbedding);
    if (embedding) {
      console.log("Final Embedding Length to Supabase:", embedding.length);
    } else {
      console.warn("⚠️ Embedding indisponível — veículo será cadastrado sem busca semântica");
    }

    // 6a. Enriquecer veículo existente (só preenche campos vazios, sempre atualiza video_url)
    if (veiculoId) {
      const { data: existing, error: fetchError } = await supabaseAdmin
        .from("veiculos")
        .select("*")
        .eq("id", veiculoId)
        .eq("user_id", userId)
        .single();

      if (fetchError || !existing) {
        return NextResponse.json({ success: false, error: "Veículo não encontrado" }, { status: 404 });
      }

      const updates: Record<string, any> = { video_url: videoUrl };

      // Campos escalares — só preenche se vazio
      const scalarFields = [
        "marca", "modelo", "versao", "ano_modelo", "condicao", "local",
        // preco_sugerido NÃO entra: preço é decisão da loja. A IA chutava um valor
        // (Zafira da APROVE, 11/12: R$ 35.900 inventado, o certo era 40.900) e ele
        // ia pro estoque, pra IA do WhatsApp e pros anúncios.
        "parcelas", "quilometragem_estimada", "cor",
        "combustivel", "motor", "categoria", "tipo_banco", "estado_pneus",
        "final_placa", "detalhes_inspecao", "transcricao_vendedor", "tags_busca",
      ];
      for (const f of scalarFields) {
        if (!existing[f] && parsedData[f]) updates[f] = parsedData[f];
      }
      if (existing.segundo_dono == null && parsedData.segundo_dono != null) {
        updates.segundo_dono = parsedData.segundo_dono;
      }

      // Arrays — só preenche se vazio
      if ((!existing.opcionais || existing.opcionais.length === 0) && parsedData.opcionais?.length) {
        updates.opcionais = parsedData.opcionais;
      }
      if ((!existing.pontos_fortes_venda || existing.pontos_fortes_venda.length === 0) && parsedData.pontos_fortes_venda?.length) {
        updates.pontos_fortes_venda = parsedData.pontos_fortes_venda;
      }

      // Embedding — atualiza sempre (a nova análise é mais rica)
      if (embedding) updates.embedding = embedding;

      const { data, error } = await supabaseAdmin
        .from("veiculos")
        .update(updates)
        .eq("id", veiculoId)
        .select();

      if (error) {
        console.error("Supabase Update Error:", error);
        throw error;
      }

      console.log(`[analyze] Enriqueceu veículo ${veiculoId} com ${Object.keys(updates).length} campos`);
      // Versão de WhatsApp do vídeo, gerada já no upload (worker) — não no
      // primeiro pedido de um cliente.
      await agendarVideoWhatsApp(veiculoId, videoUrl);
      return NextResponse.json({ success: true, data, enriched: true, updatedFields: Object.keys(updates) });
    }

    // 6b. Inserir veículo novo
    const vehicleToInsert = {
      ...parsedData,
      video_url: videoUrl,
      vendedor_id: vendedorId,
      ...(embedding ? { embedding } : {}),
      user_id: userId,
    };

    const { data, error } = await supabaseAdmin
      .from("veiculos")
      .insert([vehicleToInsert])
      .select();

    if (error) {
      console.error("Supabase Error:", error);
      throw error;
    }

    await agendarVideoWhatsApp(data?.[0]?.id, videoUrl);

    // video_url já é a URL pública do R2 — retorna direto sem signed URL do Supabase
    return NextResponse.json({ success: true, data });

  } catch (error: unknown) {
    // Detalhe (erro do Gemini/Supabase) fica só no log — não vaza ao cliente
    console.error("Analysis Error:", error);
    return NextResponse.json(
      { success: false, error: "Falha ao analisar o vídeo. Tente novamente." },
      { status: 500 }
    );
  }
}