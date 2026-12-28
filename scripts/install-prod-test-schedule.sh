#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
SYSTEM_TIMEZONE="$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)"

# The production VPS uses Ubuntu's standard cron package, which schedules this
# user's jobs in the host timezone. Keep the host on UTC and use explicit UTC
# equivalents for the America/Sao_Paulo jobs (UTC-3).
case "$SYSTEM_TIMEZONE" in
  UTC|Etc/UTC) ;;
  *)
    printf 'ERROR: Expected the VPS timezone to be UTC, but found %s. Run "sudo timedatectl set-timezone UTC" before installing production schedules.\n' \
      "$SYSTEM_TIMEZONE" >&2
    exit 1
    ;;
esac

CURRENT_CRONTAB="$(crontab -l 2>/dev/null || true)"

# Replace only this project's known jobs and managed header so repeated runs
# stay clean and unrelated crontab entries are preserved.
UPDATED_CRONTAB="$(printf '%s\n' "$CURRENT_CRONTAB" \
  | grep -vE '^# Finance Manager production schedules$' \
  | grep -vE '(^|[[:space:]])# finance-manager-(backup|price-targets|concursos|promotions|corporate-events|streaming|prod-tests|ssl-renewal|docker-updates|docker-prune)([[:space:]]|$)' \
  | grep -vE 'scripts/(backup-db|check-price-targets|check-concursos|check-promotions|check-corporate-events|check-streaming|test-prod|renew-ssl|update-docker-images)\.sh' || true)"

# The previous installer left this timezone directive immediately before its
# managed test entry. Remove that legacy directive only when migrating it.
if grep -qF '# finance-manager-prod-tests' <<<"$CURRENT_CRONTAB"; then
  UPDATED_CRONTAB="$(printf '%s\n' "$UPDATED_CRONTAB" | grep -v '^CRON_TZ=America/Sao_Paulo$' || true)"
fi

# Strip trailing blank lines so re-running does not accumulate empty lines.
UPDATED_CRONTAB="$(printf '%s\n' "$UPDATED_CRONTAB" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')"

ENABLE_VPS_TEST_CRON="${ENABLE_VPS_TEST_CRON:-}"
if [[ -z "$ENABLE_VPS_TEST_CRON" && -f "$PROJECT_DIR/.env" ]]; then
  ENABLE_VPS_TEST_CRON="$(grep -E '^[[:space:]]*ENABLE_VPS_TEST_CRON=' "$PROJECT_DIR/.env" | tail -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" | tr -d '[:space:]' || true)"
fi
ENABLE_VPS_TEST_CRON="$(printf '%s' "${ENABLE_VPS_TEST_CRON:-false}" | tr '[:upper:]' '[:lower:]')"

