#!/usr/bin/env bash
set -uo pipefail
umask 077

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Automated OS Security Updates & Scheduled Reboot
#
# Runs daily via /etc/cron.d/finance-manager-os-updates at 05:00 UTC
# (02:00 America/Sao_Paulo):
#   1. Runs Ubuntu's unattended-upgrade (security-only origins).
#   2. Reports any apt/unattended-upgrade failure to Telegram (Resend fallback).
#   3. Reboots ONLY when /var/run/reboot-required exists and no backup/update
#      lock is active, leaving a marker so post-boot-check.sh verifies Docker
#      recovery after startup.
#
# Options:
#   --dry-run   Check configuration, disk space, and reboot-required status
#               without modifying packages or rebooting.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="${ENV_FILE:-$PROJECT_DIR/.env}"
LOCK_FILE="/run/finance-manager-os-update.lock"
STATE_DIR="/var/lib/finance-manager"
REBOOT_FLAG="$STATE_DIR/scheduled-reboot.flag"
MAX_DISK_PCT="${OS_UPDATE_MAX_DISK_PCT:-90}"
DRY_RUN=0

case "${1:-}" in
  "") ;;
  --dry-run) DRY_RUN=1 ;;
  -h|--help)
    echo "Usage: sudo bash scripts/os-security-update.sh [--dry-run]"
    exit 0
    ;;
  *)
    echo "ERROR: Unknown option: $1" >&2
    exit 2
    ;;
esac

if [[ "$DRY_RUN" -eq 0 && "$EUID" -ne 0 ]]; then
  echo "ERROR: os-security-update.sh must be run as root." >&2
  exit 1
fi

# Prevent overlapping runs.
if [[ "$DRY_RUN" -eq 0 ]] && command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "[os-security-update] Another run is already in progress; skipping."
    exit 0
  fi
fi

