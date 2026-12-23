-- ============================================================================
-- MedBench Atlas · Supabase Schema, Triggers & Row Level Security (RLS)
-- Target Project: medbench (PostgreSQL on Supabase)
--
-- HOW TO RUN:
--   1. Open Supabase Dashboard -> project "medbench" -> SQL Editor -> New Query
--   2. Scroll to the bottom of this file and replace 'YOUR_GITHUB_USERNAME'
--      with your actual GitHub username (e.g. 'sunmaokang').
--   3. Paste the entire script and click "Run".
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Admin Allowlist (managed ONLY via Supabase Dashboard / SQL Editor)
-- ----------------------------------------------------------------------------
create table if not exists public.admin_allowlist (
  github_username text primary key,
  note text default '',
  created_at timestamptz not null default now()
);

alter table public.admin_allowlist enable row level security;
-- Intentionally NO public policies on admin_allowlist:
-- Anonymous & authenticated clients cannot read or modify this table directly.

-- ----------------------------------------------------------------------------
-- 2. Verified User Profiles (populated strictly on auth.users INSERT trigger)
--    IMPORTANT: We copy github_username ONLY when provider is GitHub OAuth,
--    avoiding Supabase's user-editable user_metadata spoofing vector.
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  github_username text not null default '',
  full_name text not null default '',
  avatar_url text not null default '',
  is_github_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Public can read basic profiles" on public.profiles;
-- No client policies on profiles: it holds GitHub usernames. Trigger-only writes,
-- and reads only through functions (get_my_profile, admin_list_ratings).

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_provider text;
  v_providers jsonb;
  v_is_github boolean;
  v_username text;
begin
  v_provider := coalesce(new.raw_app_meta_data ->> 'provider', '');
  v_providers := coalesce(new.raw_app_meta_data -> 'providers', '[]'::jsonb);
  v_is_github := (v_provider = 'github') or (v_providers ? 'github');

  if v_is_github then
    v_username := coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'user_name'), ''),
      nullif(trim(new.raw_user_meta_data ->> 'preferred_username'), ''),
      'github_' || left(new.id::text, 8)
    );
  else
    v_username := '';
  end if;

  insert into public.profiles (id, github_username, full_name, avatar_url, is_github_verified)
  values (
    new.id,
    v_username,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', ''),
    v_is_github
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 3. Secure Admin Helper Functions
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    join public.admin_allowlist a
      on lower(p.github_username) = lower(a.github_username)
    where p.id = auth.uid()
      and p.is_github_verified = true
  );
$$;

