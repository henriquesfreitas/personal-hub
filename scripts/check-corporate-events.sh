#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${ENV_FILE:-.env}"

cd "$PROJECT_DIR"
echo "[corporate-events] Launcher started at $(date --iso-8601=seconds) on $(hostname)" >&2
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Environment file not found: $PROJECT_DIR/$ENV_FILE" >&2
  exit 1
fi

set -a
source "$ENV_FILE"
set +a

# Extra arguments are forwarded to the job. Use --stdout to print pending corporate
# events and the latest run status without running a scrape (used by Telegram /show events).
if docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml exec -T \
  -e DOMAIN \
  -e GEMINI_API_KEY \
  -e GEMINI_MODEL \
  -e GEMINI_FALLBACK_MODEL \
  -e BACKUP_NOTIFY_EMAIL \
  -e BACKUP_FROM_EMAIL \
  -e RESEND_API_KEY \
  -e TELEGRAM_BOT_TOKEN \
  -e TELEGRAM_CHAT_ID \
  server node dist/jobs/corporate-events-check.js "$@"; then
  echo "[corporate-events] Launcher finished successfully at $(date --iso-8601=seconds)" >&2
else
  status=$?
  echo "[corporate-events] Launcher failed with exit code $status at $(date --iso-8601=seconds)" >&2
  exit "$status"
fi
