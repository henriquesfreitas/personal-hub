#!/bin/bash
set -uo pipefail
umask 077
# Note: -e (exit on error) is intentionally omitted so failures are captured
# and reported via email rather than silently killing the script.

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Database Backup Script
#
# - Only backs up when data has changed since the last run
# - Uploads the dump to Cloudflare R2 via rclone
# - Sends a Telegram success summary when data changes, and failure alerts
#   through Resend and Telegram
#
# Dependencies: rclone (with R2 remote named "r2"), curl, python3
#
# The managed cron entry is installed by scripts/install-prod-test-schedule.sh.
#
# Required env vars (in .env):
#   POSTGRES_USER, POSTGRES_DB
#   BACKUP_NOTIFY_EMAIL   — recipient address (your inbox)
#   BACKUP_FROM_EMAIL     — verified sender in Resend (e.g. backup@yourdomain.com)
#   RESEND_API_KEY        — API key from resend.com (send-only scope)
#   TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID — optional backup alerts via Telegram
#   BACKUP_AGE_RECIPIENT / BACKUP_AGE_RECIPIENT_FILE — optional age public key for encrypting dumps
#   (alternatively configure R2_REMOTE to point at an rclone crypt remote, e.g. r2-crypt:)
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
BACKUP_DIR="$PROJECT_DIR/backups"
RETENTION_DAYS=30
LAST_BACKUP_MARKER="$BACKUP_DIR/.last_backup_ts"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
RUN_TIME=$(date '+%d/%m/%Y %H:%M')
FORCE_BACKUP=0

if [[ "${1:-}" == "--force" ]]; then
  FORCE_BACKUP=1
elif [[ -n "${1:-}" ]]; then
  echo "Usage: bash scripts/backup-db.sh [--force]" >&2
  exit 2
fi

cd "$PROJECT_DIR"

# ── Load env ──────────────────────────────────────────────────────────────────
if [[ ! -f .env ]]; then
  echo "✗ .env file not found in $PROJECT_DIR" >&2
  exit 1
fi
chmod 600 .env
set -a
source .env
set +a

R2_REMOTE="${R2_REMOTE:-r2:general}"
COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Prevent overlapping scheduled/manual backup runs.
LOCK_FILE="$BACKUP_DIR/.backup.lock"
if command -v flock &> /dev/null; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "→ Another backup run is already in progress. Skipping."
    exit 0
  fi
fi

