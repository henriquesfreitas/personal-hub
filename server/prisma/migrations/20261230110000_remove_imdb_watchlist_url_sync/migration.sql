-- Remove automated IMDb Public Watchlist URL sync config columns (watchlist now relies on CSV export import only).
ALTER TABLE "streaming_config"
  DROP COLUMN IF EXISTS "imdbWatchlistUrl",
  DROP COLUMN IF EXISTS "watchlistAutoSyncEnabled";

-- Clear legacy URL-fetch sync status/error so existing databases do not retain stale BLOCKED banners.
UPDATE "streaming_config"
SET
  "lastWatchlistSyncAt" = NULL,
  "lastWatchlistSyncSource" = NULL,
  "lastWatchlistSyncStatus" = NULL,
  "lastWatchlistSyncError" = NULL
WHERE "lastWatchlistSyncSource" IN ('URL', 'URL_AUTO');
