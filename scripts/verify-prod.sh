#!/usr/bin/env bash
set -uo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Production Verification Script
# Checks host prerequisites, .env hygiene, R2 backups, DNS, containers, HTTPS,
# cron schedules, and Telegram update bot status.
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

PRE_SSL=0
SKIP_R2=0
SKIP_TELEGRAM=0
SKIP_CRON=0

usage() {
  cat <<'USAGE'
Usage: bash scripts/verify-prod.sh [--pre-ssl] [--skip-r2] [--skip-telegram] [--skip-cron]

Options:
  --pre-ssl        Check HTTP on localhost instead of HTTPS on $DOMAIN.
  --skip-r2        Skip rclone / R2 remote verification.
  --skip-telegram  Skip checking the Telegram update bot systemd service.
  --skip-cron      Skip checking managed cron entries.
  -h, --help       Show this help message.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --pre-ssl)
      PRE_SSL=1
      shift
      ;;
    --skip-r2)
      SKIP_R2=1
      shift
      ;;
    --skip-telegram)
      SKIP_TELEGRAM=1
      shift
      ;;
    --skip-cron)
      SKIP_CRON=1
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

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

pass() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf '  [PASS] %s\n' "$1"
}

warn() {
  WARN_COUNT=$((WARN_COUNT + 1))
  printf '  [WARN] %s\n' "$1"
}

fail() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf '  [FAIL] %s\n' "$1" >&2
}

echo "══════════════════════════════════════════════════════════════"
echo "  Finance Manager — Production Verification"
echo "══════════════════════════════════════════════════════════════"

# ── 1. Environment file ───────────────────────────────────────────────────────
echo ""
echo "1. Environment (.env)"
if [[ ! -f .env ]]; then
  fail ".env file not found in $PROJECT_DIR"
else
  pass ".env file exists"
  env_perms="$(stat -c '%a' .env 2>/dev/null || echo 'unknown')"
  if [[ "$env_perms" == "600" ]]; then
    pass ".env permissions are 600"
  else
    warn ".env permissions are $env_perms (recommended: chmod 600 .env)"
  fi

  set -a
  # shellcheck disable=SC1091
  source .env
  set +a

  required_vars=(DOMAIN POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB ADMIN_USERNAME ADMIN_PASSWORD)
  for var_name in "${required_vars[@]}"; do
    if [[ -n "${!var_name:-}" ]]; then
      pass "$var_name is set"
    else
      fail "$var_name is empty or unset"
    fi
  done

  check_placeholder() {
    local name="$1"
    local bad_value="$2"
    if [[ "${!name:-}" == "$bad_value" ]]; then
      fail "$name still has the example placeholder value"
    fi
  }

  check_placeholder DOMAIN "domain.com"
  check_placeholder CERTBOT_EMAIL "you@example.com"
  check_placeholder POSTGRES_PASSWORD "password"
  check_placeholder ADMIN_PASSWORD "password"
  check_placeholder AMANDA_PASSWORD "change-this-password"
  check_placeholder RESEND_API_KEY "re_xxxxxxxxxxxxxxxxxxxx"
  check_placeholder BACKUP_NOTIFY_EMAIL "you@gmail.com"
  check_placeholder BACKUP_FROM_EMAIL "backup@yourdomain.com"
fi

# ── 2. Host environment ───────────────────────────────────────────────────────
echo ""
echo "2. Host Environment"
SYSTEM_TIMEZONE="$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo unknown)"
case "$SYSTEM_TIMEZONE" in
  UTC|Etc/UTC)
    pass "Host timezone is $SYSTEM_TIMEZONE"
    ;;
  *)
    fail "Host timezone is '$SYSTEM_TIMEZONE' (expected UTC / Etc/UTC for managed cron jobs)"
    ;;
esac

if [[ -f /proc/swaps ]] && [[ "$(wc -l < /proc/swaps)" -gt 1 ]]; then
  pass "Swap is active"
