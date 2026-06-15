-- ============================================================
-- Cyberia — Schéma Supabase (à coller dans SQL Editor)
-- ============================================================

-- Étape 1 — Tables ------------------------------------------------

-- Sessions ouvertes (une ligne = un poste en cours ; "Fermer" = DELETE)
create table if not exists public.sessions (
  id             text primary key,           -- id généré côté client
  ticket         int  not null,
  poste          text not null,
  client         text default '',
  duree_minutes  int  not null,
  debut_at       timestamptz not null,
  fin_at         timestamptz not null,
  rappel_notifie boolean not null default false,
  expire_notifie boolean not null default false,
  created_at     timestamptz not null default now()
);

-- Compteur de tickets, une ligne par jour
create table if not exists public.ticket_counter (
  day date primary key,
  n   int  not null default 0
);

-- Prochain ticket, atomique et race-safe (reset chaque jour)
-- ⚠️ Fuseau = jour LOCAL du cybercafé. Cameroun = 'Africa/Douala' (UTC+1).
create or replace function public.next_ticket()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  today date := (now() at time zone 'Africa/Douala')::date;
  v int;
begin
  insert into public.ticket_counter (day, n)
  values (today, 1)
  on conflict (day) do update set n = ticket_counter.n + 1
  returning n into v;
  return v;
end;
$$;

grant execute on function public.next_ticket() to anon;

-- Étape 2 — Temps réel -------------------------------------------
alter publication supabase_realtime add table public.sessions;

-- Étape 3 — RLS (MVP interne, politique permissive) --------------
-- ⚠️ La clé anon est publique : quiconque a l'URL + la clé peut lire/écrire.
--    Acceptable pour un outil interne peu exposé. Avant une vraie ouverture,
--    ajouter Supabase Auth (compte gestionnaire) et passer à `authenticated`.
alter table public.sessions enable row level security;
drop policy if exists "anon all sessions" on public.sessions;
create policy "anon all sessions" on public.sessions
  for all to anon using (true) with check (true);
