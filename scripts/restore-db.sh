#!/usr/bin/env bash
set -euo pipefail
umask 077

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — PostgreSQL Restore Script
# Restores a pg_dump .sql.gz (or .sql) backup from Cloudflare R2 or a local file
# into the production Docker PostgreSQL container.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

ACTION=""
TARGET_FILE=""
ASSUME_YES=0
SKIP_MIGRATE=0

usage() {
  cat <<'USAGE'
Usage:
  bash scripts/restore-db.sh --list
  bash scripts/restore-db.sh --latest [--yes] [--skip-migrate]
  bash scripts/restore-db.sh --file <local-path-or-r2-filename> [--yes] [--skip-migrate]

Options:
  --list          List available backups in R2 and ./backups, then exit.
  --latest        Download and restore the newest finance_*.sql.gz backup from R2.
  --file <path>   Restore from a local .sql/.sql.gz file, or an object filename in R2.
  --yes           Skip the interactive destructive-restore confirmation prompt.
  --skip-migrate  Skip running "npx prisma migrate deploy" after restoring.
  -h, --help      Show this help message.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --list)
      ACTION="list"
      shift
      ;;
    --latest)
      ACTION="latest"
      shift
      ;;
    --file)
      if (($# < 2)); then
        echo "ERROR: --file requires an argument." >&2
        exit 2
      fi
      ACTION="file"
      TARGET_FILE="$2"
      shift 2
      ;;
    --yes)
      ASSUME_YES=1
      shift
      ;;
    --skip-migrate)
      SKIP_MIGRATE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$ACTION" ]]; then
  usage >&2
  exit 2
fi

cd "$PROJECT_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found in $PROJECT_DIR." >&2
  exit 1
fi
chmod 600 .env

set -a
# shellcheck disable=SC1091
source .env
set +a

R2_REMOTE="${R2_REMOTE:-r2:general}"
COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)

list_r2_backups() {
  if ! command -v rclone >/dev/null 2>&1; then
    echo "ERROR: rclone is required to list or fetch backups from $R2_REMOTE." >&2
    exit 1
  fi
  rclone lsf --files-only "$R2_REMOTE" | grep -E '^finance_[0-9]{8}_[0-9]{6}\.sql\.gz(\.age)?$' | sort -r || true
}

if [[ "$ACTION" == "list" ]]; then
  echo "=== Remote backups in $R2_REMOTE (newest first) ==="
  remote_list="$(list_r2_backups)"
  if [[ -n "$remote_list" ]]; then
    printf '%s\n' "$remote_list" | head -n 20
  else
    echo "(none found)"
  fi

  echo ""
  echo "=== Local backups in $PROJECT_DIR/backups (newest first) ==="
  if [[ -d "$PROJECT_DIR/backups" ]]; then
    local_list="$(find "$PROJECT_DIR/backups" -maxdepth 1 -type f -name '*.sql*' -printf '%f\n' 2>/dev/null | sort -r || true)"
    if [[ -n "$local_list" ]]; then
      printf '%s\n' "$local_list" | head -n 20
    else
      echo "(none found)"
    fi
  else
    echo "(backups directory does not exist)"
  fi
  exit 0
fi

for var_name in POSTGRES_USER POSTGRES_DB; do
  if [[ -z "${!var_name:-}" ]]; then
    echo "ERROR: $var_name must be set in .env." >&2
    exit 1
  fi
done

TEMP_DIR=""
SERVER_WAS_RUNNING=0

cleanup() {
  local exit_code=$?
  if [[ -n "$TEMP_DIR" && -d "$TEMP_DIR" ]]; then
    rm -rf "$TEMP_DIR"
  fi
  if [[ "$SERVER_WAS_RUNNING" -eq 1 ]]; then
    "${COMPOSE[@]}" start server >/dev/null 2>&1 || true
  fi
  exit "$exit_code"
}
trap cleanup EXIT

RESTORE_PATH=""
SOURCE_DESC=""

if [[ "$ACTION" == "latest" ]]; then
  latest_name="$(list_r2_backups | head -n 1)"
  if [[ -z "$latest_name" ]]; then
    echo "ERROR: No finance_*.sql.gz backups found in $R2_REMOTE." >&2
    exit 1
  fi
  TEMP_DIR="$(mktemp -d)"
  echo "→ Downloading latest backup from $R2_REMOTE/$latest_name..."
  rclone copyto "$R2_REMOTE/$latest_name" "$TEMP_DIR/$latest_name"
  RESTORE_PATH="$TEMP_DIR/$latest_name"
  SOURCE_DESC="$R2_REMOTE/$latest_name"
