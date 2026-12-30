-- People statement sign-ins for cloud workspaces (Postgres 0007).
--
-- Apply with the Supabase SQL editor (see db/migrations/README.md); it is not
-- run automatically. Lets a budget owner give one person a username and
-- password that opens only that person's read-only statement on any device at
-- #people.
--
-- The password is never stored here. The browser derives a PBKDF2-SHA-256
-- proof from the password and salt; this schema stores only SHA-256(proof) as
-- the verifier. Sign-in compares the digest of the presented proof. The
-- anonymous sign-in functions return only the one matching statement snapshot.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.people_portals (
  id text primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  person text not null,
  username text not null,
  username_key text not null,
  salt text not null,
  iterations integer not null default 600000,
  verifier text not null,
  statement jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint people_portals_person_len check (char_length(person) between 1 and 120),
  constraint people_portals_username_key_len check (char_length(username_key) between 3 and 80),
  constraint people_portals_username_key_unique unique (username_key),
  constraint people_portals_iterations_range check (iterations between 100000 and 5000000),
  constraint people_portals_statement_object check (jsonb_typeof(statement) = 'object')
);

create table if not exists public.people_portal_feedback (
  id text primary key,
  portal_id text not null references public.people_portals (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  person text not null,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  constraint people_portal_feedback_message_len check (char_length(message) between 3 and 2000)
);

create index if not exists people_portals_owner on public.people_portals (owner_id);
create index if not exists people_portal_feedback_owner on public.people_portal_feedback (owner_id, created_at desc);

alter table public.people_portals enable row level security;
alter table public.people_portal_feedback enable row level security;

-- The anonymous role never reads or writes these tables directly. A person
-- signs in only through the SECURITY DEFINER functions below.
revoke all on public.people_portals from public, anon;
revoke all on public.people_portal_feedback from public, anon;
grant select, insert, update, delete on public.people_portals to authenticated;
grant select, update, delete on public.people_portal_feedback to authenticated;

drop policy if exists "people portals read own" on public.people_portals;
drop policy if exists "people portals insert own" on public.people_portals;
drop policy if exists "people portals update own" on public.people_portals;
drop policy if exists "people portals delete own" on public.people_portals;
drop policy if exists "people portal feedback read own" on public.people_portal_feedback;
drop policy if exists "people portal feedback update own" on public.people_portal_feedback;
drop policy if exists "people portal feedback delete own" on public.people_portal_feedback;

create policy "people portals read own" on public.people_portals
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy "people portals insert own" on public.people_portals
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "people portals update own" on public.people_portals
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "people portals delete own" on public.people_portals
  for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "people portal feedback read own" on public.people_portal_feedback
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy "people portal feedback update own" on public.people_portal_feedback
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "people portal feedback delete own" on public.people_portal_feedback
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- Owner publishes or replaces one sign-in. The password proof is turned into a
-- SHA-256 verifier here, so the raw proof is never stored. Replacing the same
-- person removes their older sign-in row and its feedback.
create or replace function public.financehub_portal_publish(p_portal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_portal->>'id', '')), '');
  v_person text := btrim(coalesce(p_portal->>'person', ''));
  v_username text := btrim(coalesce(p_portal->>'username', ''));
  v_key text := lower(btrim(coalesce(p_portal->>'usernameKey', p_portal->>'username', '')));
  v_salt text := coalesce(p_portal->>'salt', '');
  v_hash text := coalesce(p_portal->>'hash', '');
  v_iterations integer := coalesce(nullif(p_portal->>'iterations', '')::integer, 600000);
  v_statement jsonb := p_portal->'statement';
  v_existing public.people_portals%rowtype;
begin
  if v_user is null then
    raise exception 'Sign in to create a people sign-in.' using errcode = '42501';
  end if;
  if v_id is null or char_length(v_id) > 80 then
    raise exception 'The sign-in id is missing.' using errcode = '22023';
  end if;
  if char_length(v_person) not between 1 and 120 then
    raise exception 'Choose the person for this sign-in.' using errcode = '22023';
  end if;
  if char_length(v_key) not between 3 and 80 or v_key ~ '\s' then
    raise exception 'Use a valid username for the sign-in.' using errcode = '22023';
  end if;
  if v_username = '' or lower(v_username) <> v_key then
    raise exception 'The username does not match its key.' using errcode = '22023';
  end if;
  if v_salt = '' or v_hash = '' then
    raise exception 'The password proof is missing.' using errcode = '22023';
  end if;
  if v_iterations not between 100000 and 5000000 then
    raise exception 'The password derivation strength is out of range.' using errcode = '22023';
  end if;
  if v_statement is null or jsonb_typeof(v_statement) <> 'object' then
    raise exception 'The statement snapshot is missing.' using errcode = '22023';
  end if;
  if octet_length(v_statement::text) > 500000 then
    raise exception 'The statement snapshot is too large.' using errcode = '22023';
  end if;

  select * into v_existing from public.people_portals where id = v_id for update;
  if found and v_existing.owner_id <> v_user then
    raise exception 'That sign-in belongs to another budget.' using errcode = '42501';
  end if;

  delete from public.people_portals
    where owner_id = v_user and person = v_person and id <> v_id;

  if exists (select 1 from public.people_portals where username_key = v_key and id <> v_id) then
    raise exception 'That username is already used by another people sign-in.' using errcode = '23505';
  end if;

  if v_existing.id is not null then
    update public.people_portals
      set person = v_person,
          username = v_username,
          username_key = v_key,
          salt = v_salt,
          iterations = v_iterations,
          verifier = encode(extensions.digest(v_hash, 'sha256'), 'hex'),
          statement = v_statement,
          updated_at = now()
      where id = v_id;
  else
    insert into public.people_portals (
      id, owner_id, person, username, username_key, salt, iterations,
      verifier, statement, created_at, updated_at
    ) values (
      v_id, v_user, v_person, v_username, v_key, v_salt, v_iterations,
      encode(extensions.digest(v_hash, 'sha256'), 'hex'), v_statement, now(), now()
    );
  end if;

  return jsonb_build_object('id', v_id, 'updatedAt', now());
