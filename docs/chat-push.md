# Chat: não lidas e avisos de mensagem nova

## Para ligar

1. Aplicar `migrations/079_chat_nao_lidas_push.sql` (SQL Editor). Sem ela o Chat
   funciona como antes: sem contador, sem botões de som/aviso, sem push.
2. Cadastrar as chaves VAPID (só para o push com o painel fechado).

### Chaves VAPID (uma vez só)

Na pasta do projeto:

```powershell
npm install
```

```powershell
npx vercel login
```

```powershell
npx vercel link
```

```powershell
node scripts/vapid-vercel.mjs
```

O script gera o par e envia para a Vercel (Production) pela entrada padrão: os
valores não aparecem na tela nem ficam em arquivo. Depois, **Redeploy** do
último deploy (Vercel → Deployments → Redeploy).

| Variável | O que é |
|---|---|
| `VAPID_PUBLIC_KEY` | chave pública (o navegador recebe por `/api/chat/push`) |
| `VAPID_PRIVATE_KEY` | chave privada, marcada como Sensitive |
| `VAPID_SUBJECT` | opcional; contato `https:` ou `mailto:`. Padrão: o site |

Trocar as chaves invalida as inscrições; o painel reinscreve cada aparelho na
próxima vez que for aberto.

## Cada pessoa, em cada aparelho

No Chat, tocar em **Avisar** e aceitar a permissão. O alto-falante silencia o
som. No iPhone (iOS 16.4+) só funciona com o AutoZap instalado na Tela de Início.
Sair da conta desliga o push daquele aparelho.

## Regras

- Conta como não lida só mensagem do cliente, por usuário (dono e cada vendedor
  separados). Abrir a conversa marca como lida.
- Contador na lista em todas as conversas: verde em atendimento humano, cinza
  com a IA. Total do menu e do título da aba: só conversas em humano.
- Som e aviso com o painel aberto: dono nas conversas em humano; vendedor nas
  conversas dele.
- Push com o painel fechado: só conversa em humano, para o vendedor atribuído
  (ou o dono, se não houver vendedor com login). Máximo 1 por conversa a cada
  5 minutos. Texto: primeiro nome + "nova mensagem".
- O push sai das mensagens de WhatsApp, Instagram e Messenger
  (`processWhatsAppMessage`). Perguntas de OLX e Mercado Livre não disparam.

## Dependência

`web-push` 3.6.7 (versão fixa): assina o VAPID e criptografa o payload
(RFC 8291). Escrever essa criptografia à mão seria mais arriscado.