elif [[ "$ACTION" == "file" ]]; then
  if [[ -f "$TARGET_FILE" ]]; then
    RESTORE_PATH="$TARGET_FILE"
    SOURCE_DESC="$TARGET_FILE"
  else
    if ! command -v rclone >/dev/null 2>&1; then
      echo "ERROR: Local file not found ('$TARGET_FILE') and rclone is not installed." >&2
      exit 1
    fi
    TEMP_DIR="$(mktemp -d)"
    remote_basename="$(basename "$TARGET_FILE")"
    echo "→ Downloading $R2_REMOTE/$remote_basename..."
    rclone copyto "$R2_REMOTE/$remote_basename" "$TEMP_DIR/$remote_basename"
    RESTORE_PATH="$TEMP_DIR/$remote_basename"
    SOURCE_DESC="$R2_REMOTE/$remote_basename"
  fi
fi

if [[ ! -s "$RESTORE_PATH" ]]; then
  echo "ERROR: Backup file is missing or empty: $RESTORE_PATH" >&2
  exit 1
fi

if [[ "$RESTORE_PATH" == *.age ]]; then
  if ! command -v age >/dev/null 2>&1; then
    echo "ERROR: 'age' is required to decrypt $RESTORE_PATH." >&2
    exit 1
  fi
  if [[ -z "${BACKUP_AGE_IDENTITY_FILE:-}" || ! -f "${BACKUP_AGE_IDENTITY_FILE}" ]]; then
    echo "ERROR: Set BACKUP_AGE_IDENTITY_FILE in .env to the age private key path to decrypt $RESTORE_PATH." >&2
    exit 1
  fi
  if [[ -z "$TEMP_DIR" ]]; then
    TEMP_DIR="$(mktemp -d)"
  fi
  decrypted_name="$(basename "${RESTORE_PATH%.age}")"
  echo "→ Decrypting age archive..."
  age -d -i "$BACKUP_AGE_IDENTITY_FILE" -o "$TEMP_DIR/$decrypted_name" "$RESTORE_PATH"
  RESTORE_PATH="$TEMP_DIR/$decrypted_name"
fi

IS_GZIP=0
if [[ "$RESTORE_PATH" == *.gz ]]; then
  IS_GZIP=1
  echo "→ Verifying gzip archive integrity..."
  gzip -t "$RESTORE_PATH"
fi

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  Finance Manager — Database Restore"
echo "  Source:   $SOURCE_DESC"
echo "  Database: $POSTGRES_DB (user: $POSTGRES_USER)"
echo "══════════════════════════════════════════════════════════════"

if [[ "$ASSUME_YES" -ne 1 ]]; then
  echo ""
  echo "WARNING: This will DROP and REPLACE all tables and data in '$POSTGRES_DB'."
  read -r -p "Type 'yes' to continue: " confirm
  if [[ "$confirm" != "yes" ]]; then
    echo "Restore cancelled."
    exit 1
  fi
fi

echo "→ Ensuring PostgreSQL container is running..."
"${COMPOSE[@]}" up -d postgres

for attempt in $(seq 1 30); do
  if "${COMPOSE[@]}" exec -T postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
    break
  fi
  if [[ "$attempt" -eq 30 ]]; then
    echo "ERROR: PostgreSQL did not become ready in time." >&2
    exit 1
  fi
  sleep 1
done

if "${COMPOSE[@]}" ps --status running --services | grep -qx 'server'; then
  SERVER_WAS_RUNNING=1
  echo "→ Stopping server container during restore..."
  "${COMPOSE[@]}" stop server
fi

echo "→ Terminating active connections and resetting public schema..."
"${COMPOSE[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
SELECT pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid();

DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
GRANT ALL ON SCHEMA public TO CURRENT_USER;
GRANT ALL ON SCHEMA public TO public;
SQL

echo "→ Restoring SQL dump..."
if [[ "$IS_GZIP" -eq 1 ]]; then
  gunzip -c "$RESTORE_PATH" | "${COMPOSE[@]}" exec -T postgres \
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null
else
  "${COMPOSE[@]}" exec -T postgres \
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" < "$RESTORE_PATH" >/dev/null
fi
echo "✓ Database dump restored."

if [[ "$SKIP_MIGRATE" -eq 0 ]]; then
  echo "→ Applying any pending Prisma migrations..."
  "${COMPOSE[@]}" run --rm --no-deps server npx prisma migrate deploy
fi

if [[ "$SERVER_WAS_RUNNING" -eq 1 ]]; then
  echo "→ Restarting server container..."
  "${COMPOSE[@]}" start server
  SERVER_WAS_RUNNING=0
fi

echo ""
echo "→ Row-count sanity check:"
"${COMPOSE[@]}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
SELECT table_name,
       (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS row_count
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'admin_users', 'investments', 'orders', 'bills', 'budgets',
    'concursos', 'promotion_watches', 'corporate_events', 'streaming_titles'
  )
ORDER BY table_name;
"

echo "✓ Restore complete."
