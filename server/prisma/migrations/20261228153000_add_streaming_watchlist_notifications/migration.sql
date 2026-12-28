-- Track when a watchlist title becomes available on HBO Max / Globoplay and when the in-app notification is seen.
ALTER TABLE "streaming_titles"
  ADD COLUMN "watchlistAvailableAt" TIMESTAMP(3),
  ADD COLUMN "watchlistAvailableSeenAt" TIMESTAMP(3);

-- Backfill existing available watchlist titles so previously Telegram-notified items
-- do not flood the module notification banner on first deploy, while unnotified items stay unread.
UPDATE "streaming_titles"
SET
  "watchlistAvailableAt" = COALESCE("watchlistAvailableNotifiedAt", "catalogFirstSeenAt", "updatedAt"),
  "watchlistAvailableSeenAt" = "watchlistAvailableNotifiedAt"
WHERE "inWatchlist" = true
  AND cardinality("platforms") > 0;

CREATE INDEX IF NOT EXISTS "streaming_titles_inWatchlist_isViewed_watchlistAvailableSeenAt_idx"
  ON "streaming_titles"("inWatchlist", "isViewed", "watchlistAvailableSeenAt");
