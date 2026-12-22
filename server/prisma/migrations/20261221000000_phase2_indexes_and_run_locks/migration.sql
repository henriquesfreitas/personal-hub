-- Drop redundant non-unique index on admin_sessions.token (already UNIQUE)
DROP INDEX IF EXISTS "admin_sessions_token_idx";

-- Add missing FK and hot query indexes
CREATE INDEX IF NOT EXISTS "admin_sessions_adminId_idx" ON "admin_sessions"("adminId");
CREATE INDEX IF NOT EXISTS "investments_archivedAt_type_idx" ON "investments"("archivedAt", "type");
CREATE INDEX IF NOT EXISTS "orders_investmentId_orderDate_createdAt_idx" ON "orders"("investmentId", "orderDate", "createdAt");
CREATE INDEX IF NOT EXISTS "comments_investmentId_createdAt_idx" ON "comments"("investmentId", "createdAt");
CREATE INDEX IF NOT EXISTS "concurso_search_runs_status_idx" ON "concurso_search_runs"("status");
CREATE INDEX IF NOT EXISTS "corporate_event_check_runs_status_idx" ON "corporate_event_check_runs"("status");
CREATE INDEX IF NOT EXISTS "streaming_sync_runs_status_idx" ON "streaming_sync_runs"("status");

-- Enforce single-active-run locking in PostgreSQL via partial unique indexes
CREATE UNIQUE INDEX IF NOT EXISTS "concurso_search_runs_single_running_idx"
  ON "concurso_search_runs"("status")
  WHERE "status" = 'RUNNING';

CREATE UNIQUE INDEX IF NOT EXISTS "corporate_event_check_runs_single_running_idx"
  ON "corporate_event_check_runs"("status")
  WHERE "status" = 'RUNNING';

CREATE UNIQUE INDEX IF NOT EXISTS "streaming_sync_runs_single_running_idx"
  ON "streaming_sync_runs"("status")
  WHERE "status" = 'RUNNING';
