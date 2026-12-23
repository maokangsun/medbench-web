-- ============================================================================
-- MedBench Atlas · Human ratings with the 16-criterion scoring form
--
-- HOW TO RUN (once, after schema.sql; safe to run again):
--   Supabase Dashboard -> project "medbench" -> SQL Editor -> New Query
--   -> paste this whole file -> Run. Then publish the new site files.
--
-- PRIVACY: nobody can read public.ratings directly, not even signed-in users.
--   list_ratings()        everyone       name and role as typed by the rater, scores
--   my_rating()           the rater      their own full form
--   admin_list_ratings()  admins only    the above plus the rater's GitHub username
-- ============================================================================

create table if not exists public.ratings (
  id uuid primary key default gen_random_uuid(),
  bibkey text not null check (char_length(bibkey) between 2 and 140),
  user_id uuid not null references auth.users(id) on delete cascade,
  reviewer text not null check (char_length(reviewer) between 1 and 80),
  role text not null check (char_length(role) between 1 and 50),
  form_version text not null check (char_length(form_version) between 1 and 40),
  track text not null default '' check (char_length(track) <= 200),
  recommend smallint not null check (recommend between 1 and 5),
  concern text not null default '' check (char_length(concern) <= 500),   -- optional
  note text not null default '' check (char_length(note) <= 2000),
  answers jsonb not null,               -- {"C1": {"score": 1, "status": "reported"}, ...}
  usable numeric(4,1) not null,
  trustworthy numeric(4,1) not null,
  interpretable numeric(4,1) not null,
  overall numeric(4,1) not null,
  hidden boolean not null default false, -- set by an admin; hidden ratings are not shown or counted
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ratings_one_per_user_per_bench unique (bibkey, user_id)
);

create index if not exists idx_ratings_user on public.ratings (user_id);

-- Tables created before 2026-12-22 required a main concern; it is optional now.
alter table public.ratings alter column concern set default '';
alter table public.ratings drop constraint if exists ratings_concern_check;
alter table public.ratings add constraint ratings_concern_check check (char_length(concern) <= 500);

alter table public.ratings enable row level security;
-- No policies and no grants on purpose: every read and write goes through the functions below.
revoke all on public.ratings from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Save (insert or update) the caller's rating. Scores are checked and the group
-- and total scores computed here, so a client cannot send its own totals.
-- ----------------------------------------------------------------------------
create or replace function public.save_rating(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_answers jsonb := p -> 'answers';
  v_score text;
  v_sum numeric[] := array[0, 0, 0];
  v_grp int;
  v_u numeric; v_t numeric; v_i numeric;
  v_new int;
  v_row public.ratings;
  c_limit constant int := 200;   -- new ratings per user per 24 hours, admins are not limited
begin
  if v_uid is null then
    raise exception 'Sign in with GitHub required';
  end if;
  if not exists (select 1 from public.profiles where id = v_uid and is_github_verified) then
    raise exception 'A verified GitHub account is required';
  end if;
  if v_answers is null or jsonb_typeof(v_answers) <> 'object' or length(v_answers::text) > 20000 then
    raise exception 'The form answers are missing or malformed';
  end if;
  -- A submitted paper must exist; before approval only its submitter and admins may rate it.
  if starts_with(trim(p ->> 'bibkey'), 'community_') and not exists (
    select 1 from public.submissions s where s.bibkey = trim(p ->> 'bibkey')
       and (s.status = 'approved' or (s.status = 'pending' and (s.user_id = v_uid or public.is_admin())))) then
    raise exception 'This paper is not on the site, so it cannot be rated';
  end if;

  for k in 1..16 loop
    v_score := v_answers -> ('C' || k) ->> 'score';
    if v_score is null or v_score not in ('0', '1', '2') then
      raise exception 'C% needs a score of 0, 1 or 2', k;
    end if;
    v_grp := case when k <= 5 then 1 when k <= 11 then 2 else 3 end;
    v_sum[v_grp] := v_sum[v_grp] + v_score::int;
  end loop;
  -- Same formula as the LLM audit: sum / (2 x number of criteria), then the mean of the three groups
  v_u := 100 * v_sum[1] / 10;
  v_t := 100 * v_sum[2] / 12;
  v_i := 100 * v_sum[3] / 10;

  if not exists (select 1 from public.ratings where user_id = v_uid and bibkey = p ->> 'bibkey')
     and not public.is_admin() then
    select count(*) into v_new from public.ratings
     where user_id = v_uid and created_at > now() - interval '24 hours';
    if v_new >= c_limit then
      raise exception 'Rate limit: at most % new ratings per 24 hours', c_limit;
    end if;
  end if;

  insert into public.ratings as r (
    bibkey, user_id, reviewer, role, form_version, track, recommend, concern, note,
    answers, usable, trustworthy, interpretable, overall)
  values (
    trim(p ->> 'bibkey'), v_uid, trim(p ->> 'reviewer'), trim(p ->> 'role'), trim(p ->> 'form_version'),
    trim(coalesce(p ->> 'track', '')), (p ->> 'recommend')::smallint, trim(coalesce(p ->> 'concern', '')),
    trim(coalesce(p ->> 'note', '')), v_answers,
    round(v_u, 1), round(v_t, 1), round(v_i, 1), round((v_u + v_t + v_i) / 3, 1))
  on conflict (bibkey, user_id) do update set
    reviewer = excluded.reviewer, role = excluded.role, form_version = excluded.form_version,
    track = excluded.track, recommend = excluded.recommend, concern = excluded.concern,
    note = excluded.note, answers = excluded.answers, usable = excluded.usable,
    trustworthy = excluded.trustworthy, interpretable = excluded.interpretable,
    overall = excluded.overall, updated_at = now()   -- "hidden" is kept as the admin left it
  returning * into v_row;

  return jsonb_build_object('id', v_row.id, 'overall', v_row.overall, 'usable', v_row.usable,
    'trustworthy', v_row.trustworthy, 'interpretable', v_row.interpretable);
end;
$$;

-- ----------------------------------------------------------------------------
-- Public list: no GitHub username and no user id. One JSON value, so the API's
-- 1,000-row limit does not cut it short. A hidden rating is returned only to its author,
-- and so is a rating of a submitted paper that is not public (pending, rejected or deleted).
-- ----------------------------------------------------------------------------
create or replace function public.list_ratings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'bibkey', r.bibkey, 'reviewer', r.reviewer, 'role', r.role,
    'scores', (select jsonb_object_agg(e.key, e.value -> 'score') from jsonb_each(r.answers) e
                where e.key ~ '^C([1-9]|1[0-6])$'),
    'usable', r.usable, 'trustworthy', r.trustworthy, 'interpretable', r.interpretable,
    'overall', r.overall, 'recommend', r.recommend, 'concern', r.concern, 'track', r.track,
    'hidden', r.hidden, 'is_mine', coalesce(r.user_id = auth.uid(), false),
    'created_at', r.created_at, 'updated_at', r.updated_at
  ) order by r.updated_at desc), '[]'::jsonb)
  from public.ratings r
  where r.user_id = auth.uid()
     or (not r.hidden and (not starts_with(r.bibkey, 'community_') or exists (
           select 1 from public.submissions s where s.bibkey = r.bibkey and s.status = 'approved')));
