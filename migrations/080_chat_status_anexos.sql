-- 080 — Chat etapa B: status de entrega por mensagem e anexos (áudio/PDF).
-- Só aditivo. Sem esta migration o Chat segue funcionando: texto, foto e vídeo
-- saem normalmente, só não há "entregue/lida/não entregue" gravado, e áudio/PDF
-- são recusados pelo Storage com aviso na tela.
--
-- RLS: nada novo. As colunas ficam em `mensagens`, que já tem RLS (migration
-- 011), e o bucket `fotos-clientes` continua privado, sem política para o
-- navegador (upload por URL assinada, leitura por /api/chat-media).

-- `delivered` NÃO é reaproveitado: o cron reprocessar-pendentes reenvia tudo que
-- está delivered=false.
alter table public.mensagens
  add column if not exists canal_msg_id text,
  add column if not exists status_envio text
    check (status_envio in ('enviada', 'entregue', 'lida', 'falhou')),
  add column if not exists erro_envio text;

create index if not exists idx_mensagens_canal_msg_id
  on public.mensagens (canal_msg_id)
  where canal_msg_id is not null;

-- Libera áudio e PDF no bucket privado (limite de 15 MB já existente).
update storage.buckets
set allowed_mime_types = (
  select array_agg(distinct t)
  from unnest(allowed_mime_types || array[
    'audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/wav',
    'application/pdf'
  ]) as t
)
where id = 'fotos-clientes' and allowed_mime_types is not null;
