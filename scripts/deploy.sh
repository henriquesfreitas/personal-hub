#!/usr/bin/env bash
set -euo pipefail

# ══════════════════════════════════════════════════════════════════════════════
# Finance Manager — Production Deployment Script
# Builds and starts containers, runs migrations, seeds users/catalog, and
# installs managed cron schedules.
#
# Options:
#   --local-build Build Docker images locally instead of pulling prebuilt GHCR images
#   --no-cache    Rebuild Docker images locally without layer cache
#   --skip-seed   Skip prisma/seed.ts (useful right before restore-db.sh)
#   --skip-cron   Skip installing cron schedules (useful when staging a new VPS)
# ══════════════════════════════════════════════════════════════════════════════

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

FORCE_LOCAL_BUILD=0
NO_CACHE=0
SKIP_SEED=0
SKIP_CRON=0

usage() {
  cat <<'USAGE'
Usage: bash scripts/deploy.sh [--local-build] [--no-cache] [--skip-seed] [--skip-cron]

Options:
  --local-build Build Docker images locally instead of pulling prebuilt GHCR images.
  --no-cache    Rebuild Docker images locally without layer cache.
  --skip-seed   Skip seeding admin/Amanda/treasury products (e.g. when restoring a backup).
  --skip-cron   Skip installing managed cron schedules (e.g. before VPS cutover).
  -h, --help    Show this help message.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --local-build)
      FORCE_LOCAL_BUILD=1
      shift
      ;;
    --no-cache)
      NO_CACHE=1
      shift
      ;;
    --skip-seed)
      SKIP_SEED=1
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

echo "══════════════════════════════════════════════════════════════"
echo "  Finance Manager — Deploy"
echo "══════════════════════════════════════════════════════════════"

if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found. Copy .env.production.example to .env and fill in values." >&2
  exit 1
fi
chmod 600 .env

set -a
# shellcheck disable=SC1091
source .env
set +a

required_vars=(DOMAIN POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB ADMIN_USERNAME ADMIN_PASSWORD)
missing_vars=()
for var_name in "${required_vars[@]}"; do
  if [[ -z "${!var_name:-}" ]]; then
    missing_vars+=("$var_name")
  fi
done

if ((${#missing_vars[@]} > 0)); then
  printf 'ERROR: Missing required variable(s) in .env: %s\n' "${missing_vars[*]}" >&2
  exit 1
fi

COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)
BUILD_LOG_FILE=""
trap 'rm -f "${BUILD_LOG_FILE:-}"' EXIT

# shellcheck source=lib-prebuilt-images.sh
source "$SCRIPT_DIR/lib-prebuilt-images.sh"

is_snapshot_extract_error() {
  local log_file="$1"
  grep -Eq 'failed to prepare extraction snapshot|parent snapshot sha256:[0-9a-f]+ does not exist' "$log_file"
}

compose_build_service() {
  local service="$1"
  local status=0
  local initial_args=(build)
  if [[ "$NO_CACHE" -eq 1 ]]; then
    initial_args=(build --pull --no-cache)
  fi
  BUILD_LOG_FILE="$(mktemp)"

  if "${COMPOSE[@]}" "${initial_args[@]}" "$service" 2>&1 | tee "$BUILD_LOG_FILE"; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
    return 0
  else
    status=$?
  fi

  if ! is_snapshot_extract_error "$BUILD_LOG_FILE"; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
    return "$status"
  fi

  echo "→ Detected Docker containerd snapshot extraction error building $service; retrying once..."
  sleep 2

  if "${COMPOSE[@]}" "${initial_args[@]}" "$service" 2>&1 | tee "$BUILD_LOG_FILE"; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
    return 0
  else
    status=$?
  fi

  if [[ "$NO_CACHE" -eq 1 ]] || ! is_snapshot_extract_error "$BUILD_LOG_FILE"; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
    return "$status"
  fi

  echo "→ Snapshot extraction error persisted for $service; retrying cleanly (--pull --no-cache)..."
  if "${COMPOSE[@]}" build --pull --no-cache "$service" 2>&1 | tee "$BUILD_LOG_FILE"; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
    return 0
  else
    status=$?
  fi

  rm -f "$BUILD_LOG_FILE"
  BUILD_LOG_FILE=""
  return "$status"
}

echo ""
echo "→ Domain: $DOMAIN"
echo "→ Preparing and starting containers..."
echo ""

IMAGE_SHA="$(resolve_prebuilt_image_sha)"
prepare_service_images "$IMAGE_SHA" server client

"${COMPOSE[@]}" up -d --wait

echo ""
echo "→ Waiting for PostgreSQL readiness..."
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

echo "→ Running database migrations..."
"${COMPOSE[@]}" exec -T server npx prisma migrate deploy

if [[ "$SKIP_SEED" -eq 0 ]]; then
  echo "→ Seeding treasury products and users..."
  seed_env_args=()
  if [[ -n "${AMANDA_PASSWORD:-}" ]]; then
    seed_env_args+=(-e AMANDA_PASSWORD)
  fi
  "${COMPOSE[@]}" exec -T "${seed_env_args[@]}" server npx tsx prisma/seed.ts
else
  echo "→ Skipping seed (--skip-seed)."
fi

if [[ "$SKIP_CRON" -eq 0 ]]; then
  echo "→ Installing production cron schedules..."
  /bin/bash "$SCRIPT_DIR/install-prod-test-schedule.sh"
else
  echo "→ Skipping cron installation (--skip-cron)."
fi

echo ""
echo "══════════════════════════════════════════════════════════════"
echo "  ✓ Deployment complete!"
echo "  → App: https://$DOMAIN"
echo "  → Health: https://$DOMAIN/health"
echo "══════════════════════════════════════════════════════════════"
