-- 083: índice de mensagens por data.
--
-- Os crons que olham "as mensagens da última hora" (pos-midia a cada 5 min,
-- reprocessar-pendentes, followup) não filtram por lead e hoje percorrem um
-- índice (lead_id, ...) inteiro: ~1.100 páginas lidas para devolver ~20 linhas.
-- pg_stat_statements em 08/12/2026: a consulta do pos-midia tinha média de
-- 583 ms (máx 6,3 s) em 11.936 chamadas, concorrendo com as telas do painel.
--
-- CONCURRENTLY não roda dentro de transação: colar SOZINHA no SQL Editor.

create index concurrently if not exists idx_mensagens_created on public.mensagens (created_at desc);
