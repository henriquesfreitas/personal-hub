-- CreateEnum
CREATE TYPE "CorporateEventType" AS ENUM ('SPLIT', 'REVERSE_SPLIT', 'BONUS', 'INCORPORATION', 'TICKER_CHANGE', 'VOTING', 'MATERIAL_FACT', 'SUBSCRIPTION', 'SPIN_OFF', 'OPA_DELISTING', 'AMORTIZATION', 'OTHER');

-- CreateEnum
CREATE TYPE "CorporateEventStatus" AS ENUM ('PENDING', 'APPROVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "CorporateEventRunTrigger" AS ENUM ('SCHEDULED', 'MANUAL_UI', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "CorporateEventRunStatus" AS ENUM ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "CorporateEventAiStatus" AS ENUM ('OK', 'PARTIAL', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CorporateEventSourceStatus" AS ENUM ('OK', 'WARNING', 'ERROR');

-- AlterTable
ALTER TABLE "investments" ADD COLUMN     "cnpj" VARCHAR(20),
ADD COLUMN     "cvmCode" VARCHAR(20),
ADD COLUMN     "monitorCorporateEvents" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "corporate_events" (
    "id" TEXT NOT NULL,
    "investmentId" TEXT NOT NULL,
    "fingerprint" VARCHAR(255) NOT NULL,
    "type" "CorporateEventType" NOT NULL,
    "status" "CorporateEventStatus" NOT NULL DEFAULT 'PENDING',
    "title" VARCHAR(300) NOT NULL,
    "summary" VARCHAR(2000) NOT NULL,
    "eventDate" DATE,
    "announcedAt" TIMESTAMP(3),
    "sourceName" VARCHAR(100) NOT NULL,
    "sourceUrl" VARCHAR(1000),
    "aiConfidence" VARCHAR(20),
    "suggestedAction" JSONB,
    "appliedAction" JSONB,
    "appliedOrderId" TEXT,
    "appliedCommentId" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "corporate_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corporate_event_check_runs" (
    "id" TEXT NOT NULL,
    "trigger" "CorporateEventRunTrigger" NOT NULL,
    "status" "CorporateEventRunStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "tickersCheckedCount" INTEGER NOT NULL DEFAULT 0,
    "sourcesCheckedCount" INTEGER NOT NULL DEFAULT 0,
    "sourcesSucceededCount" INTEGER NOT NULL DEFAULT 0,
    "rawEventsFetchedCount" INTEGER NOT NULL DEFAULT 0,
    "newAlertsCount" INTEGER NOT NULL DEFAULT 0,
    "aiProvider" VARCHAR(50),
    "aiModel" VARCHAR(150),
    "aiStatus" "CorporateEventAiStatus" NOT NULL DEFAULT 'SKIPPED',
    "aiErrorMessage" VARCHAR(1000),
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "errorMessage" VARCHAR(1000),
    "telegramNotified" BOOLEAN NOT NULL DEFAULT false,
    "telegramError" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "corporate_event_check_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corporate_event_check_source_logs" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sourceKey" VARCHAR(80) NOT NULL,
    "sourceName" VARCHAR(150) NOT NULL,
    "status" "CorporateEventSourceStatus" NOT NULL,
    "httpStatus" INTEGER,
    "itemsFetched" INTEGER NOT NULL DEFAULT 0,
    "eventsMatched" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "warningMessage" VARCHAR(500),
    "errorMessage" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corporate_event_check_source_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "corporate_events_fingerprint_key" ON "corporate_events"("fingerprint");

-- CreateIndex
CREATE INDEX "corporate_events_status_createdAt_idx" ON "corporate_events"("status", "createdAt");

-- CreateIndex
CREATE INDEX "corporate_events_investmentId_status_idx" ON "corporate_events"("investmentId", "status");

-- CreateIndex
CREATE INDEX "corporate_event_check_runs_startedAt_idx" ON "corporate_event_check_runs"("startedAt");

-- CreateIndex
CREATE INDEX "corporate_event_check_source_logs_runId_sourceKey_idx" ON "corporate_event_check_source_logs"("runId", "sourceKey");

-- AddForeignKey
ALTER TABLE "corporate_events" ADD CONSTRAINT "corporate_events_investmentId_fkey" FOREIGN KEY ("investmentId") REFERENCES "investments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corporate_event_check_source_logs" ADD CONSTRAINT "corporate_event_check_source_logs_runId_fkey" FOREIGN KEY ("runId") REFERENCES "corporate_event_check_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
