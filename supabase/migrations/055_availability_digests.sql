-- ============================================================
-- Migration 055: marketing availability digest (Telegram)
--
-- /api/cron/availability-digest posts the open-dates calendar to the
-- Telegram group (Monday) and a weekend check (Thursday, only when the
-- coming Saturday is still open).
--
-- availability_digests — one row per (message kind, date it is about,
-- chat). The job INSERTs the row before posting and the unique
-- constraint turns a retried or overlapping run into a no-op instead of a
-- double post. A failed send deletes its row so the next run tries again.
--
-- Safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS availability_digests (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind      TEXT NOT NULL,          -- 'plan' | 'weekend'
  for_date  DATE NOT NULL,          -- plan: the Monday it was sent; weekend: the Saturday it is about
  chat_id   TEXT NOT NULL,
  sent_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, for_date, chat_id)
);

-- Written and read only by the server job (service role bypasses RLS).
-- With RLS on and no policy, the browser keys cannot see or change it.
ALTER TABLE availability_digests ENABLE ROW LEVEL SECURITY;

-- ─── Verification ─────────────────────────────────────────────────────────
--   SELECT to_regclass('public.availability_digests');   -- expect availability_digests
