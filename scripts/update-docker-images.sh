#!/usr/bin/env bash
set -uo pipefail
umask 077

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Safe Weekly Docker Base Image Refresh
#
# Runs Sundays at 04:00 UTC (01:00 America/Sao_Paulo) via user crontab:
#   - Pulls updated base images for postgres (16.x only), nginx, and certbot.
#   - Never rebuilds application containers (server/client).
#   - Skips if root disk usage >= 85% and alerts Telegram.
#   - Validates live Nginx config in the NEW nginx image BEFORE touching the
#     running finance-nginx container; rolls back automatically if unhealthy.
#   - Verifies PostgreSQL major version stays 16.x and waits for any active
#     backup lock before recreating postgres; rolls back automatically if
#     unhealthy.
#   - Silent when no images changed; reports updates and ALL errors to Telegram
#     (with Resend email fallback on errors).
#
# Options:
#   --dry-run   Inspect current image IDs and disk space without pulling or
#               restarting containers.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env}"
# Keep the lock file inside the private project directory rather than /tmp so
# Linux fs.protected_regular=2 never prevents root's os-security-update.sh from
# inspecting it and predictable /tmp paths are avoided.
LOCK_FILE="$PROJECT_DIR/.docker-update.lock"
MAX_DISK_PCT="${DOCKER_UPDATE_MAX_DISK_PCT:-85}"
DRY_RUN=0

case "${1:-}" in
  "") ;;
  --dry-run) DRY_RUN=1 ;;
  -h|--help)
    echo "Usage: bash scripts/update-docker-images.sh [--dry-run]"
    exit 0
    ;;
  *)
    echo "ERROR: Unknown option: $1" >&2
    exit 2
    ;;
esac

cd "$PROJECT_DIR"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "[docker-updates] ERROR: Environment file not found: $ENV_FILE" >&2
  exit 2
fi

if [[ "$DRY_RUN" -eq 0 ]] && command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[docker-updates] Another Docker image update is already running; skipping."
    exit 0
  fi
fi

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml)