create or replace function public.get_my_profile()
returns table (
  id uuid,
  github_username text,
  full_name text,
  avatar_url text,
  is_github_verified boolean,
  is_admin boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    p.id,
    p.github_username,
    p.full_name,
    p.avatar_url,
    p.is_github_verified,
    public.is_admin() as is_admin
  from public.profiles p
  where p.id = auth.uid();
$$;

revoke all on function public.get_my_profile() from public;
grant execute on function public.get_my_profile() to authenticated;

-- 4. Human ratings live in ratings.sql. Run that file after this one.

-- ----------------------------------------------------------------------------
-- 4b. Site settings: one row, switched by an admin in the console.
--     review_required = false (annotation stage): a new paper is public at once.
--     review_required = true: it waits in the queue until an admin approves it.
-- ----------------------------------------------------------------------------
create table if not exists public.site_settings (
  id boolean primary key default true check (id),
  review_required boolean not null default false,
  updated_by text not null default '',
  updated_at timestamptz
);
insert into public.site_settings (id) values (true) on conflict (id) do nothing;
alter table public.site_settings enable row level security;
revoke all on public.site_settings from public, anon, authenticated;   -- only through the functions below

create or replace function public.site_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('review_required', review_required) from public.site_settings;
$$;

create or replace function public.admin_set_review_required(p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Admin only';
  end if;
  update public.site_settings
     set review_required = p_on, updated_at = now(),
         updated_by = coalesce((select github_username from public.profiles where id = auth.uid()), '')
   where id;
end;
$$;

revoke all on function public.site_config(), public.admin_set_review_required(boolean) from public, anon, authenticated;
grant execute on function public.site_config() to anon, authenticated;
grant execute on function public.admin_set_review_required(boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Benchmark Submissions Table
--    status: 'pending' -> 'approved' | 'rejected'. With review switched off a new paper
--    starts as 'approved'; reviewed_at stays empty, so it can be told from a reviewed one.
-- ----------------------------------------------------------------------------
create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  bibkey text not null unique check (char_length(bibkey) between 3 and 140),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  submitter_github text not null default '',
  name text not null check (char_length(name) between 2 and 140),
  title text not null check (char_length(title) between 5 and 350),
  category text not null check (char_length(category) between 2 and 60),
  venue text not null check (char_length(venue) between 2 and 160),
  year int not null check (year between 2015 and 2030),
  doi text not null default '' check (char_length(doi) <= 200),
  repo_url text not null default '' check (char_length(repo_url) <= 300),
  role text not null default 'benchmark 或挑战赛',
  task text not null default '' check (char_length(task) <= 1000),
  citations int not null default 0 check (citations >= 0),
  modalities jsonb not null default '["text"]'::jsonb,
  llm_evaluated boolean not null default true,    -- no longer asked or filled in (since 2026-12-23)
  items_released boolean not null default true,   -- same
  data_access text not null default 'public',
  submitted_by text not null default '',
  self_audit_dimensions jsonb not null default '{}'::jsonb,   -- same; submitters now score in ratings.sql
  llm_score numeric(4,1),
  domain_scores jsonb,
  n_scored_dims int not null default 0,
  highlights jsonb not null default '[]'::jsonb,
  doi_verified boolean not null default false,
  doi_meta jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text not null default '' check (char_length(review_note) <= 500),
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_submissions_status on public.submissions (status, created_at desc);

create or replace function public.guard_submission_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gh text;
  v_verified boolean;
  v_pending_cnt int;
  v_daily_cnt int;
  -- Per user, admins are not limited. Raised from 5 to 200 on 2026-12-22 for the annotation stage;
  -- to lower it, change this number and run this file again.
  c_limit constant int := 200;
begin
  select github_username, is_github_verified into v_gh, v_verified from public.profiles where id = auth.uid();
  if v_verified is not true then
    raise exception 'A verified GitHub account is required';
  end if;
  -- The prefix keeps submissions apart from the screened list, whose keys never start with it.
  if not starts_with(new.bibkey, 'community_') then
    raise exception 'The key of a submitted paper must start with community_';
  end if;

  -- Anti-spam rate limit: pending items, and submissions per 24 hours
  if not public.is_admin() then
    select count(*) into v_pending_cnt
    from public.submissions
    where user_id = auth.uid() and status = 'pending';
    if v_pending_cnt >= c_limit then
      raise exception 'Rate limit: maximum % pending submissions allowed per user', c_limit;
    end if;

    select count(*) into v_daily_cnt
    from public.submissions
    where user_id = auth.uid() and created_at > now() - interval '24 hours';
    if v_daily_cnt >= c_limit then
      raise exception 'Rate limit: maximum % submissions per 24 hours', c_limit;
    end if;
  end if;

  new.user_id := auth.uid();
  new.submitter_github := coalesce(v_gh, '');
  new.created_at := now();
  new.status := case when (select review_required from public.site_settings) then 'pending' else 'approved' end;
  -- Audit scores come only from the project's own LLM audit, never from a client.
  new.llm_score := null;
  new.domain_scores := null;
  new.n_scored_dims := 0;
  new.highlights := '[]'::jsonb;
  -- A client-side DOI lookup is a hint for the admin, not a verification.
  new.doi_verified := false;
  new.reviewed_by := null;
  new.reviewed_at := null;
  new.review_note := '';
  return new;
end;
$$;

drop trigger if exists trg_guard_submission_insert on public.submissions;
create trigger trg_guard_submission_insert
  before insert on public.submissions
  for each row execute function public.guard_submission_insert();

create or replace function public.guard_submission_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_gh text;
begin
  if new.status is distinct from old.status and new.status = 'pending' then
    new.reviewed_by := null;   -- sent back to the queue: not reviewed any more
    new.reviewed_at := null;
  elsif new.status is distinct from old.status then
    select github_username into v_admin_gh from public.profiles where id = auth.uid();
    new.reviewed_by := coalesce(nullif(v_admin_gh, ''), 'admin');
    new.reviewed_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_submission_update on public.submissions;
create trigger trg_guard_submission_update
  before update on public.submissions
  for each row execute function public.guard_submission_update();

alter table public.submissions enable row level security;

drop policy if exists "Public sees approved; user sees own; admin sees all" on public.submissions;
create policy "Public sees approved; user sees own; admin sees all"
  on public.submissions for select
  using (status = 'approved' or auth.uid() = user_id or public.is_admin());

-- The status is set by the insert trigger, which runs before this check; the client's value is ignored.
drop policy if exists "Authenticated users can submit pending benchmark" on public.submissions;
drop policy if exists "Authenticated users can submit a benchmark" on public.submissions;
create policy "Authenticated users can submit a benchmark"
  on public.submissions for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and status in ('pending', 'approved')
    and reviewed_by is null
    and reviewed_at is null
  );

drop policy if exists "Only verified GitHub admin can approve or reject" on public.submissions;
create policy "Only verified GitHub admin can approve or reject"
  on public.submissions for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Deleting, and editing by the submitter, go through delete_submission() and update_submission() below.
drop policy if exists "Admin or submitter of pending item can delete" on public.submissions;

-- Only http(s) repository links; also clears values written by older versions.
update public.submissions
   set repo_url = ''
 where repo_url <> '' and repo_url !~* '^https?://';
alter table public.submissions drop constraint if exists submissions_repo_url_http;
alter table public.submissions add constraint submissions_repo_url_http
  check (repo_url = '' or repo_url ~* '^https?://');

-- Remove self-reported scores stored by older versions
-- (self_audit_dimensions keeps the submitter's answers).
update public.submissions
   set llm_score = null, domain_scores = null, n_scored_dims = 0,
       highlights = '[]'::jsonb, doi_verified = false
 where llm_score is not null or domain_scores is not null
    or n_scored_dims <> 0 or highlights <> '[]'::jsonb or doi_verified;

-- ----------------------------------------------------------------------------
-- 5b. Table privileges. RLS filters rows, but a role also needs a GRANT before
--     it can touch the table at all; without these every request returns 401/403.
--     profiles and admin_allowlist get no grants on purpose: the site reads the
--     signed-in profile only through get_my_profile().
-- ----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
-- Everyone may read these columns only. user_id, submitter_github, reviewed_by and review_note
-- are left out: RLS cannot hide columns, so they are read through submission_private() below.
revoke all on public.submissions from anon, authenticated;
grant select (id, bibkey, name, title, category, venue, year, doi, repo_url, role, task, citations,
  modalities, data_access, submitted_by, doi_verified, doi_meta, status, reviewed_at, created_at)
  on public.submissions to anon, authenticated;
grant insert, update on public.submissions to authenticated;

-- The hidden columns: an admin gets them for every row, a submitter only for their own rows and
-- without the reviewer's name. One JSON value, so the API's 1,000-row limit does not cut it short.
-- n_ratings and others_rated count hidden ratings too: the site needs them to offer Edit and Delete.
create or replace function public.submission_private()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_admin boolean := public.is_admin();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'is_mine', s.user_id = auth.uid(), 'submitter_github', s.submitter_github,
      'reviewed_by', case when v_admin then s.reviewed_by end, 'review_note', s.review_note,
      'n_ratings', coalesce(n.total, 0), 'others_rated', coalesce(n.others, 0) > 0
    )), '[]'::jsonb)
    from public.submissions s
    left join lateral (
      select count(*) as total, count(*) filter (where r.user_id <> s.user_id) as others
      from public.ratings r where r.bibkey = s.bibkey
    ) n on true
    where v_admin or s.user_id = auth.uid()
  );