TEMP_FILES=()
cleanup_temp_files() {
  if ((${#TEMP_FILES[@]} > 0)); then
    rm -f "${TEMP_FILES[@]}"
  fi
}
trap cleanup_temp_files EXIT

make_temp_file() {
  local tmp
  tmp=$(mktemp)
  TEMP_FILES+=("$tmp")
  printf '%s' "$tmp"
}

html_escape() {
  python3 -c 'import html, sys; sys.stdout.write(html.escape(sys.stdin.read(), quote=True))' <<< "$1"
}

# ── Dependency checks ─────────────────────────────────────────────────────────
if ! command -v rclone &> /dev/null; then
  echo "✗ rclone not found. Run: curl https://rclone.org/install.sh | sudo bash" >&2
  exit 1
fi
if ! command -v curl &> /dev/null; then
  echo "✗ curl not found. Run: sudo apt-get install -y curl" >&2
  exit 1
fi

# ── psql_query <sql> — runs SQL via stdin to avoid shell quote escaping issues ─
psql_query() {
  echo "$1" | timeout 120 "${COMPOSE[@]}" exec -T postgres \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -t -A
}

psql_query_csv() {
  echo "$1" | timeout 120 "${COMPOSE[@]}" exec -T postgres \
    psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -t -A -F '|'
}

backup_tables=(investments orders comments portfolio_comments treasury_products admin_users budgets budget_items bills bill_month_settlements concursos concurso_search_runs concurso_search_source_logs promotion_watches promotion_price_checks promotion_coupon_matches corporate_events corporate_event_check_runs corporate_event_check_source_logs streaming_titles streaming_config streaming_sync_runs streaming_sync_source_logs)

# ── send_email <subject> <html_body> ─────────────────────────────────────────
send_email() {
  local subject="$1"
  local html_body="$2"

  local payload curl_cfg response_file http_status
  payload=$(python3 -c '
import json, os, sys
print(json.dumps({
    "from": f"Finance Manager <{os.environ[\"BACKUP_FROM_EMAIL\"]}>",
    "to": [os.environ["BACKUP_NOTIFY_EMAIL"]],
    "subject": sys.argv[1],
    "html": sys.stdin.read(),
}))
' "$subject" <<< "$html_body")

  curl_cfg=$(make_temp_file)
  response_file=$(make_temp_file)
  # Pass credentials via a 0600 temp config file (umask 077) so secrets never appear in ps aux.
  printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' \
    "${RESEND_API_KEY}" > "$curl_cfg"

  http_status=$(printf '%s' "$payload" | curl -s --connect-timeout 10 --max-time 30 -K "$curl_cfg" -o "$response_file" -w "%{http_code}" \
    -X POST https://api.resend.com/emails \
    --data-binary @-)

  if [[ "$http_status" == "200" || "$http_status" == "201" ]]; then
    echo "✓ Email sent to ${BACKUP_NOTIFY_EMAIL}"
    rm -f "$curl_cfg" "$response_file"
    return 0
  else
    echo "⚠ Email notification failed (HTTP ${http_status})." >&2
    echo "  Response: $(cat "$response_file")" >&2
    rm -f "$curl_cfg" "$response_file"
    return 1
  fi
}

# ── send_telegram <message> ─────────────────────────────────────────────────
send_telegram() {
  local message="$1"

  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" && -z "${TELEGRAM_CHAT_ID:-}" ]]; then
    echo "→ Telegram is not configured; skipping Telegram notification."
    return 0
  fi
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${TELEGRAM_CHAT_ID:-}" ]]; then
    echo "⚠ Telegram notification failed: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be configured." >&2
    return 1
  fi

  local payload curl_cfg response_file http_status
  payload=$(python3 -c 'import json, os, sys; print(json.dumps({"chat_id": os.environ["TELEGRAM_CHAT_ID"], "text": sys.stdin.read()}))' <<< "$message")
  curl_cfg=$(make_temp_file)
  response_file=$(make_temp_file)
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\nheader = "Content-Type: application/json"\n' \
    "${TELEGRAM_BOT_TOKEN}" > "$curl_cfg"

  http_status=$(printf '%s' "$payload" | curl -s --connect-timeout 10 --max-time 30 -K "$curl_cfg" -o "$response_file" -w "%{http_code}" \
    -X POST \
    --data-binary @-)

  if [[ "$http_status" == "200" ]]; then
    echo "✓ Telegram message sent."
  else
    echo "⚠ Telegram notification failed (HTTP ${http_status:-unknown})." >&2
  fi
  rm -f "$curl_cfg" "$response_file"
}

send_telegram_report() {
  local message="$1"
  local chunk
  local -a chunks=()

  mapfile -d '' -t chunks < <(python3 -c '
import sys

text = sys.argv[1]
limit = 3800  # Reserve space for the Telegram part label.
lines = text.splitlines() or [""]
chunks = []
current = ""
units = lambda value: len(value.encode("utf-16-le")) // 2
for line in lines:
    while units(line) > limit:
        if current:
            chunks.append(current)
            current = ""
        piece = ""
        remainder = ""
        for character in line:
            if units(piece + character) > limit:
                remainder = line[len(piece):]
                break
            piece += character
        chunks.append(piece)
        line = remainder
    candidate = line if not current else current + "\n" + line
    if units(candidate) > limit:
        chunks.append(current)
        current = line
    else:
        current = candidate
if current or not chunks:
    chunks.append(current)

for index, chunk in enumerate(chunks, start=1):
    sys.stdout.write(f"Part {index}/{len(chunks)}\n{chunk}\0")
' "$message")

  for chunk in "${chunks[@]}"; do
    if ! send_telegram "$chunk"; then
      send_email "[Finance Manager] Backup notification failed - ${RUN_TIME}" \
        '<!DOCTYPE html><html><body><h2>Finance Manager backup notification failed</h2><p>The database backup completed and was uploaded, but Telegram rejected the success report. Check the production backup log for details.</p></body></html>' || true
      return 1
    fi
  done
}

# ── send_failure_email <reason> ───────────────────────────────────────────────
send_failure_email() {
  local reason="$1"
  echo "→ Sending failure alert to ${BACKUP_NOTIFY_EMAIL}..."
  send_telegram "⚠ Finance Manager backup FAILED
Run time: ${RUN_TIME}
Error: ${reason}
Check the backup log on the server for details." || true

  local escaped_reason escaped_run_time escaped_project_dir html
  escaped_reason=$(html_escape "$reason")
  escaped_run_time=$(html_escape "$RUN_TIME")
  escaped_project_dir=$(html_escape "$PROJECT_DIR")
  html=$(cat <<HTMLEOF
<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;font-size:14px;color:#333;max-width:700px;margin:0 auto;padding:20px;">
  <h2 style="color:#b91c1c;border-bottom:2px solid #b91c1c;padding-bottom:8px;">
    &#x26A0; Finance Manager — Backup Failed
  </h2>
  <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
    <tr>
      <td style="padding:4px 0;color:#666;">Run time</td>
      <td style="padding:4px 0;font-weight:bold;">${escaped_run_time}</td>
    </tr>
    <tr>
      <td style="padding:4px 0;color:#666;">Error</td>
      <td style="padding:4px 0;font-weight:bold;color:#b91c1c;">${escaped_reason}</td>
    </tr>
  </table>
  <p style="color:#555;">The backup did not complete. Please check <code>${escaped_project_dir}/backup.log</code> on the server for details.</p>
  <p style="margin-top:24px;font-size:12px;color:#aaa;">Sent automatically by Finance Manager backup script.</p>
</body>
</html>
HTMLEOF
)
  send_email "[Finance Manager] Backup FAILED - ${RUN_TIME}" "$html"
}

# Report unexpected command failures that are not handled explicitly below.
# Disable the trap while sending the alert so a notification failure cannot recurse.
handle_unexpected_error() {
  local exit_code=$?
  local line_number=$1
  trap - ERR
  send_failure_email "Unexpected error at line ${line_number} (exit code ${exit_code}). Check the backup log for details."
  exit "$exit_code"
}
trap 'handle_unexpected_error "$LINENO"' ERR

# ── Check if any user data changed since last backup ─────────────────────────
# Queries are passed via stdin to avoid bash mangling double-quoted column names.
LATEST_CHANGE=$(psql_query '
  SELECT COALESCE(MAX(latest)::text, '"'"'epoch'"'"') || '"'"'|v2|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(i)::text, '"'"''"'"' ORDER BY i.id), '"'"''"'"')) FROM investments AS i) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(o)::text, '"'"''"'"' ORDER BY o.id), '"'"''"'"')) FROM orders AS o) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(c)::text, '"'"''"'"' ORDER BY c.id), '"'"''"'"')) FROM comments AS c) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(pc)::text, '"'"''"'"' ORDER BY pc.id), '"'"''"'"')) FROM portfolio_comments AS pc) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(tp)::text, '"'"''"'"' ORDER BY tp.id), '"'"''"'"')) FROM treasury_products AS tp) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(u)::text, '"'"''"'"' ORDER BY u.id), '"'"''"'"')) FROM admin_users AS u) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(b)::text, '"'"''"'"' ORDER BY b.id), '"'"''"'"')) FROM budgets AS b) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(bi)::text, '"'"''"'"' ORDER BY bi.id), '"'"''"'"')) FROM budget_items AS bi) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(b)::text, '"'"''"'"' ORDER BY b.id), '"'"''"'"')) FROM bills AS b) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(s)::text, '"'"''"'"' ORDER BY s.month), '"'"''"'"')) FROM bill_month_settlements AS s) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(co)::text, '"'"''"'"' ORDER BY co.id), '"'"''"'"')) FROM concursos AS co) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(cr)::text, '"'"''"'"' ORDER BY cr.id), '"'"''"'"')) FROM concurso_search_runs AS cr) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(cs)::text, '"'"''"'"' ORDER BY cs.id), '"'"''"'"')) FROM concurso_search_source_logs AS cs) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(pw)::text, '"'"''"'"' ORDER BY pw.id), '"'"''"'"')) FROM promotion_watches AS pw) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(pc)::text, '"'"''"'"' ORDER BY pc.id), '"'"''"'"')) FROM promotion_price_checks AS pc) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(pcm)::text, '"'"''"'"' ORDER BY pcm.id), '"'"''"'"')) FROM promotion_coupon_matches AS pcm) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(ce)::text, '"'"''"'"' ORDER BY ce.id), '"'"''"'"')) FROM corporate_events AS ce) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(cer)::text, '"'"''"'"' ORDER BY cer.id), '"'"''"'"')) FROM corporate_event_check_runs AS cer) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(ces)::text, '"'"''"'"' ORDER BY ces.id), '"'"''"'"')) FROM corporate_event_check_source_logs AS ces) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(st)::text, '"'"''"'"' ORDER BY st.id), '"'"''"'"')) FROM streaming_titles AS st) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(sc)::text, '"'"''"'"' ORDER BY sc.id), '"'"''"'"')) FROM streaming_config AS sc) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(ssr)::text, '"'"''"'"' ORDER BY ssr.id), '"'"''"'"')) FROM streaming_sync_runs AS ssr) || '"'"'|'"'"'
    || (SELECT md5(COALESCE(string_agg(to_jsonb(sssl)::text, '"'"''"'"' ORDER BY sssl.id), '"'"''"'"')) FROM streaming_sync_source_logs AS sssl)
  FROM (
    SELECT MAX("updatedAt") AS latest FROM investments
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM orders
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM comments
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM portfolio_comments
    UNION ALL
    SELECT MAX("createdAt") AS latest FROM treasury_products
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM bills
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM admin_users
    UNION ALL
    SELECT MAX("createdAt") AS latest FROM budgets
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM budget_items
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM bill_month_settlements
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM concursos
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM concurso_search_runs
    UNION ALL
    SELECT MAX("createdAt") AS latest FROM concurso_search_source_logs
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM promotion_watches
    UNION ALL
    SELECT MAX("checkedAt") AS latest FROM promotion_price_checks
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM promotion_coupon_matches
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM corporate_events
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM corporate_event_check_runs
    UNION ALL
    SELECT MAX("createdAt") AS latest FROM corporate_event_check_source_logs
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM streaming_titles
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM streaming_config
    UNION ALL
    SELECT MAX("updatedAt") AS latest FROM streaming_sync_runs
    UNION ALL
    SELECT MAX("createdAt") AS latest FROM streaming_sync_source_logs
  ) sub;
' 2>&1) || { send_failure_email "Could not query database: ${LATEST_CHANGE}"; exit 1; }

if [[ -z "$LATEST_CHANGE" ]]; then
  echo "→ Could not determine last data change. Skipping backup."
  exit 0
fi

if [[ -f "$LAST_BACKUP_MARKER" ]]; then
  LAST_BACKUP_TS=$(cat "$LAST_BACKUP_MARKER")

  if [[ "$FORCE_BACKUP" -eq 1 ]]; then
    echo "→ Forced backup requested (--force). Proceeding with backup."
  elif [[ "$LATEST_CHANGE" == "$LAST_BACKUP_TS" ]]; then
    echo "→ No data changes since last backup (${LAST_BACKUP_TS}). Skipping."
    exit 0
  else
    echo "→ Data changed since ${LAST_BACKUP_TS}. Proceeding with backup."
  fi
else
  echo "→ No previous backup marker found. Proceeding with first backup."
fi

IFS='|' read -r -a current_snapshot <<< "$LATEST_CHANGE"
CHANGED_TABLES=()
if [[ -f "$LAST_BACKUP_MARKER" ]]; then
  IFS='|' read -r -a previous_snapshot <<< "$LAST_BACKUP_TS"
fi
if [[ ! -f "$LAST_BACKUP_MARKER" || "${current_snapshot[1]:-}" != "v2" || "${previous_snapshot[1]:-}" != "v2" ]]; then
  CHANGED_TABLES=("${backup_tables[@]}")
else
  for index in "${!backup_tables[@]}"; do
    snapshot_index=$((index + 2))
    if [[ "${current_snapshot[$snapshot_index]:-}" != "${previous_snapshot[$snapshot_index]:-}" ]]; then
      CHANGED_TABLES+=("${backup_tables[$index]}")
    fi
  done
fi

# ── Run pg_dump (excluding ephemeral admin_sessions rows) ─────────────────────
BACKUP_FILE="$BACKUP_DIR/finance_${TIMESTAMP}.sql.gz"
echo "→ Dumping database to $BACKUP_FILE..."

if ! timeout 600 "${COMPOSE[@]}" exec -T postgres \
    pg_dump --exclude-table-data=admin_sessions -U "${POSTGRES_USER}" "${POSTGRES_DB}" | gzip > "$BACKUP_FILE"; then
  rm -f "$BACKUP_FILE"
  send_failure_email "pg_dump failed. Check that the postgres container is running."
  exit 1
fi

# ── Optional age encryption before offsite upload ─────────────────────────────
if [[ -n "${BACKUP_AGE_RECIPIENT:-}" || -n "${BACKUP_AGE_RECIPIENT_FILE:-}" ]]; then
  if ! command -v age &> /dev/null; then
    rm -f "$BACKUP_FILE"
    send_failure_email "age encryption is configured (BACKUP_AGE_RECIPIENT/BACKUP_AGE_RECIPIENT_FILE) but the 'age' binary is not installed."
    exit 1
  fi
  ENCRYPTED_FILE="${BACKUP_FILE}.age"
  age_args=()
  if [[ -n "${BACKUP_AGE_RECIPIENT:-}" ]]; then
    age_args+=(-r "$BACKUP_AGE_RECIPIENT")
  fi
  if [[ -n "${BACKUP_AGE_RECIPIENT_FILE:-}" ]]; then
    age_args+=(-R "$BACKUP_AGE_RECIPIENT_FILE")
  fi
  echo "→ Encrypting backup with age..."
  if ! age "${age_args[@]}" -o "$ENCRYPTED_FILE" "$BACKUP_FILE"; then
    rm -f "$BACKUP_FILE" "$ENCRYPTED_FILE"
    send_failure_email "age encryption failed for $(basename "$BACKUP_FILE")."
    exit 1
  fi
  rm -f "$BACKUP_FILE"
  BACKUP_FILE="$ENCRYPTED_FILE"
fi

BACKUP_SIZE=$(du -h "$BACKUP_FILE" | cut -f1)
echo "✓ Dump complete: ${BACKUP_SIZE}"

# ── Upload to Cloudflare R2 ───────────────────────────────────────────────────
echo "→ Uploading to R2 ($R2_REMOTE)..."

if ! timeout 300 rclone copy "$BACKUP_FILE" "$R2_REMOTE" --no-check-dest; then
  send_failure_email "rclone upload to ${R2_REMOTE} failed. Local backup retained at $(basename "$BACKUP_FILE")."
  exit 1
fi

echo "✓ Uploaded to ${R2_REMOTE}/$(basename "$BACKUP_FILE")"
echo "$LATEST_CHANGE" > "$LAST_BACKUP_MARKER"

# ── Count recent additions and updates for changed tables ────────────────────
ACTIVITY_COUNTS=$(psql_query_csv '
  SELECT table_name, added, updated FROM (
    SELECT '"'"'investments'"'"' AS table_name,
      COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"') AS added,
      COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') AS updated
    FROM investments
    UNION ALL SELECT '"'"'orders'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM orders
    UNION ALL SELECT '"'"'comments'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM comments
    UNION ALL SELECT '"'"'portfolio_comments'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM portfolio_comments
    UNION ALL SELECT '"'"'treasury_products'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM treasury_products
    UNION ALL SELECT '"'"'admin_users'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM admin_users
    UNION ALL SELECT '"'"'budgets'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM budgets
    UNION ALL SELECT '"'"'budget_items'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM budget_items
    UNION ALL SELECT '"'"'bills'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM bills
    UNION ALL SELECT '"'"'bill_month_settlements'"'"', 0, COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"') FROM bill_month_settlements
    UNION ALL SELECT '"'"'concursos'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM concursos
    UNION ALL SELECT '"'"'concurso_search_runs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM concurso_search_runs
    UNION ALL SELECT '"'"'concurso_search_source_logs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM concurso_search_source_logs
    UNION ALL SELECT '"'"'promotion_watches'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM promotion_watches
    UNION ALL SELECT '"'"'promotion_price_checks'"'"', COUNT(*) FILTER (WHERE "checkedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM promotion_price_checks
    UNION ALL SELECT '"'"'promotion_coupon_matches'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM promotion_coupon_matches
    UNION ALL SELECT '"'"'corporate_events'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM corporate_events
    UNION ALL SELECT '"'"'corporate_event_check_runs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM corporate_event_check_runs
    UNION ALL SELECT '"'"'corporate_event_check_source_logs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM corporate_event_check_source_logs
    UNION ALL SELECT '"'"'streaming_titles'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM streaming_titles
    UNION ALL SELECT '"'"'streaming_config'"'"', 0, COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"') FROM streaming_config
    UNION ALL SELECT '"'"'streaming_sync_runs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), COUNT(*) FILTER (WHERE "updatedAt" >= NOW() - INTERVAL '"'"'6 hours'"'"' AND "createdAt" < NOW() - INTERVAL '"'"'6 hours'"'"') FROM streaming_sync_runs
    UNION ALL SELECT '"'"'streaming_sync_source_logs'"'"', COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '"'"'6 hours'"'"'), 0 FROM streaming_sync_source_logs
  ) counts
  ORDER BY table_name;
' 2>/dev/null || echo "")

CHANGED_TABLES_REPORT="Tables changed since the previous backup (row counts from the last 6 hours):"
if [[ ${#CHANGED_TABLES[@]} -eq 0 ]]; then
  CHANGED_TABLES_REPORT+=$'\nNo table changes detected.'
else
  declare -A activity_by_table=()
  while IFS='|' read -r table_name added_count updated_count; do
    [[ -n "$table_name" ]] || continue
    activity_by_table["$table_name"]="${added_count} added, ${updated_count} updated"
  done <<< "$ACTIVITY_COUNTS"
  for changed_table in "${CHANGED_TABLES[@]}"; do
    CHANGED_TABLES_REPORT+=$'\n'"${changed_table}: ${activity_by_table[$changed_table]:-counts unavailable}"
  done
fi

# ── Send the success summary through Telegram ───────────────────────────────
send_telegram_report "✓ Finance Manager backup completed
Run time: ${RUN_TIME}
Backup file: $(basename "$BACKUP_FILE")
Size: ${BACKUP_SIZE}
Stored in: ${R2_REMOTE}
${CHANGED_TABLES_REPORT}" || true

# ── Clean up local backups older than retention window ───────────────────────
echo "→ Cleaning local backups older than ${RETENTION_DAYS} days..."
find "$BACKUP_DIR" \( -name "*.sql.gz" -o -name "*.sql.gz.age" \) -mtime +"${RETENTION_DAYS}" -delete

echo "✓ All done: $(date)"
