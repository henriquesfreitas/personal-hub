#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Guided VPS Application Bootstrap
# Run as the non-root VPS user AFTER "sudo bash scripts/setup-vps.sh" and
# re-logging in so Docker group membership is active.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

MODE=""
SSL_MODE=""
SKIP_CUTOVER=0
ASSUME_YES=0

usage() {
  cat <<'USAGE'
Usage: bash scripts/bootstrap-vps.sh [options]

Options:
  --fresh                       Initialize a fresh empty database (seed users & catalog).
  --migrate                     Restore the latest database backup from R2 instead of seeding.
  --ssl <letsencrypt|selfsigned|skip>
                                Choose HTTPS setup mode (prompted if omitted).
  --skip-cutover                Do not install cron schedules or start the Telegram bot yet
                                (recommended when staging a new VPS while an old VPS is active).
  --yes                         Skip confirmation prompts where safe.
  -h, --help                    Show this help message.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --fresh)
      MODE="fresh"
      shift
      ;;
    --migrate)
      MODE="migrate"
      shift
      ;;
    --ssl)
      if (($# < 2)); then
        echo "ERROR: --ssl requires one of: letsencrypt, selfsigned, skip" >&2
        exit 2
      fi
      SSL_MODE="$2"
      shift 2
      ;;
    --skip-cutover)
      SKIP_CUTOVER=1
      shift
      ;;
    --yes)
      ASSUME_YES=1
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

if [[ -n "$SSL_MODE" && ! "$SSL_MODE" =~ ^(letsencrypt|selfsigned|skip)$ ]]; then
  echo "ERROR: Invalid --ssl value '$SSL_MODE'. Expected: letsencrypt, selfsigned, or skip." >&2
  exit 2
fi

if [[ "$EUID" -eq 0 ]]; then
  echo "ERROR: Run bootstrap-vps.sh as your regular VPS user (not root / sudo)." >&2
  exit 1
fi

cd "$PROJECT_DIR"

echo "══════════════════════════════════════════════════════════════"
echo "  Finance Manager — Guided VPS Bootstrap"
echo "══════════════════════════════════════════════════════════════"

# ── Step 1: Docker access & .env ──────────────────────────────────────────────
if ! docker info >/dev/null 2>&1; then
  echo "ERROR: Current user cannot access Docker. Log out and back in after setup-vps.sh." >&2
  exit 1
fi

if [[ ! -f .env ]]; then
  cp .env.production.example .env
  chmod 600 .env
  echo "Created .env from .env.production.example (permissions 600)."
  echo "Edit .env with your production credentials and re-run: bash scripts/bootstrap-vps.sh"
  exit 0
fi
chmod 600 .env

set -a
# shellcheck disable=SC1091
source .env
set +a

R2_REMOTE="${R2_REMOTE:-r2:general}"
R2_REMOTE_NAME="${R2_REMOTE%%:*}:"

# ── Step 2: Check rclone remote ───────────────────────────────────────────────
R2_READY=0
if command -v rclone >/dev/null 2>&1 \
  && rclone listremotes 2>/dev/null | grep -qx "$R2_REMOTE_NAME" \
  && rclone lsd "$R2_REMOTE" >/dev/null 2>&1; then
  R2_READY=1
  echo "✓ rclone remote '$R2_REMOTE' is accessible."
else
  echo "⚠ rclone remote '$R2_REMOTE' is not configured or not reachable."
  echo "  Configure it with 'rclone config' or copy ~/.config/rclone/rclone.conf from your secure backup."
fi

# ── Step 3: Choose fresh install vs R2 migration ──────────────────────────────
if [[ -z "$MODE" ]]; then
  echo ""
  echo "How should the PostgreSQL database be initialized?"
  echo "  1) Fresh install (run migrations and seed admin/Amanda/treasury catalog)"
  echo "  2) Migrate from existing VPS (restore latest backup from $R2_REMOTE)"
  read -r -p "Select [1/2]: " db_choice
  case "$db_choice" in
    1) MODE="fresh" ;;
    2) MODE="migrate" ;;
    *)
      echo "ERROR: Invalid selection." >&2
      exit 1
      ;;
  esac
