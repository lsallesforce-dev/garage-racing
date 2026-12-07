# Envio pelo Chat (etapa B)

Uma requisição a `/api/chat/send` = uma mensagem no canal = uma linha em `mensagens`.
Canal e destino vêm do banco (`lib/chat-canal.ts`). Regras puras: `lib/chat-envio.ts`.

## Anexos
| Tipo | Onde fica | WhatsApp | Instagram | Messenger |
|---|---|---|---|---|
| Foto JPG/PNG | `fotos-clientes` (privado) | 5 MB | 8 MB | 8 MB |
| Vídeo MP4 | R2 `videos-estoque/chat/` (público, nome aleatório) | 16 MB | 25 MB | 25 MB |
| Áudio | `fotos-clientes` | 15 MB | 15 MB (m4a, aac, wav) | 15 MB |
| PDF | `fotos-clientes` | 15 MB | não aceita | 15 MB |

Áudio e PDF dependem da migration 080.

## Falha
- Recusa na hora: nada é gravado. A bolha fica no Chat com "tentar de novo"
  (`localStorage`, só neste aparelho).
- Falha depois, por webhook (Meta): `status_envio='falhou'` + `erro_envio`.
  Nunca usar `delivered`: o cron `reprocessar-pendentes` reenvia `delivered=false`.

## Status por canal
- WhatsApp Meta: enviada, entregue, lida, falhou.
- WhatsApp Avisa: só enviada (o webhook assina apenas `Message`).
- Instagram: lida (campo `messaging_seen` precisa estar assinado no painel do app).
- Messenger: entregue e lida (`message_deliveries`, `message_reads`; Página já
  conectada precisa reconectar o Facebook para assinar).

## Modelo de retomada (WhatsApp Meta, fora das 24h)
O Chat só oferece modelo **aprovado**, `pt_BR`, com nome começando em `retomada`.
Corpo com 1 variável: `{{1}}` = loja. Com 2: `{{1}}` = primeiro nome do cliente,
`{{2}}` = loja.

## Testes
`npx tsx scripts/test-chat-envio.ts` · `npx tsx scripts/test-chat-canal.ts`

## Produtividade (etapa C, migration 081 — NÃO aplicada)
- **Respostas rápidas** (`respostas_rapidas`): "/" no campo abre a lista e INSERE, não envia.
  `{nome}` e `{loja}` trocados na hora. Dono edita; vendedor só lê (RLS).
- **Nota interna** (`mensagens_internas`): nunca vai para `mensagens`, logo não chega à IA,
  ao cliente, às não lidas nem aos follow-ups. Vendedor do lead pode escrever.
- **Citação**: texto na Meta usa `context.message_id` quando a mensagem original tem
  `canal_msg_id`; senão (Avisa, Instagram, Messenger, ou id ausente) o trecho vai no texto
  (`“trecho”` + quebra). Só vale para texto: anexo, carro e modelo saem sem citação.
  O trecho gravado fica em `mensagens.citado_texto`.
- **Transferir** (`POST /api/chat/transferir`, só dono): troca `leads.vendedor_id`, grava nota
  automática "transferido por X para Y" e manda push ao vendedor.
- **Áudio**: a gravação sai direto da barra (lixeira ou enviar), sem janela de prévia nem
  legenda; arquivo de áudio pelo clipe continua com a prévia. O servidor converte
  antes de enviar (`lib/chat-audio.ts`, ffmpeg-static): WhatsApp recebe OGG/Opus mono (nota de
  voz), Instagram/Messenger M4A/AAC. O Chrome grava Opus em MP4 fragmentado, que a Meta recusa
  (131053). Anexo comum (mp3, m4a de celular, ogg no WhatsApp) passa sem conversão.
- Rascunho: localStorage por conversa e por modo (mensagem / nota).
