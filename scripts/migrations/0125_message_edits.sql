-- 0125_message_edits.sql
-- A member can fix a message they sent for 15 minutes (src/lib/messageEdit.js,
-- Dec 17, 2026). Edits go through PATCH /api/messages/[id] with the service
-- role, which checks sender, window, blocks and order threads; browsers can
-- still only update read_at (0044). edited_at marks the message "edited" for
-- both people. Additive: existing rows keep edited_at null.

begin;

alter table public.messages add column if not exists edited_at timestamptz;

commit;

-- Check (expect one row, timestamp with time zone):
-- select column_name, data_type from information_schema.columns
--  where table_schema = 'public' and table_name = 'messages' and column_name = 'edited_at';

-- Rollback:
-- alter table public.messages drop column if exists edited_at;