end;
$$;

revoke all on function public.financehub_portal_publish(jsonb) from public, anon;
grant execute on function public.financehub_portal_publish(jsonb) to authenticated;

-- Owner refreshes the stored statement snapshot without changing credentials.
create or replace function public.financehub_portal_update_statement(p_id text, p_statement jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_id text := nullif(btrim(coalesce(p_id, '')), '');
begin
  if v_user is null then
    raise exception 'Sign in to update a people sign-in.' using errcode = '42501';
  end if;
  if v_id is null then
    raise exception 'The sign-in id is missing.' using errcode = '22023';
  end if;
  if p_statement is null or jsonb_typeof(p_statement) <> 'object' then
    raise exception 'The statement snapshot is missing.' using errcode = '22023';
  end if;
  if octet_length(p_statement::text) > 500000 then
    raise exception 'The statement snapshot is too large.' using errcode = '22023';
  end if;

  update public.people_portals
    set statement = p_statement,
        updated_at = now()
    where id = v_id and owner_id = v_user;
  if not found then
    raise exception 'That people sign-in was not found.' using errcode = 'P0002';
  end if;

  return jsonb_build_object('id', v_id, 'updatedAt', now());
end;
$$;

revoke all on function public.financehub_portal_update_statement(text, jsonb) from public, anon;
grant execute on function public.financehub_portal_update_statement(text, jsonb) to authenticated;

-- Public salt and iteration count for a username. No secret is returned.
create or replace function public.financehub_portal_challenge(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('salt', salt, 'iterations', iterations)
  from public.people_portals
  where username_key = lower(btrim(coalesce(p_username, '')));
$$;

revoke all on function public.financehub_portal_challenge(text) from public;
grant execute on function public.financehub_portal_challenge(text) to anon, authenticated;

-- Anonymous sign-in: returns only the matching statement snapshot, or null.
create or replace function public.financehub_portal_signin(p_username text, p_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_row public.people_portals%rowtype;
begin
  if p_hash is null or p_hash = '' then
    return null;
  end if;
  select * into v_row
    from public.people_portals
    where username_key = lower(btrim(coalesce(p_username, '')));
  if not found then
    return null;
  end if;
  if v_row.verifier <> encode(extensions.digest(p_hash, 'sha256'), 'hex') then
    return null;
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'person', v_row.person,
    'username', v_row.username,
    'usernameKey', v_row.username_key,
    'statement', v_row.statement,
    'updatedAt', v_row.updated_at
  );
end;
$$;

revoke all on function public.financehub_portal_signin(text, text) from public;
grant execute on function public.financehub_portal_signin(text, text) to anon, authenticated;

-- A signed-in person sends feedback to the budget owner without reading the
-- table: the function verifies the same proof and inserts one scoped row.
create or replace function public.financehub_portal_feedback(p_username text, p_hash text, p_message text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.people_portals%rowtype;
  v_message text := btrim(coalesce(p_message, ''));
  v_id text := 'feedback_' || replace(gen_random_uuid()::text, '-', '');
begin
  if char_length(v_message) < 3 or char_length(v_message) > 2000 then
    raise exception 'Write a message between 3 and 2000 characters.' using errcode = '22023';
  end if;
  select * into v_row
    from public.people_portals
    where username_key = lower(btrim(coalesce(p_username, '')));
  if not found
    or p_hash is null
    or p_hash = ''
    or v_row.verifier <> encode(extensions.digest(p_hash, 'sha256'), 'hex') then
    raise exception 'Sign in again to send feedback.' using errcode = '42501';
  end if;

  insert into public.people_portal_feedback (id, portal_id, owner_id, person, message)
  values (v_id, v_row.id, v_row.owner_id, v_row.person, v_message);

  return jsonb_build_object('id', v_id, 'createdAt', now());
end;
$$;

revoke all on function public.financehub_portal_feedback(text, text, text) from public;
grant execute on function public.financehub_portal_feedback(text, text, text) to anon, authenticated;