send_notification() {
  local subject="$1"
  local message="$2"
  local is_error="${3:-0}"

  NOTIFY_SUBJECT="$subject" NOTIFY_MESSAGE="$message" NOTIFY_IS_ERROR="$is_error" python3 - <<'PY'
import html
import json
import os
import urllib.error
import urllib.request

subject = os.environ["NOTIFY_SUBJECT"]
message = os.environ["NOTIFY_MESSAGE"]
is_error = os.environ["NOTIFY_IS_ERROR"] == "1"

token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
telegram_ok = False
if token and chat_id:
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=json.dumps({"chat_id": chat_id, "text": message[:4000]}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
        if payload.get("ok"):
            telegram_ok = True
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        telegram_ok = False

if telegram_ok:
    raise SystemExit(0)

if is_error:
    resend_key = os.environ.get("RESEND_API_KEY", "").strip()
    to_email = os.environ.get("BACKUP_NOTIFY_EMAIL", "").strip()
    from_email = os.environ.get("BACKUP_FROM_EMAIL", "").strip()
    if resend_key and to_email and from_email:
        req = urllib.request.Request(
            "https://api.resend.com/emails",
            data=json.dumps({
                "from": f"Finance Manager <{from_email}>",
                "to": [to_email],
                "subject": subject,
                "html": f"<pre>{html.escape(message)}</pre>",
            }).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {resend_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                if resp.status in (200, 201):
                    raise SystemExit(0)
        except (urllib.error.URLError, TimeoutError, OSError):
            pass

raise SystemExit(1)
PY
}

alert_failure() {
  local title="$1"
  local details="$2"
  echo "[docker-updates] ERROR: $title" >&2
  if [[ -n "$details" ]]; then
    printf '%s\n' "$details" >&2
  fi
  send_notification \
    "[Finance Manager] Docker base image update FAILED" \
    "⚠ Finance Manager Docker base image update FAILED
Host: $(hostname)
Time: $(date -u '+%Y-%m-%d %H:%M UTC')
Issue: ${title}

${details: -2500}" \
    1 || true
}

health_endpoint_ok() {
  if [[ -n "${DOMAIN:-}" ]]; then
    if curl -fsS --max-time 10 "https://${DOMAIN}/health" >/dev/null 2>&1; then
      return 0
    fi
    if [[ -f "$PROJECT_DIR/nginx/ssl/fullchain.pem" ]] && curl -fsSk --max-time 10 "https://${DOMAIN}/health" >/dev/null 2>&1; then
      return 0
    fi
  fi
  curl -fsS --max-time 10 "http://127.0.0.1/health" >/dev/null 2>&1
}

echo "[docker-updates] Starting at $(date -u --iso-8601=seconds) (dry_run=$DRY_RUN)"

# Guard against pulling layers onto a nearly full disk.
disk_pct="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
if [[ -n "$disk_pct" && "$disk_pct" -ge "$MAX_DISK_PCT" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[docker-updates] [DRY-RUN] Disk usage is ${disk_pct}% (>= ${MAX_DISK_PCT}% limit)."
    exit 1
  fi
  alert_failure "Skipped due to high disk usage (${disk_pct}%)" \
    "Root disk is ${disk_pct}% full (threshold ${MAX_DISK_PCT}%). Run docker builder/image prune to free space."
  exit 1
fi

old_pg_id="$(docker inspect --format '{{.Image}}' finance-db 2>/dev/null || true)"
old_nginx_id="$(docker inspect --format '{{.Image}}' finance-nginx 2>/dev/null || true)"
old_certbot_id="$(docker image inspect --format '{{.Id}}' certbot/certbot:latest 2>/dev/null || true)"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[docker-updates] [DRY-RUN] Root disk usage: ${disk_pct}% (limit ${MAX_DISK_PCT}%)"
  echo "[docker-updates] [DRY-RUN] Current finance-db image:      ${old_pg_id:-not running}"
  echo "[docker-updates] [DRY-RUN] Current finance-nginx image:   ${old_nginx_id:-not running}"
  echo "[docker-updates] [DRY-RUN] Current certbot/certbot image: ${old_certbot_id:-not present}"
  exit 0
fi

OUTPUT_FILE="$(mktemp)"
trap 'rm -f "$OUTPUT_FILE"' EXIT

echo "[docker-updates] Pulling postgres:16-alpine and nginx:alpine..."
if ! timeout 300 "${COMPOSE[@]}" pull --quiet postgres nginx >"$OUTPUT_FILE" 2>&1; then
  alert_failure "Failed to pull postgres/nginx images" "$(cat "$OUTPUT_FILE")"
  exit 1
fi

certbot_updated=0
if [[ -n "$old_certbot_id" ]] || compgen -G "$PROJECT_DIR/certbot/conf/renewal/*.conf" >/dev/null; then
  echo "[docker-updates] Pulling certbot/certbot:latest..."
  if ! timeout 300 docker pull -q certbot/certbot:latest >"$OUTPUT_FILE" 2>&1; then
    alert_failure "Failed to pull certbot/certbot:latest" "$(cat "$OUTPUT_FILE")"
    exit 1
  fi
  new_certbot_id="$(docker image inspect --format '{{.Id}}' certbot/certbot:latest 2>/dev/null || true)"
  if [[ -n "$new_certbot_id" && "$new_certbot_id" != "$old_certbot_id" ]]; then
    certbot_updated=1
  fi
fi

new_pg_id="$(docker image inspect --format '{{.Id}}' postgres:16-alpine 2>/dev/null || true)"
new_nginx_id="$(docker image inspect --format '{{.Id}}' nginx:alpine 2>/dev/null || true)"

updated_items=()
failed=0

# ── Update PostgreSQL (16.x patch releases only) ─────────────────────────────
if [[ -n "$old_pg_id" && -n "$new_pg_id" && "$new_pg_id" != "$old_pg_id" ]]; then
  echo "[docker-updates] New postgres:16-alpine image detected; verifying major version..."
  pg_ver="$(timeout 60 docker run --rm "$new_pg_id" postgres --version 2>&1 || true)"
  if [[ "$pg_ver" != *" 16."* ]]; then
    docker tag "$old_pg_id" postgres:16-alpine >/dev/null 2>&1 || true
    alert_failure "Refused unexpected PostgreSQL version ($pg_ver)" \
      "Expected PostgreSQL 16.x. Reverted postgres:16-alpine tag to previous image; running container was not touched."
    failed=1
  else
    # Never restart postgres while a backup is actively running.
    if [[ -f "$PROJECT_DIR/backups/.backup.lock" && ! -L "$PROJECT_DIR/backups/.backup.lock" ]] && command -v flock >/dev/null 2>&1; then
      { flock -s -w 120 8; } 2>/dev/null 8<"$PROJECT_DIR/backups/.backup.lock" || true
    fi

    echo "[docker-updates] Recreating finance-db ($pg_ver)..."
    if timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait postgres >"$OUTPUT_FILE" 2>&1 \
      && timeout 30 "${COMPOSE[@]}" exec -T postgres pg_isready -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" >/dev/null 2>&1 \
      && health_endpoint_ok; then
      echo "[docker-updates] finance-db updated cleanly to $pg_ver."
      updated_items+=("postgres ($pg_ver)")
    else
      err_out="$(cat "$OUTPUT_FILE")"
      echo "[docker-updates] finance-db failed healthcheck; rolling back to previous image..." >&2
      docker tag "$old_pg_id" postgres:16-alpine >/dev/null 2>&1 || true
      timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait postgres >/dev/null 2>&1 || true
      alert_failure "PostgreSQL update failed healthcheck (rolled back)" "$err_out"
      failed=1
    fi
  fi
fi

# ── Update Nginx (pre-flight config validation + automatic rollback) ─────────
if [[ -n "$old_nginx_id" && -n "$new_nginx_id" && "$new_nginx_id" != "$old_nginx_id" ]]; then
  echo "[docker-updates] New nginx:alpine image detected; validating live Nginx config before swap..."
  nginx_run_args=(
    -v "$PROJECT_DIR/nginx/nginx.conf:/etc/nginx/nginx.conf:ro"
    -v "$PROJECT_DIR/nginx/conf.d:/etc/nginx/conf.d:ro"
  )
  [[ -d "$PROJECT_DIR/certbot/conf" ]] && nginx_run_args+=(-v "$PROJECT_DIR/certbot/conf:/etc/letsencrypt:ro")
  [[ -d "$PROJECT_DIR/certbot/www" ]] && nginx_run_args+=(-v "$PROJECT_DIR/certbot/www:/var/www/certbot:ro")
  [[ -d "$PROJECT_DIR/nginx/ssl" ]] && nginx_run_args+=(-v "$PROJECT_DIR/nginx/ssl:/etc/nginx/ssl:ro")
  nginx_net="$(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' finance-nginx 2>/dev/null | awk '{print $1}' || true)"
  [[ -n "$nginx_net" ]] && nginx_run_args+=(--network "$nginx_net")

  if ! timeout 60 docker run --rm "${nginx_run_args[@]}" "$new_nginx_id" nginx -t >"$OUTPUT_FILE" 2>&1; then
    err_out="$(cat "$OUTPUT_FILE")"
    docker tag "$old_nginx_id" nginx:alpine >/dev/null 2>&1 || true
    alert_failure "New nginx:alpine failed pre-flight nginx -t (live container untouched)" "$err_out"
    failed=1
  else
    nginx_ver="$(timeout 60 docker run --rm "$new_nginx_id" nginx -v 2>&1 | tr -d '\r' || echo 'nginx:alpine')"
    echo "[docker-updates] Pre-flight nginx -t passed ($nginx_ver). Recreating finance-nginx..."
    if timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait nginx >"$OUTPUT_FILE" 2>&1 && health_endpoint_ok; then
      echo "[docker-updates] finance-nginx updated cleanly ($nginx_ver)."
      updated_items+=("$nginx_ver")
    else
      err_out="$(cat "$OUTPUT_FILE")"
      echo "[docker-updates] finance-nginx failed post-update healthcheck; rolling back..." >&2
      docker tag "$old_nginx_id" nginx:alpine >/dev/null 2>&1 || true
      timeout 180 "${COMPOSE[@]}" up -d --no-deps --wait nginx >/dev/null 2>&1 || true
      alert_failure "Nginx update failed post-swap healthcheck (rolled back)" "$err_out"
      failed=1
    fi
  fi
fi

if [[ "$certbot_updated" -eq 1 ]]; then
  updated_items+=("certbot/certbot")
fi

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi

if ((${#updated_items[@]} > 0)); then
  summary="$(printf '%s, ' "${updated_items[@]}")"
  summary="${summary%, }"
  echo "[docker-updates] Updated cleanly: $summary"
  send_notification \
    "[Finance Manager] Docker base images updated" \
    "✓ Finance Manager Docker base images updated
Host: $(hostname)
Time: $(date -u '+%Y-%m-%d %H:%M UTC')
Updated: ${summary}
Health: /health OK" \
    0 || true
else
  echo "[docker-updates] All base images are already up to date."
fi
