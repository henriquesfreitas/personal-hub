#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

SKIP_CRON=0
SKIP_TELEGRAM=0
SKIP_R2_CHECK=0

usage() {
  cat <<'USAGE'
Usage: bash scripts/setup-prod-config.sh [--skip-cron] [--skip-telegram] [--skip-r2-check]

Options:
  --skip-cron      Do not install or update managed cron schedules.
  --skip-telegram  Do not install or start the Telegram update bot systemd service
                   (useful when staging a new VPS before stopping the old VPS).
  --skip-r2-check  Skip validating the rclone R2 remote and bucket.
  -h, --help       Show this help message.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --skip-cron)
      SKIP_CRON=1
      shift
      ;;
    --skip-telegram)
      SKIP_TELEGRAM=1
      shift
      ;;
    --skip-r2-check)
      SKIP_R2_CHECK=1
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

cd "$PROJECT_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: .env not found. Copy .env.production.example to .env and configure it first." >&2
  exit 1
fi
chmod 600 .env

set -a
# shellcheck disable=SC1091
source .env
set +a

R2_REMOTE="${R2_REMOTE:-r2:general}"
R2_REMOTE_NAME="${R2_REMOTE%%:*}:"

required_commands=(docker python3)
if [[ "$SKIP_CRON" -eq 0 ]]; then
  required_commands+=(crontab)
fi
if [[ "$SKIP_R2_CHECK" -eq 0 ]]; then
  required_commands+=(rclone)
fi

for command_name in "${required_commands[@]}"; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "ERROR: Required command not found: $command_name" >&2
    exit 1
  fi
done

if [[ "$SKIP_R2_CHECK" -eq 0 ]]; then
  if ! rclone listremotes | grep -qx "$R2_REMOTE_NAME"; then
    echo "ERROR: Configure an rclone remote named '${R2_REMOTE_NAME%:}' before setting up production schedules." >&2
    exit 1
  fi

  if ! rclone lsd "$R2_REMOTE" >/dev/null 2>&1; then
    echo "ERROR: The configured rclone remote cannot access '$R2_REMOTE' used by backup-db.sh." >&2
    exit 1
  fi
fi

if [[ "$SKIP_CRON" -eq 0 ]]; then
  required_job_settings=(POSTGRES_USER POSTGRES_DB BACKUP_NOTIFY_EMAIL BACKUP_FROM_EMAIL RESEND_API_KEY)
  missing_job_settings=()
  for setting in "${required_job_settings[@]}"; do
    if [[ -z "${!setting:-}" ]]; then
      missing_job_settings+=("$setting")
    fi
  done

  if ((${#missing_job_settings[@]} > 0)); then
    printf 'ERROR: Set these values in .env before installing production schedules: %s\n' \
      "${missing_job_settings[*]}" >&2
    exit 1
  fi
fi

if [[ "$SKIP_TELEGRAM" -eq 0 ]]; then
  required_telegram_settings=(TELEGRAM_BOT_TOKEN TELEGRAM_CHAT_ID TELEGRAM_ALLOWED_USER_ID)
  missing_telegram_settings=()
  for setting in "${required_telegram_settings[@]}"; do
    if [[ -z "${!setting:-}" ]]; then
      missing_telegram_settings+=("$setting")
    fi
  done

  if ((${#missing_telegram_settings[@]} > 0)); then
    printf 'ERROR: Set these values in .env before installing the Telegram update service: %s\n' \
      "${missing_telegram_settings[*]}" >&2
    exit 1
  fi
fi

if [[ "$SKIP_CRON" -eq 0 ]]; then
  /bin/bash "$SCRIPT_DIR/install-prod-test-schedule.sh"
else
  echo "Skipping managed cron installation (--skip-cron)."
fi

if [[ "$SKIP_TELEGRAM" -eq 0 ]]; then
  /bin/bash "$SCRIPT_DIR/install-telegram-update-bot.sh"
else
  echo "Skipping Telegram update bot installation (--skip-telegram)."
fi

echo "Production host configuration step finished."
if [[ "$SKIP_CRON" -eq 0 ]]; then
  echo "Verify cron with: crontab -l"
fi
if [[ "$SKIP_TELEGRAM" -eq 0 ]]; then
  echo "Telegram service: sudo systemctl status finance-manager-telegram-update-bot"
fi
