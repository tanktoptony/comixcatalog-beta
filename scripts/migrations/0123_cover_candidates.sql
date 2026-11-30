-- 0123_cover_candidates.sql
--
-- Members pick the cover for their own books that have none on the site.
-- cover_candidates holds covers found outside the normal ComicVine match
-- (other ComicVine volumes, comic shop product images), one row per image
-- per catalog issue. cover_picks holds each member's answer for an issue:
-- a candidate, or "none of these" (candidate_id null). A pick of a
-- candidate copies the image into canonical-covers and adds a
-- canonical_covers row (match_confidence 'member_pick').
--
-- Both tables are read and written only by the service role through
-- /api/covers/pick, which checks that the member owns the issue.
--
-- Applied in production 2026-11-30.
--
-- Rollback:
--   drop table if exists public.cover_picks;
--   drop table if exists public.cover_candidates;
--   (member-picked covers: delete from canonical_covers where match_confidence = 'member_pick')

begin;

create table if not exists public.cover_candidates (
  id bigserial primary key,
  gcd_issue_id integer not null references public.gcd_issues(gcd_id) on delete cascade,
  source text not null check (source in ('comicvine', 'retailer')),
  label text not null,
  image_url text not null,
  thumb_url text,
  page_url text,
  is_variant boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (gcd_issue_id, image_url)
);

create index if not exists cover_candidates_issue_idx on public.cover_candidates (gcd_issue_id, sort_order);

create table if not exists public.cover_picks (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  gcd_issue_id integer not null references public.gcd_issues(gcd_id) on delete cascade,
  candidate_id bigint references public.cover_candidates(id) on delete set null,
  canonical_cover_id bigint references public.canonical_covers(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, gcd_issue_id)
);

alter table public.cover_candidates enable row level security;
alter table public.cover_picks enable row level security;
revoke all on public.cover_candidates from anon, authenticated;
revoke all on public.cover_picks from anon, authenticated;
grant select, insert, update, delete on public.cover_candidates to service_role;
grant select, insert, update, delete on public.cover_picks to service_role;
grant usage, select on sequence public.cover_candidates_id_seq to service_role;
grant usage, select on sequence public.cover_picks_id_seq to service_role;

commit;
