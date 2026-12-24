#!/usr/bin/env bash
set -uo pipefail
umask 077

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Post-Boot Docker & Health Verification
#
# Triggered by finance-manager-post-boot-check.service after docker.service and
# network-online.target on boot:
#   1. Waits up to 180s for postgres, server, client, and nginx to come up healthy.
#   2. Attempts one automatic `docker compose up -d` recovery if any service failed
#      to start cleanly.
#   3. Verifies the live /health endpoint responds HTTP 200.
#   4. Notifies Telegram (Resend fallback) on ANY failure, or sends a concise
#      recovery confirmation after a scheduled OS security reboot.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env}"
REBOOT_FLAG="/var/lib/finance-manager/scheduled-reboot.flag"
REQUIRED_SERVICES=(postgres server client nginx)
WAIT_SECONDS="${POST_BOOT_WAIT_SECONDS:-180}"
CHECK_ONLY=0

case "${1:-}" in
  "") ;;
  --check-only) CHECK_ONLY=1 ;;
  -h|--help)
    echo "Usage: bash scripts/post-boot-check.sh [--check-only]"
    exit 0
    ;;
  *)
    echo "ERROR: Unknown option: $1" >&2
    exit 2
    ;;
esac

send_notification() {
  local subject="$1"
  local message="$2"
  local is_error="${3:-0}"

  if [[ ! -f "$ENV_FILE" ]]; then
    echo "[post-boot-check] Notification skipped: $ENV_FILE not found." >&2
    return 1
  fi

  ENV_FILE="$ENV_FILE" NOTIFY_SUBJECT="$subject" NOTIFY_MESSAGE="$message" NOTIFY_IS_ERROR="$is_error" python3 - <<'PY'
import html
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

KEYS = {
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "RESEND_API_KEY",
    "BACKUP_NOTIFY_EMAIL",
    "BACKUP_FROM_EMAIL",
}

def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].lstrip()
        key, sep, value = line.partition("=")
        key = key.strip()
        if not sep or key not in KEYS:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        else:
            value = re.split(r"\s+#", value, maxsplit=1)[0].rstrip()
        values[key] = value
    return values

cfg = read_env(Path(os.environ["ENV_FILE"]))
subject = os.environ["NOTIFY_SUBJECT"]
message = os.environ["NOTIFY_MESSAGE"]
is_error = os.environ["NOTIFY_IS_ERROR"] == "1"

token = cfg.get("TELEGRAM_BOT_TOKEN", "")
chat_id = cfg.get("TELEGRAM_CHAT_ID", "")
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

# Fall back to Resend email on error alerts if Telegram delivery fails.
if is_error:
    resend_key = cfg.get("RESEND_API_KEY", "")
    to_email = cfg.get("BACKUP_NOTIFY_EMAIL", "")
    from_email = cfg.get("BACKUP_FROM_EMAIL", "")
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

read_domain_from_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    return 0
  fi
  ENV_FILE="$ENV_FILE" python3 - <<'PY'
import os, re
from pathlib import Path

for raw in Path(os.environ["ENV_FILE"]).read_text(encoding="utf-8", errors="replace").splitlines():
    line = raw.strip()
    if not line or line.startswith("#"):
        continue
    if line.startswith("export "):
        line = line[len("export "):].lstrip()
    k, sep, v = line.partition("=")
    if sep and k.strip() == "DOMAIN":
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        else:
            v = re.split(r"\s+#", v, maxsplit=1)[0].rstrip()
        print(v)
        break
PY
}

cd "$PROJECT_DIR"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml)

containers_healthy() {
  local svc cid state health
  for svc in "${REQUIRED_SERVICES[@]}"; do
    cid="$("${COMPOSE[@]}" ps -q "$svc" 2>/dev/null | head -n 1 || true)"
    if [[ -z "$cid" ]]; then
      return 1
    fi
    state="$(docker inspect --format '{{.State.Status}}' "$cid" 2>/dev/null || echo 'missing')"
    if [[ "$state" != "running" ]]; then
      return 1
    fi
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || echo 'unknown')"
    if [[ "$health" != "healthy" && "$health" != "none" ]]; then
      return 1
    fi
  done
  return 0
}

health_endpoint_ok() {
  local domain="$1"
  if [[ -n "$domain" ]]; then
    if curl -fsS --max-time 10 "https://${domain}/health" >/dev/null 2>&1; then
      return 0
    fi
    if [[ -f "$PROJECT_DIR/nginx/ssl/fullchain.pem" ]] && curl -fsSk --max-time 10 "https://${domain}/health" >/dev/null 2>&1; then
      return 0
    fi
  fi
  curl -fsS --max-time 10 "http://127.0.0.1/health" >/dev/null 2>&1
}

wait_until_healthy() {
  local max_wait="$1"
  local domain="$2"
  local elapsed=0
  while ((elapsed < max_wait)); do
    if docker info >/dev/null 2>&1 && containers_healthy && health_endpoint_ok "$domain"; then
      return 0
    fi
    sleep 5
    elapsed=$((elapsed + 5))
  done
  return 1
}

DOMAIN="$(read_domain_from_env)"
echo "[post-boot-check] Starting verification at $(date -u --iso-8601=seconds) (kernel: $(uname -r))"

if [[ "$CHECK_ONLY" -eq 1 ]]; then
  if docker info >/dev/null 2>&1 && containers_healthy && health_endpoint_ok "$DOMAIN"; then
    echo "[post-boot-check] All 4 services are healthy and /health responded OK."
    exit 0
  else
    echo "[post-boot-check] One or more services or /health failed." >&2
    "${COMPOSE[@]}" ps -a 2>&1 || true
    exit 1
  fi
fi

if ! wait_until_healthy "$WAIT_SECONDS" "$DOMAIN"; then
  echo "[post-boot-check] Stack not healthy after ${WAIT_SECONDS}s; attempting docker compose up -d recovery..." >&2
  "${COMPOSE[@]}" up -d >/dev/null 2>&1 || true

  if ! wait_until_healthy 60 "$DOMAIN"; then
    status_report="$("${COMPOSE[@]}" ps -a --format 'table {{.Name}}\t{{.Status}}' 2>&1 || echo 'docker compose ps failed')"
    echo "[post-boot-check] Recovery failed." >&2
    printf '%s\n' "$status_report" >&2
    send_notification \
      "[Finance Manager] VPS boot health check FAILED" \
      "⚠ Finance Manager VPS boot health check FAILED
Host: $(hostname)
Kernel: $(uname -r)
Time: $(date -u '+%Y-%m-%d %H:%M UTC')

Docker services did not become healthy after reboot (even after automatic compose up -d recovery):
${status_report}" \
      1 || true
    exit 1
  fi
fi

echo "[post-boot-check] All services healthy and /health responded OK."

if [[ -f "$REBOOT_FLAG" ]]; then
  prev_kernel="$(grep -E '^previous_kernel=' "$REBOOT_FLAG" | cut -d= -f2- || true)"
  rm -f "$REBOOT_FLAG"
  kernel_line="Kernel: $(uname -r)"
  if [[ -n "$prev_kernel" && "$prev_kernel" != "$(uname -r)" ]]; then
    kernel_line="Kernel: ${prev_kernel} → $(uname -r)"
  fi
  send_notification \
    "[Finance Manager] VPS security reboot completed" \
    "✓ Finance Manager VPS security reboot completed
Host: $(hostname)
${kernel_line}
Time: $(date -u '+%Y-%m-%d %H:%M UTC')
Status: All 4 containers (postgres, server, client, nginx) and /health are healthy." \
    0 || true
fi
