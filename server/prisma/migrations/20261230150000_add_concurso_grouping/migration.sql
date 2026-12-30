-- Group repeated public exam listings across portals/pages into a single Concurso record
-- while retaining absorbed fingerprints and all discovered source listings.
ALTER TABLE "concursos"
  ADD COLUMN "canonicalKey" VARCHAR(160),
  ADD COLUMN "sourceFingerprints" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "sources" JSONB;

-- Backfill sourceFingerprints for existing rows so every existing exam owns its primary fingerprint.
UPDATE "concursos"
SET "sourceFingerprints" = ARRAY["fingerprint"]
WHERE cardinality("sourceFingerprints") = 0;

-- Backfill sources array for existing rows so multi-source display works uniformly.
-- firstSeenAt is TIMESTAMP(3) without time zone (stored in UTC), so format directly without session TZ shift.
UPDATE "concursos"
SET "sources" = jsonb_build_array(
  jsonb_build_object(
    'sourceName', "sourceName",
    'sourceUrl', "sourceUrl",
    'firstSeenAt', to_char("firstSeenAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )
)
WHERE "sources" IS NULL;

CREATE INDEX IF NOT EXISTS "concursos_canonicalKey_idx"
  ON "concursos"("canonicalKey");