$$;

-- The caller's own full form for one benchmark, or null.
create or replace function public.my_rating(p_bibkey text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select to_jsonb(r) - 'user_id' from public.ratings r
  where r.bibkey = p_bibkey and r.user_id = auth.uid();
$$;

-- The author or an admin can delete a rating.
create or replace function public.delete_rating(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.ratings
   where id = p_id and (user_id = auth.uid() or public.is_admin());
  if not found then
    raise exception 'Rating not found, or not yours to delete';
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Admin console
-- ----------------------------------------------------------------------------
create or replace function public.admin_list_ratings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Admin only';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(r) || jsonb_build_object('github_username', coalesce(p.github_username, ''))
                              order by r.updated_at desc), '[]'::jsonb)
    from public.ratings r left join public.profiles p on p.id = r.user_id
  );
end;
$$;

create or replace function public.admin_set_rating_hidden(p_id uuid, p_hidden boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Admin only';
  end if;
  update public.ratings set hidden = p_hidden where id = p_id;
  if not found then
    raise exception 'Rating not found';
  end if;
end;
$$;

revoke all on function public.save_rating(jsonb), public.list_ratings(), public.my_rating(text),
  public.delete_rating(uuid), public.admin_list_ratings(), public.admin_set_rating_hidden(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.list_ratings() to anon, authenticated;
grant execute on function public.save_rating(jsonb), public.my_rating(text), public.delete_rating(uuid),
  public.admin_list_ratings(), public.admin_set_rating_hidden(uuid, boolean) to authenticated;

-- ----------------------------------------------------------------------------
-- Retire the old four-slider table. Its rows also exposed GitHub usernames, so
-- nobody can read it through the site any more. The rows themselves are kept;
-- to remove them for good, run:  drop table public.reviews;
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.reviews') is not null then
    revoke all on public.reviews from public, anon, authenticated;
  end if;
end;
$$;

-- profiles holds GitHub usernames: the site reads it only through functions.
drop policy if exists "Public can read basic profiles" on public.profiles;
revoke all on public.profiles from public, anon, authenticated;

notify pgrst, 'reload schema';
