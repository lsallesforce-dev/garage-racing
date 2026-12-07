-- 081 — Chat etapa C: respostas rápidas, notas internas, citação.
-- Só aditivo. NÃO aplicada: sem ela o Chat funciona, mas somem o "/" (respostas
-- rápidas), a nota interna e o trecho citado gravado (a citação ainda vai no
-- texto do envio).
--
-- RLS (padrão do projeto, ver 011):
--   respostas_rapidas: dono (user_id = auth.uid()) edita; vendedor do tenant só lê.
--   mensagens_internas: dono e vendedor que enxerga o lead (leads.vendedor_id)
--     leem e escrevem; só o dono apaga. Nunca entra em `mensagens`, então não
--     chega à IA, ao cliente, às não lidas nem aos follow-ups.

-- ── Respostas rápidas por loja ──────────────────────────────────────────────
create table if not exists public.respostas_rapidas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  atalho text not null check (char_length(atalho) between 1 and 40),
  texto text not null check (char_length(texto) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_respostas_rapidas_user on public.respostas_rapidas (user_id);
alter table public.respostas_rapidas enable row level security;

drop policy if exists "rr_select" on public.respostas_rapidas;
create policy "rr_select" on public.respostas_rapidas for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.vendedores v
      where v.user_id = respostas_rapidas.user_id
        and v.auth_user_id = ((select auth.uid()))::text
    )
  );
drop policy if exists "rr_insert" on public.respostas_rapidas;
create policy "rr_insert" on public.respostas_rapidas for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists "rr_update" on public.respostas_rapidas;
create policy "rr_update" on public.respostas_rapidas for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "rr_delete" on public.respostas_rapidas;
create policy "rr_delete" on public.respostas_rapidas for delete to authenticated
  using (user_id = (select auth.uid()));

-- ── Notas internas (só a equipe vê) ─────────────────────────────────────────
create table if not exists public.mensagens_internas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  lead_id uuid not null references public.leads (id) on delete cascade,
  autor_nome text,
  tipo text not null default 'nota' check (tipo in ('nota', 'transferencia')),
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists idx_mensagens_internas_lead
  on public.mensagens_internas (lead_id, created_at);
alter table public.mensagens_internas enable row level security;

-- Lead visível para quem consulta: é do tenant e (dono, ou vendedor atribuído).
drop policy if exists "mi_select" on public.mensagens_internas;
create policy "mi_select" on public.mensagens_internas for select to authenticated
  using (
    exists (
      select 1 from public.leads l
      where l.id = mensagens_internas.lead_id
        and l.user_id = mensagens_internas.user_id
        and (
          l.user_id = (select auth.uid())
          or l.vendedor_id in (
            select v.id from public.vendedores v
            where v.user_id = l.user_id and v.auth_user_id = ((select auth.uid()))::text
          )
        )
    )
  );
drop policy if exists "mi_insert" on public.mensagens_internas;
create policy "mi_insert" on public.mensagens_internas for insert to authenticated
  with check (
    exists (
      select 1 from public.leads l
      where l.id = mensagens_internas.lead_id
        and l.user_id = mensagens_internas.user_id
        and (
          l.user_id = (select auth.uid())
          or l.vendedor_id in (
            select v.id from public.vendedores v
            where v.user_id = l.user_id and v.auth_user_id = ((select auth.uid()))::text
          )
        )
    )
  );
drop policy if exists "mi_delete" on public.mensagens_internas;
create policy "mi_delete" on public.mensagens_internas for delete to authenticated
  using (user_id = (select auth.uid()));

-- ── Citação gravada na resposta (trecho da mensagem respondida) ─────────────
alter table public.mensagens add column if not exists citado_texto text;
