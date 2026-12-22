-- Boxes: a member's physical longboxes, mirrored in their library.
-- Each box has a per-member number (Box 1, Box 2...) and a short code that
-- its printed label's QR points at (/b/<code>). A copy sits in at most one
-- box, like the real thing. All box reads and writes go through
-- service-role routes (src/app/api/boxes); the library reads box_id on its
-- own copies under the existing user_collections policies.

begin;

create table if not exists public.collection_boxes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  number integer not null check (number between 1 and 9999),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  range_note text check (range_note is null or char_length(range_note) <= 120),
  place text check (place is null or char_length(place) <= 80),
  code text not null unique check (code ~ '^[2-9A-HJKMNP-Z]{6}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, number),
  unique (id, user_id)
);
create index if not exists collection_boxes_user_idx on public.collection_boxes (user_id, number);

alter table public.collection_boxes enable row level security;
revoke all on public.collection_boxes from anon, authenticated;

alter table public.user_collections add column if not exists box_id uuid;

-- The box must belong to the copy's owner. Deleting a box empties it: only
-- box_id is cleared, the copy keeps its user_id.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'user_collections_box_owner_fk') then
    alter table public.user_collections
      add constraint user_collections_box_owner_fk
      foreign key (box_id, user_id) references public.collection_boxes (id, user_id)
      on delete set null (box_id);
  end if;
end $$;

commit;

-- Outside the transaction: CONCURRENTLY can't run inside one, and it keeps
-- the collection table writable while the index builds. Every box_id is
-- null when this runs, so the partial index starts empty.
create index concurrently if not exists user_collections_box_idx
  on public.user_collections (box_id) where box_id is not null;

-- Rollback:
-- drop index concurrently if exists public.user_collections_box_idx;
-- begin;
-- alter table public.user_collections drop constraint if exists user_collections_box_owner_fk;
-- alter table public.user_collections drop column if exists box_id;
-- drop table if exists public.collection_boxes;
-- commit;
