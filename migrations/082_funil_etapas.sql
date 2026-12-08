-- 082 — Funil editável por loja.
-- Só aditivo. NÃO aplicada: sem ela o Kanban e o Chat seguem com as 5 etapas
-- do sistema, e o editor do funil avisa que falta ativar.
--
-- leads.etapa_funil NÃO muda (CHECK da 002 continua): IA, crons e relatórios
-- só conhecem NOVO/INTERESSADO/AGENDADO/VENDIDO/PERDIDO. Etapa criada pela loja
-- fica em leads.etapa_custom_id e só vale para a exibição (Kanban/Chat).
--
-- funil_etapas:
--   chave preenchida = ajuste de etapa do sistema (rótulo, ordem, oculta)
--   chave nula       = etapa criada pela loja
--
-- RLS (padrão do projeto, ver 081): dono edita; vendedor do tenant só lê.

create table if not exists public.funil_etapas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  chave text check (chave in ('NOVO', 'INTERESSADO', 'AGENDADO', 'VENDIDO', 'PERDIDO')),
  nome text not null check (char_length(nome) between 1 and 30),
  ordem int not null default 0,
  oculta boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, chave)
);
create index if not exists idx_funil_etapas_user on public.funil_etapas (user_id);
alter table public.funil_etapas enable row level security;

drop policy if exists "fe_select" on public.funil_etapas;
create policy "fe_select" on public.funil_etapas for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.vendedores v
      where v.user_id = funil_etapas.user_id
        and v.auth_user_id = ((select auth.uid()))::text
    )
  );
drop policy if exists "fe_insert" on public.funil_etapas;
create policy "fe_insert" on public.funil_etapas for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists "fe_update" on public.funil_etapas;
create policy "fe_update" on public.funil_etapas for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "fe_delete" on public.funil_etapas;
create policy "fe_delete" on public.funil_etapas for delete to authenticated
  using (user_id = (select auth.uid()));

-- on delete restrict: etapa com lead dentro não pode ser excluída.
alter table public.leads
  add column if not exists etapa_custom_id uuid
  references public.funil_etapas (id) on delete restrict;
create index if not exists idx_leads_etapa_custom
  on public.leads (etapa_custom_id) where etapa_custom_id is not null;

notify pgrst, 'reload schema';
