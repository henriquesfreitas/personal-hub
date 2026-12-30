-- Track when an active concurso triggers an in-app notification and when it is seen.
ALTER TABLE "concursos"
  ADD COLUMN "notificationAt" TIMESTAMP(3),
  ADD COLUMN "notificationSeenAt" TIMESTAMP(3);

-- Backfill existing active non-dismissed concursos so previously Telegram-notified
-- items do not flood the nav badge/banner on first deploy, while unnotified items stay unread.
UPDATE "concursos"
SET
  "notificationAt" = COALESCE("notifiedOpenAt", "notifiedUpcomingAt", "firstSeenAt", "createdAt"),
  "notificationSeenAt" = COALESCE("notifiedOpenAt", "notifiedUpcomingAt")
WHERE "status" IN ('OPEN', 'UPCOMING')
  AND "isDismissed" = false;

CREATE INDEX IF NOT EXISTS "concursos_status_isDismissed_notificationSeenAt_idx"
  ON "concursos"("status", "isDismissed", "notificationSeenAt");