fi

if [[ "$MODE" == "migrate" && "$R2_READY" -ne 1 ]]; then
  echo "ERROR: Cannot restore from $R2_REMOTE until rclone is configured." >&2
  exit 1
fi

echo ""
if [[ "$MODE" == "fresh" ]]; then
  echo "→ Deploying application (fresh seed, deferring cron until final step)..."
  /bin/bash "$SCRIPT_DIR/deploy.sh" --skip-cron
else
  echo "→ Deploying application containers (skipping seed before R2 restore)..."
  /bin/bash "$SCRIPT_DIR/deploy.sh" --skip-seed --skip-cron
  echo ""
  echo "→ Restoring latest database backup from $R2_REMOTE..."
  restore_args=(--latest)
  if [[ "$ASSUME_YES" -eq 1 ]]; then
    restore_args+=(--yes)
  fi
  /bin/bash "$SCRIPT_DIR/restore-db.sh" "${restore_args[@]}"
fi

# ── Step 4: HTTPS setup ───────────────────────────────────────────────────────
if [[ -z "$SSL_MODE" ]]; then
  echo ""
  echo "Configure HTTPS for DOMAIN='$DOMAIN':"
  echo "  1) Let's Encrypt (requires DNS A record already pointing to this VPS + ports 80/443 open)"
  echo "  2) Self-signed certificate (for IP-only deployments)"
  echo "  3) Skip for now (e.g. DNS has not been switched yet)"
  read -r -p "Select [1/2/3]: " ssl_choice
  case "$ssl_choice" in
    1) SSL_MODE="letsencrypt" ;;
    2) SSL_MODE="selfsigned" ;;
    3) SSL_MODE="skip" ;;
    *)
      echo "ERROR: Invalid selection." >&2
      exit 1
      ;;
  esac
fi

case "$SSL_MODE" in
  letsencrypt)
    /bin/bash "$SCRIPT_DIR/setup-ssl.sh"
    ;;
  selfsigned)
    /bin/bash "$SCRIPT_DIR/setup-ssl-selfsigned.sh"
    ;;
  skip)
    echo "→ Skipping SSL setup for now."
    ;;
esac

# ── Step 5: Cron schedules & Telegram bot cutover ─────────────────────────────
INSTALL_HOST_AUTOMATION=1
if [[ "$SKIP_CUTOVER" -eq 1 ]]; then
  INSTALL_HOST_AUTOMATION=0
elif [[ "$ASSUME_YES" -ne 1 ]]; then
  echo ""
  echo "Activate cron schedules and the Telegram update bot on this VPS now?"
  echo "  NOTE: If an old VPS is still running with the same TELEGRAM_BOT_TOKEN,"
  echo "  stop the old VPS's cron & Telegram service first to avoid 409 conflicts and duplicate alerts."
  read -r -p "Install cron schedules and Telegram bot now? [y/N]: " cutover_choice
  if [[ ! "$cutover_choice" =~ ^[Yy]$ ]]; then
    INSTALL_HOST_AUTOMATION=0
  fi
fi

verify_args=()
if [[ "$SSL_MODE" == "skip" ]]; then
  verify_args+=(--pre-ssl)
fi
if [[ "$R2_READY" -ne 1 ]]; then
  verify_args+=(--skip-r2)
fi

if [[ "$INSTALL_HOST_AUTOMATION" -eq 1 ]]; then
  prod_config_args=()
  if [[ "$R2_READY" -ne 1 ]]; then
    prod_config_args+=(--skip-r2-check)
  fi
  /bin/bash "$SCRIPT_DIR/setup-prod-config.sh" "${prod_config_args[@]}"
else
  echo "→ Deferring cron & Telegram bot cutover."
  echo "  When ready to switch traffic to this VPS, run: bash scripts/setup-prod-config.sh"
  verify_args+=(--skip-cron --skip-telegram)
fi

# ── Step 6: Verification ──────────────────────────────────────────────────────
echo ""
/bin/bash "$SCRIPT_DIR/verify-prod.sh" "${verify_args[@]}"