else
  warn "No active swap detected (recommended on 1-2 GB RAM VPS tiers)"
fi

disk_pct="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
if [[ -n "$disk_pct" ]]; then
  if ((disk_pct >= 85)); then
    fail "Root filesystem usage is ${disk_pct}% (>= 85%)"
  elif ((disk_pct >= 75)); then
    warn "Root filesystem usage is ${disk_pct}% (consider docker image/builder prune)"
  else
    pass "Root filesystem usage is ${disk_pct}%"
  fi
fi

for cmd in docker python3 curl crontab; do
  if command -v "$cmd" >/dev/null 2>&1; then
    pass "Command available: $cmd"
  else
    fail "Missing required command: $cmd"
  fi
done

if docker compose version >/dev/null 2>&1; then
  pass "Docker Compose plugin is available"
else
  fail "Docker Compose plugin is missing or current user lacks Docker permissions"
fi

if [[ -f /etc/ssh/sshd_config.d/00-finance-manager.conf ]]; then
  pass "SSH hardening drop-in present (/etc/ssh/sshd_config.d/00-finance-manager.conf)"
else
  warn "SSH hardening drop-in missing (/etc/ssh/sshd_config.d/00-finance-manager.conf)"
fi

if systemctl is-active --quiet fail2ban 2>/dev/null; then
  pass "Fail2ban service is active"
else
  warn "Fail2ban service is not active"
fi

if [[ -f /etc/docker/daemon.json ]]; then
  pass "Docker daemon config present (/etc/docker/daemon.json)"
else
  warn "Docker daemon config missing (/etc/docker/daemon.json — run sudo bash scripts/tune-vps-performance.sh)"
fi

if [[ -f /etc/systemd/journald.conf.d/finance-manager.conf ]]; then
  pass "Journald size cap configured (/etc/systemd/journald.conf.d/finance-manager.conf)"
else
  warn "Journald size cap missing (run sudo bash scripts/tune-vps-performance.sh)"
fi

if [[ "$(sysctl -n net.ipv4.tcp_congestion_control 2>/dev/null || true)" == "bbr" ]]; then
  pass "TCP congestion control is BBR"
else
  warn "TCP congestion control is not BBR (run sudo bash scripts/tune-vps-performance.sh)"
fi

if [[ -f /proc/swaps ]] && grep -q '/dev/zram' /proc/swaps 2>/dev/null; then
  pass "zram compressed RAM swap is active"
else
  warn "zram swap is not active (run sudo bash scripts/tune-vps-performance.sh)"
fi

# ── 3. Backup storage (R2) ────────────────────────────────────────────────────
echo ""
echo "3. Backup Storage (rclone / R2)"
if [[ "$SKIP_R2" -eq 1 ]]; then
  warn "Skipped R2 verification (--skip-r2)"
else
  R2_REMOTE="${R2_REMOTE:-r2:general}"
  R2_REMOTE_NAME="${R2_REMOTE%%:*}:"
  if ! command -v rclone >/dev/null 2>&1; then
    fail "rclone is not installed"
  else
    rclone_cfg="$(rclone config file 2>/dev/null | tail -n 1 || true)"
    if [[ -z "$rclone_cfg" || ! -f "$rclone_cfg" ]]; then
      rclone_cfg="${HOME}/.config/rclone/rclone.conf"
    fi
    if [[ -f "$rclone_cfg" ]]; then
      rclone_perms="$(stat -c '%a' "$rclone_cfg" 2>/dev/null || echo 'unknown')"
      if [[ "$rclone_perms" == "600" ]]; then
        pass "rclone.conf permissions are 600"
      else
        warn "rclone.conf permissions are $rclone_perms (recommended: chmod 600 $rclone_cfg)"
      fi
    fi

    if ! rclone listremotes 2>/dev/null | grep -qx "$R2_REMOTE_NAME"; then
      fail "rclone remote '${R2_REMOTE_NAME%:}' is not configured"
    elif ! rclone lsd "$R2_REMOTE" >/dev/null 2>&1; then
      fail "rclone cannot access '$R2_REMOTE'"
    else
      pass "rclone can access $R2_REMOTE"
      latest_backup="$(rclone lsf --files-only "$R2_REMOTE" 2>/dev/null | grep -E '^finance_[0-9]{8}_[0-9]{6}\.sql\.gz(\.age)?$' | sort -r | head -n 1 || true)"
      if [[ -n "$latest_backup" ]]; then
        pass "Latest remote backup: $latest_backup"
      else
        warn "No finance_*.sql.gz backups found in $R2_REMOTE yet"
      fi
    fi
  fi