{
  if [[ -n "$UPDATED_CRONTAB" ]]; then
    printf '%s\n\n' "$UPDATED_CRONTAB"
  fi
  printf '# Finance Manager production schedules\n'
  # Keep backups on the host's UTC clock. Run through Bash for mode independence.
  printf "0 */6 * * * cd '%s' && /bin/bash '%s/backup-db.sh' >> '%s/backup.log' 2>&1 # finance-manager-backup\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # America/Sao_Paulo is UTC-3: 11:00 becomes 14:00 UTC.
  printf "0 14 * * 1,4 cd '%s' && /bin/bash '%s/check-price-targets.sh' >> '%s/finance-target-alerts.log' 2>&1 # finance-manager-price-targets\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # America/Sao_Paulo is UTC-3: 09:00 Mon-Fri becomes 12:00 UTC Mon-Fri.
  printf "0 12 * * 1-5 cd '%s' && /bin/bash '%s/check-concursos.sh' >> '%s/finance-concursos.log' 2>&1 # finance-manager-concursos\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # America/Sao_Paulo is UTC-3: 09:15 daily becomes 12:15 UTC daily (staggered after concursos).
  printf "15 12 * * * cd '%s' && /bin/bash '%s/check-promotions.sh' >> '%s/finance-promotions.log' 2>&1 # finance-manager-promotions\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # America/Sao_Paulo is UTC-3: 09:30 daily becomes 12:30 UTC daily (right before B3 open, staggered after promotions).
  printf "30 12 * * * cd '%s' && /bin/bash '%s/check-corporate-events.sh' >> '%s/finance-corporate-events.log' 2>&1 # finance-manager-corporate-events\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # America/Sao_Paulo is UTC-3: 09:45 daily becomes 12:45 UTC daily (staggered after corporate events).
  printf "45 12 * * * cd '%s' && /bin/bash '%s/check-streaming.sh' >> '%s/finance-streaming.log' 2>&1 # finance-manager-streaming\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  if [[ "$ENABLE_VPS_TEST_CRON" == "true" || "$ENABLE_VPS_TEST_CRON" == "1" ]]; then
    # America/Sao_Paulo 03:15 becomes 06:15 UTC (staggered 15 minutes after the 06:00 UTC database backup).
    printf "15 6 * * * cd '%s' && /bin/bash '%s/test-prod.sh' scheduled >> '%s/prod-tests.log' 2>&1 # finance-manager-prod-tests\n" \
      "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  fi
  # Weekly safe refresh of base Docker images (postgres:16-alpine, nginx:alpine, certbot/certbot)
  # Sundays 04:00 UTC (01:00 America/Sao_Paulo), before Docker prune (04:30 UTC) and OS reboot window (05:00 UTC).
  printf "0 4 * * 0 cd '%s' && /bin/bash '%s/update-docker-images.sh' >> '%s/docker-updates.log' 2>&1 # finance-manager-docker-updates\n" \
    "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  # Weekly cleanup of dangling images and old build cache (Sundays 04:30 UTC / 01:30 America/Sao_Paulo).
  printf "30 4 * * 0 docker image prune -f >> '%s/docker-prune.log' 2>&1 && docker builder prune -f --keep-storage=3GB >> '%s/docker-prune.log' 2>&1 # finance-manager-docker-prune\n" \
    "$PROJECT_DIR" "$PROJECT_DIR"
  if compgen -G "$PROJECT_DIR/certbot/conf/renewal/*.conf" >/dev/null; then
    # America/Sao_Paulo 04:00 becomes 07:00 UTC.
    printf "0 7 * * * cd '%s' && /bin/bash '%s/renew-ssl.sh' >> '%s/ssl-renewal.log' 2>&1 # finance-manager-ssl-renewal\n" \
      "$PROJECT_DIR" "$SCRIPT_DIR" "$PROJECT_DIR"
  fi
} | crontab -

if [[ "$ENABLE_VPS_TEST_CRON" == "true" || "$ENABLE_VPS_TEST_CRON" == "1" ]]; then
  echo "Installed backup (every 6 hours in UTC), price-target alerts (14:00 Mon/Thu UTC / 11:00 America/Sao_Paulo), concursos search (12:00 Mon-Fri UTC / 09:00 America/Sao_Paulo), promotions alerts (12:15 UTC / 09:15 America/Sao_Paulo daily), corporate events monitor (12:30 UTC / 09:30 America/Sao_Paulo daily), streaming catalog sync (12:45 UTC / 09:45 America/Sao_Paulo daily), production tests (06:15 UTC / 03:15 America/Sao_Paulo daily), weekly base Docker image refresh (04:00 Sun UTC / 01:00 America/Sao_Paulo), and weekly Docker cleanup (04:30 Sun UTC / 01:30 America/Sao_Paulo)."
else
  echo "Installed backup (every 6 hours in UTC), price-target alerts (14:00 Mon/Thu UTC / 11:00 America/Sao_Paulo), concursos search (12:00 Mon-Fri UTC / 09:00 America/Sao_Paulo), promotions alerts (12:15 UTC / 09:15 America/Sao_Paulo daily), corporate events monitor (12:30 UTC / 09:30 America/Sao_Paulo daily), streaming catalog sync (12:45 UTC / 09:45 America/Sao_Paulo daily), weekly base Docker image refresh (04:00 Sun UTC / 01:00 America/Sao_Paulo), and weekly Docker cleanup (04:30 Sun UTC / 01:30 America/Sao_Paulo). Daily VPS test cron skipped (tests run in GitHub Actions CI; set ENABLE_VPS_TEST_CRON=true in .env to re-enable)."
fi
if compgen -G "$PROJECT_DIR/certbot/conf/renewal/*.conf" >/dev/null; then
  echo "Installed daily Let's Encrypt renewal check at 07:00 UTC / 04:00 America/Sao_Paulo."
fi
