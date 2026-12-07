-- 079: Chat — não lidas por usuário e inscrições de Web Push.
--
-- Só cria objetos NOVOS (2 tabelas de leitura, 1 de push, 2 funções). Nada em
-- tabela existente. Sem esta migration o painel funciona como antes.
--
-- Rollback:
--   drop function if exists public.chat_nao_lidas(uuid), public.chat_marcar_lida(uuid);
--   drop table if exists public.push_inscricoes, public.chat_leituras, public.chat_leituras_inicio;

-- ── Marco zero ───────────────────────────────────────────────────────────────
-- Sem isto, todo o histórico nasceria "não lido". Conta só o que chegou a
-- partir de 24h antes de aplicar.
create table if not exists public.chat_leituras_inicio (
  id    boolean primary key default true check (id),
  desde timestamptz not null default (now() - interval '24 hours')
);
insert into public.chat_leituras_inicio (id) values (true) on conflict (id) do nothing;

alter table public.chat_leituras_inicio enable row level security;
drop policy if exists "chat_leituras_inicio_leitura" on public.chat_leituras_inicio;
create policy "chat_leituras_inicio_leitura" on public.chat_leituras_inicio
  for select to authenticated using (true);

-- ── Até onde cada usuário (dono ou vendedor) leu cada conversa ───────────────
create table if not exists public.chat_leituras (
  auth_user_id   uuid        not null references auth.users(id) on delete cascade,
  lead_id        uuid        not null references public.leads(id) on delete cascade,
  tenant_user_id uuid        not null,
  lido_ate       timestamptz not null default now(),
  primary key (auth_user_id, lead_id)
);
create index if not exists idx_chat_leituras_lead on public.chat_leituras (lead_id);

alter table public.chat_leituras enable row level security;
-- Cada um só mexe na própria leitura, e só de lead que o RLS de `leads` já
-- deixa ele ver (dono: os seus; vendedor: os da garagem dele).
drop policy if exists "chat_leituras_proprio" on public.chat_leituras;
create policy "chat_leituras_proprio" on public.chat_leituras
  for all to authenticated
  using (auth_user_id = (select auth.uid()))
  with check (
    auth_user_id = (select auth.uid())
    and exists (
      select 1 from public.leads l
      where l.id = chat_leituras.lead_id and l.user_id = chat_leituras.tenant_user_id
    )
  );

-- ── Inscrições de Web Push ───────────────────────────────────────────────────
-- Só o servidor (service role) lê e grava: /api/chat/push valida o usuário.
create table if not exists public.push_inscricoes (
  endpoint       text        primary key,
  auth_user_id   uuid        not null references auth.users(id) on delete cascade,
  tenant_user_id uuid        not null,
  p256dh         text        not null,
  auth           text        not null,
  criado_em      timestamptz not null default now()
);
create index if not exists idx_push_inscricoes_usuario
  on public.push_inscricoes (tenant_user_id, auth_user_id);

alter table public.push_inscricoes enable row level security;
drop policy if exists "push_inscricoes_service_only" on public.push_inscricoes;
create policy "push_inscricoes_service_only" on public.push_inscricoes
  for all to authenticated using (false);

-- ── Contador ─────────────────────────────────────────────────────────────────
-- Só mensagem do CLIENTE conta (remetente 'usuario'); IA e loja são 'agente'.
-- SECURITY INVOKER: o RLS de leads/mensagens continua valendo. Dono vê a loja
-- toda; vendedor, só os leads atribuídos a ele (mesma regra da tela do Chat).
-- Usa o índice idx_mensagens_lead_remetente (migration 001).
create or replace function public.chat_nao_lidas(p_tenant uuid)
returns table (lead_id uuid, qtd integer, ultima timestamptz, humano boolean, nome text, wa_id text)
language sql stable security invoker set search_path = public
as $$
  with inicio as (
    select greatest(
      coalesce((select i.desde from chat_leituras_inicio i), now()),
      now() - interval '30 days'
    ) as desde
  ),
  meu as (
    select v.id from vendedores v
    where v.auth_user_id = (select auth.uid())::text and v.user_id = p_tenant
    limit 1
  )
  select l.id, m.qtd, m.ultima, coalesce(l.em_atendimento_humano, false), l.nome, l.wa_id
  from inicio i
  join leads l
    on l.user_id = p_tenant
   and l.updated_at >= i.desde
   and l.ia_liberada is distinct from false
   and ((select auth.uid()) = p_tenant or l.vendedor_id = (select id from meu))
  left join chat_leituras cl
    on cl.lead_id = l.id and cl.auth_user_id = (select auth.uid())
  cross join lateral (
    select count(*)::int as qtd, max(msg.created_at) as ultima
    from mensagens msg
    where msg.lead_id = l.id
      and msg.remetente = 'usuario'
      and msg.created_at > greatest(coalesce(cl.lido_ate, i.desde), i.desde)
  ) m
  where m.qtd > 0
  order by coalesce(l.em_atendimento_humano, false) desc, m.ultima desc
  limit 500
$$;

-- Hora do servidor, não do aparelho (relógio errado esconderia mensagem).
create or replace function public.chat_marcar_lida(p_lead uuid)
returns void
language sql security invoker set search_path = public
as $$
  insert into chat_leituras (auth_user_id, lead_id, tenant_user_id, lido_ate)
  select auth.uid(), l.id, l.user_id, now() from leads l where l.id = p_lead
  on conflict (auth_user_id, lead_id) do update set lido_ate = excluded.lido_ate
$$;

revoke all on function public.chat_nao_lidas(uuid), public.chat_marcar_lida(uuid) from public, anon;
grant execute on function public.chat_nao_lidas(uuid), public.chat_marcar_lida(uuid) to authenticated;
