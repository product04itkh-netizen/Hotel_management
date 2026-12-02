-- ============================================================
-- Migration 054: Telegram check-in reminder (2 days before arrival)
--
-- A daily job (/api/cron/checkin-reminders, scheduled in vercel.json)
-- messages each branch's Telegram chat about guests arriving in two
-- days so the team can prepare.
--
-- 1. reservation_reminders — one row per (reservation, kind, check-in
--    date). The job INSERTs the row before sending, and the unique
--    constraint turns a retried or overlapping run into a no-op instead
--    of a double message. A booking moved to a new date gets a new row
--    and is reminded again for the new date.
-- 2. Switch the 'checkin_reminder' event on for branches that already
--    have Telegram enabled. It stays a normal Settings toggle: untick it
--    under Settings → Notifications to stop reminders for a branch.
--
-- Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS reservation_reminders (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  for_date       DATE NOT NULL,
  branch_id      UUID REFERENCES branches(id) ON DELETE SET NULL,
  sent_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (reservation_id, kind, for_date)
);
CREATE INDEX IF NOT EXISTS idx_reservation_reminders_branch ON reservation_reminders(branch_id, for_date);

-- Written and read only by the server job (service role bypasses RLS).
-- With RLS on and no policy, the browser keys cannot see or change it.
ALTER TABLE reservation_reminders ENABLE ROW LEVEL SECURITY;

UPDATE hotel_settings
   SET notification_events = array_append(COALESCE(notification_events, ARRAY[]::text[]), 'checkin_reminder')
 WHERE telegram_enabled = true
   AND NOT ('checkin_reminder' = ANY(COALESCE(notification_events, ARRAY[]::text[])));

-- ─── Verification ─────────────────────────────────────────────────────────
--   SELECT br.location, hs.telegram_enabled, 'checkin_reminder' = ANY(hs.notification_events) AS reminder_on
--     FROM hotel_settings hs JOIN branches br ON br.id = hs.branch_id;
--   -- expect reminder_on = true for every branch with telegram_enabled
--
--   SELECT to_regclass('public.reservation_reminders');   -- expect reservation_reminders
