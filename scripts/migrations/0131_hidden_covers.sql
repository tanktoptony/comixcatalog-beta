-- 0131: hidden covers (Dec 30, 2026, Tony: "no nudity, keep it all ages").
-- A cover with nudity comes off the site by moving its row out of
-- canonical_covers (or cover_variants) into hidden_covers, which keeps the whole
-- row so it can be put back. Every page reads covers from those two tables, so a
-- moved row disappears everywhere at once (issue pages, grids, search cards,
-- shelves, the library, listings refresh, Instagram picks) with no reader
-- changes. scripts/hideCovers.js does the move and also takes the image files
-- out of the public buckets.
--
-- The triggers stop a hidden cover from coming back: ingest, member cover picks
-- and repair scripts all insert into these tables, and an insert that matches a
-- hidden cover is skipped (the trigger returns null, so an upsert writes nothing).
-- The ingester also skips hidden covers before downloading, so no file is
-- uploaded; the triggers are the backstop.
--
-- Service role only: RLS is on with no policies.
begin;

create table if not exists public.hidden_covers (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('cover', 'variant')),
  row_id uuid not null,
  gcd_issue_id int4,
  series_gcd_id int4,
  issue_number text,
  source text,
  external_issue_id text,
  source_image_id text,
  storage_path text,
  reason text not null default 'nudity',
  row_data jsonb not null,
  hidden_at timestamptz not null default now(),
  hidden_by text,
  unique (kind, row_id)
);

create index if not exists hidden_covers_gcd_issue_idx on public.hidden_covers (gcd_issue_id) where kind = 'cover';
create index if not exists hidden_covers_external_idx on public.hidden_covers (source, external_issue_id) where kind = 'cover';
create index if not exists hidden_covers_image_idx on public.hidden_covers (source, source_image_id) where kind = 'variant';

alter table public.hidden_covers enable row level security;
revoke all on public.hidden_covers from anon, authenticated;

create or replace function public.skip_hidden_canonical_cover()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if exists (
    select 1 from public.hidden_covers h
    where h.kind = 'cover'
      and (
        (new.external_issue_id is not null and h.source = new.source and h.external_issue_id = new.external_issue_id)
        or (new.gcd_issue_id is not null and h.gcd_issue_id = new.gcd_issue_id)
      )
  ) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists canonical_covers_skip_hidden on public.canonical_covers;
create trigger canonical_covers_skip_hidden
  before insert on public.canonical_covers
  for each row execute function public.skip_hidden_canonical_cover();

create or replace function public.skip_hidden_cover_variant()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.source_image_id is not null and exists (
    select 1 from public.hidden_covers h
    where h.kind = 'variant' and h.source = new.source and h.source_image_id = new.source_image_id
  ) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists cover_variants_skip_hidden on public.cover_variants;
create trigger cover_variants_skip_hidden
  before insert on public.cover_variants
  for each row execute function public.skip_hidden_cover_variant();

commit;

-- Rollback:
-- Put hidden covers back first if they should return (node scripts/hideCovers.js --unhide --all --apply),
-- otherwise their archived rows are lost with the table.
-- begin;
-- drop trigger if exists canonical_covers_skip_hidden on public.canonical_covers;
-- drop trigger if exists cover_variants_skip_hidden on public.cover_variants;
-- drop function if exists public.skip_hidden_canonical_cover();
-- drop function if exists public.skip_hidden_cover_variant();
-- drop table if exists public.hidden_covers;
-- commit;