end;
$$;

-- The row, locked for the change, if the caller may change it. A submitter may change their own paper
-- until somebody else has rated it, so nobody's rating ends up on a different paper or disappears.
-- Exception: a rejected paper can always be edited, because an admin sees it again before it is public.
create or replace function public.own_submission(p_id uuid, p_edit boolean)
returns public.submissions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.submissions;
begin
  select * into v from public.submissions where id = p_id for update;
  if not found or auth.uid() is null or not (v.user_id = auth.uid() or public.is_admin()) then
    raise exception 'Paper not found, or not yours to change';
  end if;
  if not public.is_admin() and not (p_edit and v.status = 'rejected') and exists (
    select 1 from public.ratings r where r.bibkey = v.bibkey and r.user_id <> auth.uid()) then
    raise exception 'Someone else has rated this paper, so only an admin can change or delete it';
  end if;
  return v;
end;
$$;

-- Edit the details of a paper. The key stays the same, so its ratings stay with it.
-- A rejected paper goes back to the queue, whether review is on or off.
create or replace function public.update_submission(p_id uuid, p jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.submissions := public.own_submission(p_id, true);
begin
  if not public.is_admin() and v.status = 'approved'
     and (select review_required from public.site_settings) then
    raise exception 'This paper is already public; while review is on, only an admin can edit it';
  end if;
  update public.submissions set
    name = trim(p ->> 'name'), title = trim(p ->> 'title'), category = p ->> 'category',
    venue = trim(p ->> 'venue'), year = (p ->> 'year')::int, doi = coalesce(p ->> 'doi', ''),
    repo_url = coalesce(p ->> 'repo_url', ''), role = coalesce(p ->> 'role', role),
    task = coalesce(p ->> 'task', ''), citations = coalesce((p ->> 'citations')::int, 0),
    modalities = coalesce(p -> 'modalities', '[]'::jsonb), doi_meta = coalesce(p -> 'doi_meta', '{}'::jsonb),
    submitted_by = left(coalesce(p ->> 'submitted_by', ''), 80),
    status = case when v.status = 'rejected' and v.user_id = auth.uid() then 'pending' else v.status end
   where id = p_id;
end;
$$;

-- Deletes the paper together with its ratings.
create or replace function public.delete_submission(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.submissions := public.own_submission(p_id, false);
begin
  delete from public.ratings where bibkey = v.bibkey;
  delete from public.submissions where id = p_id;
end;
$$;

revoke all on function public.submission_private(), public.own_submission(uuid, boolean),
  public.update_submission(uuid, jsonb), public.delete_submission(uuid) from public, anon, authenticated;
grant execute on function public.submission_private(), public.update_submission(uuid, jsonb),
  public.delete_submission(uuid) to authenticated;

-- The submissions SELECT policy calls is_admin(), so anon must be able to run it
-- (it returns false for anyone who is not signed in as an admin).
grant execute on function public.is_admin() to anon, authenticated;

-- ============================================================================
-- 6. BACKFILL EXISTING GITHUB USERS & SET ADMIN GITHUB USERNAME
--    Backfills public.profiles in case you logged in BEFORE running this SQL.
-- ============================================================================
insert into public.profiles (id, github_username, full_name, avatar_url, is_github_verified)
select
  u.id,
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'user_name'), ''),
    nullif(trim(u.raw_user_meta_data ->> 'preferred_username'), ''),
    'github_' || left(u.id::text, 8)
  ),
  coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', ''),
  coalesce(u.raw_user_meta_data ->> 'avatar_url', ''),
  true
from auth.users u
where (u.raw_app_meta_data ->> 'provider' = 'github')
   or (coalesce(u.raw_app_meta_data -> 'providers', '[]'::jsonb) ? 'github')
on conflict (id) do update set
  github_username = excluded.github_username,
  avatar_url = excluded.avatar_url,
  is_github_verified = true;

insert into public.admin_allowlist (github_username, note)
values ('maokangsun', 'Primary GitHub Admin')
on conflict (github_username) do nothing;

notify pgrst, 'reload schema';
