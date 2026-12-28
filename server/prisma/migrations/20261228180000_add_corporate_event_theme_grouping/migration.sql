-- Group related corporate-event filings for the same ticker and theme into a single event
-- while tracking absorbed fingerprints and incremental updates.
ALTER TABLE "corporate_events"
  ADD COLUMN "themeKey" VARCHAR(120),
  ADD COLUMN "sourceFingerprints" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "updates" JSONB;

-- Backfill sourceFingerprints for existing rows so every existing event owns its primary fingerprint.
UPDATE "corporate_events"
SET "sourceFingerprints" = ARRAY["fingerprint"]
WHERE cardinality("sourceFingerprints") = 0;

CREATE INDEX IF NOT EXISTS "corporate_events_investmentId_status_themeKey_idx"
  ON "corporate_events"("investmentId", "status", "themeKey");