fi

# ── 4. DNS alignment ──────────────────────────────────────────────────────────
echo ""
echo "4. DNS & Network"
if [[ -n "${DOMAIN:-}" ]]; then
  if [[ "$DOMAIN" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    pass "DOMAIN is an IP address ($DOMAIN); skipping DNS lookup"
  else
    public_ip="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
    resolved_ips="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u || true)"
    if [[ -z "$resolved_ips" ]]; then
      warn "Could not resolve IPv4 DNS record for $DOMAIN"
    elif [[ -n "$public_ip" ]] && grep -qx "$public_ip" <<<"$resolved_ips"; then
      pass "DNS for $DOMAIN resolves to this VPS ($public_ip)"
    else
      warn "DNS for $DOMAIN resolves to [$(echo "$resolved_ips" | tr '\n' ' ' | sed 's/ $//')], while this VPS public IP is '${public_ip:-unknown}'"
    fi
  fi
fi

# ── 5. Docker services & database ─────────────────────────────────────────────
echo ""
echo "5. Containers, Nginx & Database"
COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)

for service in postgres server client nginx; do
  if "${COMPOSE[@]}" ps --status running --services 2>/dev/null | grep -qx "$service"; then
    pass "Service '$service' is running"
  else
    fail "Service '$service' is not running"
  fi
done

if "${COMPOSE[@]}" exec -T nginx nginx -t >/dev/null 2>&1; then
  pass "Nginx configuration is valid (nginx -t)"
else
  fail "Nginx configuration test failed (nginx -t)"
fi

if [[ -n "${POSTGRES_USER:-}" && -n "${POSTGRES_DB:-}" ]]; then
  if "${COMPOSE[@]}" exec -T postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
    pass "PostgreSQL accepts connections"
    migration_count="$("${COMPOSE[@]}" exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -t -A -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;" 2>/dev/null || true)"
    if [[ "$migration_count" =~ ^[0-9]+$ && "$migration_count" -gt 0 ]]; then
      pass "Prisma migrations table present ($migration_count applied)"
    else
      fail "Prisma migrations not applied or _prisma_migrations table missing"
    fi
  else
    fail "PostgreSQL is not ready"
  fi
fi

# ── 6. Health endpoint & TLS ──────────────────────────────────────────────────
echo ""
echo "6. Health Endpoint & TLS"
if [[ "$PRE_SSL" -eq 1 ]]; then
  if curl -fsS --max-time 10 "http://127.0.0.1/health" >/dev/null 2>&1; then
    pass "HTTP health check succeeded (http://127.0.0.1/health)"
  else
    fail "HTTP health check failed (http://127.0.0.1/health)"
  fi
