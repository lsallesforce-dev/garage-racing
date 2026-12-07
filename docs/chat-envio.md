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
