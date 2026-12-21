-- Catalogue after the studio's Planity page (owner, 2026-12-21):
-- - « Massage premium pour femmes » is no longer offered: archived, so it
--   cannot be booked any more; existing bookings stay valid (snapshot);
-- - the 85-minute « Massage myofascial » and « Massage des tissus
--   profonds » cost 125 € (were 135 €), as on Planity.
-- Every other service already has its Planity price. Only these ids are
-- written; no booking is touched. Re-running changes nothing more.
BEGIN;

-- The calendar lock of all booking writes
-- (src/modules/schedule/calendar-transaction.ts, CALENDAR_LOCK_KEY).
SELECT pg_advisory_xact_lock(7316442001);

UPDATE "Service" SET "archivedAt" = COALESCE("archivedAt", now()), "updatedAt" = now()
  WHERE "id" = '0a879540-15e2-4e5a-8b8a-ab3ce30cc25e';

UPDATE "Service" SET "priceCents" = 12500, "updatedAt" = now()
  WHERE "id" IN ('f85a106b-7f20-4ef1-88f7-670cacee7747', '018a645a-7ff7-48fd-a730-894ef3b62aa5');

COMMIT;
