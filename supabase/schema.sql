-- Planner (plan.chappy.fish): one row per planner entry ('item') or calendar
-- subscription ('sub'), per account. Shares the Money Thing login and project.
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Needs private.required_aal() from Money Thing's schema.sql (already in the project).

create table if not exists public.planner_items (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('item', 'sub')),
  id         text not null check (char_length(id) between 1 and 80),
  data       jsonb not null check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 300000),
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);

-- Row Level Security: nobody can read or write a row unless it is their own.
alter table public.planner_items enable row level security;
alter table public.planner_items force row level security;

revoke all on public.planner_items from anon, authenticated;
grant select, insert, update, delete on public.planner_items to authenticated;

drop policy if exists "read own planner"   on public.planner_items;
drop policy if exists "create own planner" on public.planner_items;
drop policy if exists "update own planner" on public.planner_items;
drop policy if exists "delete own planner" on public.planner_items;
drop policy if exists "planner needs 2-step when enrolled" on public.planner_items;

create policy "read own planner"   on public.planner_items for select to authenticated using ((select auth.uid()) = user_id);
create policy "create own planner" on public.planner_items for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "update own planner" on public.planner_items for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "delete own planner" on public.planner_items for delete to authenticated using ((select auth.uid()) = user_id);

-- Same rule as Money Thing: once an account has 2-step on, only 2-step sessions get in.
create policy "planner needs 2-step when enrolled" on public.planner_items
  as restrictive for all to authenticated
  using (array[(select auth.jwt() ->> 'aal')] <@ (select private.required_aal()))
  with check (array[(select auth.jwt() ->> 'aal')] <@ (select private.required_aal()));

-- Server-side timestamp, and a cap of 20,000 rows per account.
create or replace function public.planner_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' and (select count(*) from public.planner_items p where p.user_id = new.user_id) >= 20000 then
    raise exception 'planner_full' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists planner_touch on public.planner_items;
create trigger planner_touch before insert or update on public.planner_items
  for each row execute function public.planner_touch();