elif [[ -n "${DOMAIN:-}" ]]; then
  if curl -fsS --max-time 10 "https://${DOMAIN}/health" >/dev/null 2>&1; then
    pass "HTTPS health check succeeded (https://${DOMAIN}/health)"
  elif [[ -f "$PROJECT_DIR/nginx/ssl/fullchain.pem" ]] && curl -fsSk --max-time 10 "https://${DOMAIN}/health" >/dev/null 2>&1; then
    warn "HTTPS health check succeeded only with self-signed certificate (https://${DOMAIN}/health)"
  else
    fail "HTTPS health check failed (https://${DOMAIN}/health)"
  fi

  le_cert="$PROJECT_DIR/certbot/conf/live/${DOMAIN}/fullchain.pem"
  if [[ -f "$le_cert" ]] && command -v openssl >/dev/null 2>&1; then
    cert_end="$(openssl x509 -enddate -noout -in "$le_cert" 2>/dev/null | cut -d= -f2 || true)"
    if [[ -n "$cert_end" ]]; then
      pass "Let's Encrypt certificate valid until: $cert_end"
    fi
  fi
fi

# ── 7. Cron & Telegram update bot ─────────────────────────────────────────────
echo ""
echo "7. Scheduled Jobs & Telegram Bot"
if [[ "$SKIP_CRON" -eq 1 ]]; then
  warn "Skipped cron verification (--skip-cron)"
else
  current_crontab="$(crontab -l 2>/dev/null || true)"
  for marker in \
    finance-manager-backup \
    finance-manager-price-targets \
    finance-manager-concursos \
    finance-manager-promotions \
    finance-manager-corporate-events \
    finance-manager-streaming \
    finance-manager-docker-updates \
    finance-manager-docker-prune; do
    if grep -qF "# $marker" <<<"$current_crontab"; then
      pass "Cron job installed: $marker"
    else
      warn "Cron job missing: $marker (run bash scripts/install-prod-test-schedule.sh)"
    fi
  done

  vps_test_cron_flag="$(printf '%s' "${ENABLE_VPS_TEST_CRON:-false}" | tr '[:upper:]' '[:lower:]')"
  if [[ "$vps_test_cron_flag" == "true" || "$vps_test_cron_flag" == "1" ]]; then
    if grep -qF "# finance-manager-prod-tests" <<<"$current_crontab"; then
      pass "Cron job installed: finance-manager-prod-tests"
    else
      warn "Cron job missing: finance-manager-prod-tests (run bash scripts/install-prod-test-schedule.sh)"
    fi
  else
    pass "Daily unit tests offloaded to GitHub Actions CI (ENABLE_VPS_TEST_CRON=false)"
  fi

  if [[ -f /etc/cron.d/finance-manager-os-updates ]]; then
    pass "Root cron installed: /etc/cron.d/finance-manager-os-updates"
  else
    warn "Root OS security update cron missing (run sudo bash scripts/install-os-security-updates.sh)"
  fi

  if systemctl is-enabled --quiet finance-manager-post-boot-check.service 2>/dev/null; then
    pass "systemd service finance-manager-post-boot-check is enabled"
  else
    warn "systemd service finance-manager-post-boot-check is not enabled (run sudo bash scripts/install-os-security-updates.sh)"
  fi

  if compgen -G "$PROJECT_DIR/certbot/conf/renewal/*.conf" >/dev/null; then
    if grep -qF "# finance-manager-ssl-renewal" <<<"$current_crontab"; then
      pass "Cron job installed: finance-manager-ssl-renewal"
    else
      warn "Let's Encrypt renewal config exists, but finance-manager-ssl-renewal cron is missing"
    fi
  fi
fi

if [[ "$SKIP_TELEGRAM" -eq 1 ]]; then
  warn "Skipped Telegram bot service check (--skip-telegram)"
else
  if systemctl is-active --quiet finance-manager-telegram-update-bot 2>/dev/null; then
    pass "systemd service finance-manager-telegram-update-bot is active"
  else
    fail "systemd service finance-manager-telegram-update-bot is not active"
  fi
fi

echo ""
echo "══════════════════════════════════════════════════════════════"
printf '  Summary: %d passed, %d warnings, %d failed\n' "$PASS_COUNT" "$WARN_COUNT" "$FAIL_COUNT"
echo "══════════════════════════════════════════════════════════════"

if ((FAIL_COUNT > 0)); then
  exit 1
fi