# Safely notify via Telegram (with Resend email fallback) by parsing only the
# required notification keys from .env in Python — never sourcing .env as root.
notify_error() {
  local title="$1"
  local details="$2"
  echo "[os-security-update] ERROR: $title" >&2
  if [[ -n "$details" ]]; then
    printf '%s\n' "$details" >&2
  fi

  if [[ ! -f "$ENV_FILE" ]]; then
    echo "[os-security-update] Notification skipped: $ENV_FILE not found." >&2
    return 1
  fi

  ENV_FILE="$ENV_FILE" NOTIFY_TITLE="$title" NOTIFY_DETAILS="$details" python3 - <<'PY'
import html
import json
import os
import re
import socket
import urllib.error
import urllib.request
from datetime import datetime, timezone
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
title = os.environ["NOTIFY_TITLE"]
details = os.environ["NOTIFY_DETAILS"][-2500:]
host = socket.gethostname()
now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

text = f"⚠ Finance Manager VPS — {title}\nHost: {host}\nTime: {now_utc}"
if details:
    text += f"\n\nDetails:\n{details}"

telegram_ok = False
token = cfg.get("TELEGRAM_BOT_TOKEN", "")
chat_id = cfg.get("TELEGRAM_CHAT_ID", "")
if token and chat_id:
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=json.dumps({"chat_id": chat_id, "text": text[:4000]}).encode("utf-8"),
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
    print("[os-security-update] Failure alert sent to Telegram.")
    raise SystemExit(0)

resend_key = cfg.get("RESEND_API_KEY", "")
to_email = cfg.get("BACKUP_NOTIFY_EMAIL", "")
from_email = cfg.get("BACKUP_FROM_EMAIL", "")
if resend_key and to_email and from_email:
    html_body = (
        f"<h2>Finance Manager VPS — {html.escape(title)}</h2>"
        f"<p><strong>Host:</strong> {html.escape(host)}<br>"
        f"<strong>Time:</strong> {html.escape(now_utc)}</p>"
        f"<pre>{html.escape(details)}</pre>"
    )
    req = urllib.request.Request(
        "https://api.resend.com/emails",
        data=json.dumps({
            "from": f"Finance Manager <{from_email}>",
            "to": [to_email],
            "subject": f"[Finance Manager] VPS {title}",
            "html": html_body,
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
                print("[os-security-update] Telegram unavailable; failure alert sent via Resend.")
                raise SystemExit(0)
    except (urllib.error.URLError, TimeoutError, OSError):
        pass

print("[os-security-update] Failed to deliver alert via Telegram and Resend.", file=__import__("sys").stderr)
raise SystemExit(1)
PY
}

echo "[os-security-update] Starting at $(date -u --iso-8601=seconds) (dry_run=$DRY_RUN)"

# Guard against running dpkg/initramfs updates on a nearly full disk.
disk_pct="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
if [[ -n "$disk_pct" && "$disk_pct" -ge "$MAX_DISK_PCT" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[os-security-update] [DRY-RUN] Root disk usage is ${disk_pct}% (>= ${MAX_DISK_PCT}%)."
    exit 1
  fi
  notify_error "OS security update skipped (disk ${disk_pct}% full)" \
    "Root filesystem usage is ${disk_pct}% (limit ${MAX_DISK_PCT}%). Skipping unattended-upgrade to avoid a partial dpkg/initramfs failure. Free space with docker builder/image prune or journalctl --vacuum-size."
  exit 1
fi

if ! command -v unattended-upgrade >/dev/null 2>&1; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[os-security-update] [DRY-RUN] unattended-upgrade is not installed."
    exit 1
  fi
  notify_error "OS security update failed (unattended-upgrade missing)" \
    "The unattended-upgrade binary is not installed on this host."
  exit 1
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[os-security-update] [DRY-RUN] Root disk usage: ${disk_pct}% (limit ${MAX_DISK_PCT}%)"
  echo "[os-security-update] [DRY-RUN] Kernel: $(uname -r)"
  if [[ -f /var/run/reboot-required ]]; then
    echo "[os-security-update] [DRY-RUN] Reboot currently required:"
    cat /var/run/reboot-required.pkgs 2>/dev/null || cat /var/run/reboot-required
  else
    echo "[os-security-update] [DRY-RUN] No reboot currently required."
  fi
  echo "[os-security-update] [DRY-RUN] Checking unattended-upgrade --dry-run:"
  unattended-upgrade --dry-run --debug 2>&1 | grep -E "Allowed origins|Initial blacklist|pkgs that look like they should be upgraded|Packages that will be upgraded|No packages found" | head -n 15 || true
  exit 0
fi

OUTPUT_FILE="$(mktemp)"
trap 'rm -f "$OUTPUT_FILE"' EXIT

export DEBIAN_FRONTEND=noninteractive

echo "[os-security-update] Refreshing APT package lists..."
if ! apt-get update -qq >"$OUTPUT_FILE" 2>&1; then
  err_tail="$(tail -n 60 "$OUTPUT_FILE")"
  notify_error "OS security update failed during apt-get update" "$err_tail"
  exit 1
fi

echo "[os-security-update] Running unattended-upgrade (security-only)..."
if ! unattended-upgrade -v >"$OUTPUT_FILE" 2>&1; then
  cat "$OUTPUT_FILE"
  err_tail="$(tail -n 60 "$OUTPUT_FILE")"
  notify_error "OS security update failed during unattended-upgrade" "$err_tail"
  exit 1
fi
cat "$OUTPUT_FILE"

# Check if dpkg was left in a broken state.
if ! dpkg --audit >"$OUTPUT_FILE" 2>&1 || [[ -s "$OUTPUT_FILE" ]]; then
  err_tail="$(cat "$OUTPUT_FILE")"
  notify_error "OS security update detected interrupted dpkg state" "$err_tail"
  exit 1
fi

if [[ ! -f /var/run/reboot-required ]]; then
  echo "[os-security-update] No reboot required. Done at $(date -u --iso-8601=seconds)."
  exit 0
fi

echo "[os-security-update] /var/run/reboot-required detected; preparing scheduled reboot..."

# Wait briefly if a backup, Docker base image update, or active deploy is running
# so we never reboot mid-dump or mid-rollout.
wait_for_lock() {
  local path="$1"
  local label="$2"
  local wait_secs="${OS_UPDATE_LOCK_WAIT_SECONDS:-300}"
  if [[ ! -f "$path" || -L "$path" ]] || ! command -v flock >/dev/null 2>&1; then
    return 0
  fi

  local lock_err=""
  local lock_rc=0
  # Open the existing lock file read-only (O_RDONLY, no O_CREAT) on fd 8 so
  # Linux fs.protected_regular=2 never rejects root inspecting a non-root lock
  # file in a sticky directory like /tmp (unlike `flock "$path"`, which passes
  # O_CREAT). Use -E 75 to distinguish genuine lock contention from I/O errors.
  lock_err="$({ flock -s -w "$wait_secs" -E 75 8; } 2>&1 8<"$path")" || lock_rc=$?

  if [[ "$lock_rc" -eq 0 ]]; then
    return 0
  fi
  if [[ ! -e "$path" ]]; then
    return 0
  fi
  if [[ "$lock_rc" -eq 75 ]]; then
    notify_error "Scheduled reboot deferred ($label still running)" \
      "Timed out waiting ${wait_secs}s for $label ($path) to finish. Will retry on the next 02:00 BRT window."
    exit 1
  fi

  notify_error "Scheduled reboot deferred ($label lock check error)" \
    "Unexpected error (exit $lock_rc) checking $label lock ($path): ${lock_err:-no stderr output}. Will retry on the next 02:00 BRT window."
  exit 1
}

wait_for_lock "$PROJECT_DIR/backups/.backup.lock" "database backup"
wait_for_lock "$PROJECT_DIR/.docker-update.lock" "Docker image update"
wait_for_lock "/tmp/finance-manager-docker-update.lock" "Docker image update"

if command -v pgrep >/dev/null 2>&1; then
  wait_elapsed=0
  while pgrep -f "(update-prod|test-prod|deploy)\.sh" >/dev/null 2>&1; do
    if ((wait_elapsed >= 300)); then
      notify_error "Scheduled reboot deferred (deployment/test still running)" \
        "Timed out waiting 5 minutes for an active deployment or test script to finish. Will retry on the next 02:00 BRT window."
      exit 1
    fi
    sleep 10
    wait_elapsed=$((wait_elapsed + 10))
  done
fi

# Make sure Docker and containerd are enabled to start automatically on boot.
if command -v systemctl >/dev/null 2>&1; then
  systemctl is-enabled --quiet containerd 2>/dev/null || systemctl enable containerd >/dev/null 2>&1 || true
  systemctl is-enabled --quiet docker 2>/dev/null || systemctl enable docker >/dev/null 2>&1 || true
fi

install -d -m 0700 "$STATE_DIR"
{
  printf 'scheduled_at=%s\n' "$(date -u --iso-8601=seconds)"
  printf 'previous_kernel=%s\n' "$(uname -r)"
  if [[ -f /var/run/reboot-required.pkgs ]]; then
    printf 'packages=%s\n' "$(tr '\n' ',' < /var/run/reboot-required.pkgs | sed 's/,$//')"
  fi
} >"$REBOOT_FLAG"

echo "[os-security-update] Rebooting host now at $(date -u --iso-8601=seconds)..."
sync
/sbin/reboot
