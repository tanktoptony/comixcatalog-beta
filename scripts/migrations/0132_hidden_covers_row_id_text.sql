-- 0132: hidden_covers.row_id holds canonical_covers ids (bigint) and cover_variants ids (uuid).
-- 0131 typed it uuid, so hiding a cover failed with "invalid input syntax for type uuid".
-- Text holds both; the unique (kind, row_id) constraint is rebuilt with the column.

begin;
alter table public.hidden_covers alter column row_id type text using row_id::text;
commit;

-- Rollback:
-- (only while no cover rows are archived: bigint cover ids do not cast to uuid)
-- alter table public.hidden_covers alter column row_id type uuid using row_id::uuid;
