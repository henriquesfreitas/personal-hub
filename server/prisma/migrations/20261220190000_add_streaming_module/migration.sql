-- CreateEnum
CREATE TYPE "StreamingPlatform" AS ENUM ('HBO_MAX', 'GLOBOPLAY');

-- CreateEnum
CREATE TYPE "StreamingMediaType" AS ENUM ('MOVIE', 'SERIES');

-- CreateEnum
CREATE TYPE "StreamingSyncTrigger" AS ENUM ('SCHEDULED', 'MANUAL_UI', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "StreamingSyncStatus" AS ENUM ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "StreamingSourceStatus" AS ENUM ('OK', 'WARNING', 'BLOCKED', 'ERROR');

-- CreateTable
CREATE TABLE "streaming_titles" (
    "id" TEXT NOT NULL,
    "imdbId" VARCHAR(20),
    "justwatchId" VARCHAR(50),
    "title" VARCHAR(300) NOT NULL,
    "originalTitle" VARCHAR(300),
    "mediaType" "StreamingMediaType" NOT NULL,
    "releaseYear" INTEGER,
    "imdbRating" DECIMAL(3,1),
    "imdbVotes" INTEGER,
    "runtimeMinutes" INTEGER,
    "genres" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "synopsis" VARCHAR(2000),
    "posterUrl" VARCHAR(1000),
    "imdbUrl" VARCHAR(500),
    "justwatchUrl" VARCHAR(500),
    "platforms" "StreamingPlatform"[] DEFAULT ARRAY[]::"StreamingPlatform"[],
    "hboMaxUrl" VARCHAR(1000),
    "globoplayUrl" VARCHAR(1000),
    "inWatchlist" BOOLEAN NOT NULL DEFAULT false,
    "watchlistPosition" INTEGER,
    "watchlistAddedAt" TIMESTAMP(3),
    "watchlistAvailableNotifiedAt" TIMESTAMP(3),
    "isViewed" BOOLEAN NOT NULL DEFAULT false,
    "viewedAt" TIMESTAMP(3),
    "notes" VARCHAR(2000),
    "catalogFirstSeenAt" TIMESTAMP(3),
    "catalogLastSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "streaming_titles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "streaming_config" (
    "id" VARCHAR(40) NOT NULL DEFAULT 'default',
    "imdbWatchlistUrl" VARCHAR(500) NOT NULL DEFAULT 'https://www.imdb.com/pt/user/ur0000000/watchlist/',
    "watchlistAutoSyncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "minImdbRating" DECIMAL(3,1) NOT NULL DEFAULT 7.0,
    "lastWatchlistSyncAt" TIMESTAMP(3),
    "lastWatchlistSyncSource" VARCHAR(30),
    "lastWatchlistSyncStatus" "StreamingSourceStatus",
    "lastWatchlistSyncError" VARCHAR(500),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "streaming_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "streaming_sync_runs" (
    "id" TEXT NOT NULL,
    "trigger" "StreamingSyncTrigger" NOT NULL,
    "status" "StreamingSyncStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "sourcesCheckedCount" INTEGER NOT NULL DEFAULT 0,
    "sourcesSucceededCount" INTEGER NOT NULL DEFAULT 0,
    "catalogTitlesFetchedCount" INTEGER NOT NULL DEFAULT 0,
    "watchlistTitlesFetchedCount" INTEGER NOT NULL DEFAULT 0,
    "newCatalogTitlesCount" INTEGER NOT NULL DEFAULT 0,
    "newWatchlistMatchesCount" INTEGER NOT NULL DEFAULT 0,
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "errorMessage" VARCHAR(1000),
    "telegramNotified" BOOLEAN NOT NULL DEFAULT false,
    "telegramError" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "streaming_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "streaming_sync_source_logs" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sourceKey" VARCHAR(80) NOT NULL,
    "sourceName" VARCHAR(150) NOT NULL,
    "status" "StreamingSourceStatus" NOT NULL,
    "httpStatus" INTEGER,
    "itemsFetched" INTEGER NOT NULL DEFAULT 0,
    "itemsMatched" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "warningMessage" VARCHAR(500),
    "errorMessage" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "streaming_sync_source_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "streaming_titles_imdbId_key" ON "streaming_titles"("imdbId");

-- CreateIndex
CREATE UNIQUE INDEX "streaming_titles_justwatchId_key" ON "streaming_titles"("justwatchId");

-- CreateIndex
CREATE INDEX "streaming_titles_mediaType_isViewed_imdbRating_idx" ON "streaming_titles"("mediaType", "isViewed", "imdbRating");

-- CreateIndex
CREATE INDEX "streaming_titles_inWatchlist_isViewed_idx" ON "streaming_titles"("inWatchlist", "isViewed");

-- CreateIndex
CREATE INDEX "streaming_titles_imdbRating_idx" ON "streaming_titles"("imdbRating");

-- CreateIndex
CREATE INDEX "streaming_sync_runs_startedAt_idx" ON "streaming_sync_runs"("startedAt");

-- CreateIndex
CREATE INDEX "streaming_sync_source_logs_runId_sourceKey_idx" ON "streaming_sync_source_logs"("runId", "sourceKey");

-- AddForeignKey
ALTER TABLE "streaming_sync_source_logs" ADD CONSTRAINT "streaming_sync_source_logs_runId_fkey" FOREIGN KEY ("runId") REFERENCES "streaming_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed default singleton config
INSERT INTO "streaming_config" ("id", "imdbWatchlistUrl", "watchlistAutoSyncEnabled", "minImdbRating", "updatedAt")
VALUES ('default', 'https://www.imdb.com/pt/user/ur0000000/watchlist/', true, 7.0, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
