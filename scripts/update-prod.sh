#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
MODE=""
FORCE_LOCAL_BUILD=0

usage() {
  cat <<'USAGE'
Usage: bash scripts/update-prod.sh [--local-build] <auto|pull|restart|test|frontend|backend|both|both-migrate>

Modes:
  auto         Pull master, inspect changed files since the last deployed commit,
               and run only the required image pulls/builds, migrations, reloads, or updates.
  pull          Pull master only; do not build or restart containers.
  restart       Restart all production Compose services without pulling or building.
  test          Build and run the isolated production test suite; do not deploy.
  frontend     Pull master, then pull/rebuild and start the client.
  backend      Pull master, then pull/rebuild and start the server.
  both         Pull master, then pull/rebuild and start the server and client.
  both-migrate Pull master, pull/build both images, apply Prisma migrations,
               then start the server and client.

Options:
  --local-build Skip prebuilt GHCR images and compile Docker images locally on the VPS.
USAGE
}

while (($# > 0)); do
  case "$1" in
    --local-build)
      FORCE_LOCAL_BUILD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    auto|pull|restart|test|frontend|backend|both|both-migrate)
      if [[ -n "$MODE" ]]; then
        usage >&2
        exit 2
      fi
      MODE="$1"
      shift
      ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  usage >&2
  exit 2
fi

cd "$PROJECT_DIR"

if [[ "$MODE" != "pull" && ! -f .env ]]; then
  echo "ERROR: .env file not found in $PROJECT_DIR." >&2
  exit 1
fi

COMPOSE=(docker compose --env-file .env -f docker-compose.prod.yml)

# shellcheck source=lib-prebuilt-images.sh
source "$SCRIPT_DIR/lib-prebuilt-images.sh"
if [[ -f .env ]]; then
  load_prebuilt_env_defaults .env
fi

report_step() {
  printf 'BOT_STEP:%s\n' "$1"
}

NGINX_DEFAULT_CONF="nginx/conf.d/default.conf"
SAVED_NGINX_CONF=""
BUILD_LOG_FILE=""

restore_nginx_conf() {
  if [[ -n "$SAVED_NGINX_CONF" && -f "$SAVED_NGINX_CONF" ]]; then
    mkdir -p "$(dirname "$NGINX_DEFAULT_CONF")"
    cp "$SAVED_NGINX_CONF" "$NGINX_DEFAULT_CONF"
    chmod 644 "$NGINX_DEFAULT_CONF"
    rm -f "$SAVED_NGINX_CONF"
    SAVED_NGINX_CONF=""
  fi
}

cleanup() {
  restore_nginx_conf
  if [[ -n "$BUILD_LOG_FILE" ]]; then
    rm -f "$BUILD_LOG_FILE"
    BUILD_LOG_FILE=""
  fi
}

is_snapshot_extract_error() {
  local log_file="$1"
  grep -Eq 'failed to prepare extraction snapshot|parent snapshot sha256:[0-9a-f]+ does not exist' "$log_file"
}

compose_build_service() {
  local service="$1"
  local status=0
  BUILD_LOG_FILE="$(mktemp)"

  if "${COMPOSE[@]}" build "$service" 2>&1 | tee "$BUILD_LOG_FILE"; then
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

  # Docker 29+ containerd image store can hit a transient unpack/GC race
  # (moby/buildkit#6521) where a parent snapshot disappears during export.
  echo "→ Detected Docker containerd snapshot extraction error building $service; retrying once..."
  sleep 2

  if "${COMPOSE[@]}" build "$service" 2>&1 | tee "$BUILD_LOG_FILE"; then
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

compose_build_services() {
  local service
  # Build sequentially to avoid parallel containerd snapshotter races on the
  # shared Node base image and npm cache mount.
  for service in "$@"; do
    compose_build_service "$service"
  done
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$MODE" == "restart" ]]; then
  report_step restart
  echo "→ Restarting all production Compose services..."
  "${COMPOSE[@]}" restart
  echo "✓ Production Compose services restarted successfully."
  exit 0
fi

if [[ "$MODE" == "test" ]]; then
  /bin/bash "$SCRIPT_DIR/test-prod.sh" telegram
  exit $?
fi

CURRENT_BRANCH="$(git branch --show-current)"
if [[ "$CURRENT_BRANCH" != "master" ]]; then
  echo "ERROR: Expected the master branch, but found '${CURRENT_BRANCH:-detached HEAD}'." >&2
  exit 1
fi

BASE_SHA=""
if [[ "$MODE" == "auto" ]]; then
  if [[ -n "${AUTO_DEPLOY_FROM_SHA:-}" ]] && git cat-file -e "${AUTO_DEPLOY_FROM_SHA}^{commit}" 2>/dev/null; then
    BASE_SHA="$(git rev-parse "${AUTO_DEPLOY_FROM_SHA}^{commit}")"
  else
    BASE_SHA="$(git rev-parse HEAD)"
  fi
fi

report_step pull
echo "→ Pulling latest changes from origin/master..."
# Production SSL scripts (setup-ssl.sh / setup-ssl-selfsigned.sh) overwrite the
# tracked nginx/conf.d/default.conf with the host's HTTPS config. Preserve any
# unstaged local Nginx config across the pull so upstream changes to the default
# template never block git pull --ff-only.
if [[ -f "$NGINX_DEFAULT_CONF" ]] \
  && ! git diff --quiet -- "$NGINX_DEFAULT_CONF" \
  && git diff --cached --quiet -- "$NGINX_DEFAULT_CONF"; then
  tmp_nginx_conf="$(mktemp)"
  if cp "$NGINX_DEFAULT_CONF" "$tmp_nginx_conf"; then
    SAVED_NGINX_CONF="$tmp_nginx_conf"
    git checkout -- "$NGINX_DEFAULT_CONF"
  else
    rm -f "$tmp_nginx_conf"
    exit 1
  fi
fi

git pull --ff-only origin master
restore_nginx_conf

if [[ "$MODE" == "pull" ]]; then
  echo "✓ Git pull completed successfully. Containers were not changed."
  exit 0
fi

case "$MODE" in
  auto)
    NEW_SHA="$(git rev-parse HEAD)"
    printf 'BOT_TARGET_SHA:%s\n' "$NEW_SHA"

    if [[ "$BASE_SHA" == "$NEW_SHA" ]]; then
      printf 'BOT_PLAN:none\n'
      printf 'BOT_NEEDS_TESTS:0\n'
      printf 'BOT_RESTART_BOT:0\n'
      printf 'BOT_DEPLOYED_SHA:%s\n' "$NEW_SHA"
      echo "✓ Already up to date at $NEW_SHA. No changes to deploy."
      exit 0
    fi

    CHANGED_FILES="$(git diff --name-only "$BASE_SHA" "$NEW_SHA")"

    needs_client=0
    needs_server=0
    needs_migrate=0
    needs_compose_up=0
    needs_nginx_reload=0
    needs_cron=0
    needs_bot_restart=0
    needs_tests=0

    while IFS= read -r changed_file; do
      if [[ -z "$changed_file" ]]; then
        continue
      fi
      case "$changed_file" in
        server/prisma/migrations/*)
          needs_migrate=1
          needs_server=1
          needs_tests=1
          ;;
        server/src/__tests__/*|server/*.test.*|server/*.spec.*|server/vitest.config.ts)
          needs_tests=1
          ;;
        server/eslint.config.mjs|server/.prettierrc)
          ;;
        server/*)
          needs_server=1
          needs_tests=1
          ;;
        client/e2e/*|client/playwright*.config.ts|client/eslint.config.mjs|client/.prettierrc)
          ;;
        client/src/__tests__/*|client/*.test.*|client/*.spec.*|client/vitest.config.ts)
          needs_tests=1
          ;;
        client/*)
          needs_client=1
          needs_tests=1
          ;;
        Dockerfile.test|package.json|.dockerignore|scripts/test-prod.sh)
          needs_tests=1
          ;;
        docker-compose.prod.yml)
          needs_compose_up=1
          ;;
        nginx/*|scripts/setup-ssl.sh|scripts/setup-ssl-selfsigned.sh)
          needs_nginx_reload=1
          ;;
        scripts/install-prod-test-schedule.sh)
          needs_cron=1
          ;;
        scripts/telegram-update-bot.py)
          needs_bot_restart=1
          ;;
      esac
    done <<< "$CHANGED_FILES"

    if [[ -f nginx/conf.d/default.conf ]] && (
      grep -Eq 'location[[:space:]]+=[[:space:]]+/news/feed[[:space:]]*\{' nginx/conf.d/default.conf ||
      (grep -Eq 'location[[:space:]]+~[[:space:]]+\^/news/feed\(/\|\$\)[[:space:]]*\{' nginx/conf.d/default.conf && ! grep -Eq 'limit_req[[:space:]]+zone=news_feed\b' nginx/conf.d/default.conf)
    ); then
      needs_nginx_reload=1
    fi

    plan_items=()
    use_prebuilt_plan=0
    if [[ "$needs_server" -eq 1 && "$needs_client" -eq 1 ]]; then
      if can_use_prebuilt_for_services server client; then
        use_prebuilt_plan=1
        plan_items+=("pull server & client")
      else
        plan_items+=("build server & client")
      fi
    elif [[ "$needs_server" -eq 1 ]]; then
      if can_use_prebuilt_for_services server; then
        use_prebuilt_plan=1
        plan_items+=("pull server")
      else
        plan_items+=("build server")
      fi
    elif [[ "$needs_client" -eq 1 ]]; then
      if can_use_prebuilt_for_services client; then
        use_prebuilt_plan=1
        plan_items+=("pull client")
      else
        plan_items+=("build client")
      fi
    fi
    if [[ "$needs_migrate" -eq 1 ]]; then
      plan_items+=("apply Prisma migrations")
    fi
    if [[ "$needs_compose_up" -eq 1 ]]; then
      plan_items+=("update Compose services")
    elif [[ "$needs_server" -eq 1 && "$needs_client" -eq 1 ]]; then
      plan_items+=("restart server & client")
    elif [[ "$needs_server" -eq 1 ]]; then
      plan_items+=("restart server")
    elif [[ "$needs_client" -eq 1 ]]; then
      plan_items+=("restart client")
    fi
    if [[ "$needs_nginx_reload" -eq 1 ]]; then
      plan_items+=("reload Nginx")
    fi
    if [[ "$needs_cron" -eq 1 ]]; then
      plan_items+=("update cron schedules")
    fi
    if [[ "$needs_tests" -eq 1 && "${AUTO_DEPLOY_RUN_TESTS:-false}" == "true" ]]; then
      plan_items+=("run tests after deploy")
    fi
    if [[ "$needs_bot_restart" -eq 1 ]]; then
      plan_items+=("restart Telegram bot")
    fi

    if ((${#plan_items[@]} == 0)); then
      printf 'BOT_PLAN:none\n'
    else
      plan_summary=""
      for item in "${plan_items[@]}"; do
        if [[ -n "$plan_summary" ]]; then
          plan_summary+=", "
        fi
        plan_summary+="$item"
      done
      printf 'BOT_PLAN:%s\n' "$plan_summary"
    fi
    printf 'BOT_NEEDS_TESTS:%d\n' "$needs_tests"
    printf 'BOT_RESTART_BOT:%d\n' "$needs_bot_restart"

    if [[ "$needs_server" -eq 1 || "$needs_client" -eq 1 ]]; then
      IMAGE_SHA="$(resolve_prebuilt_image_sha)"
    fi

    if [[ "$needs_server" -eq 1 && "$needs_client" -eq 1 ]]; then
      if [[ "$use_prebuilt_plan" -eq 1 ]]; then
        report_step pull_both
        echo "→ Pulling prebuilt server and client images (${IMAGE_SHA:0:7})..."
      else
        report_step build_both
        echo "→ Building the server and client images..."
      fi
      prepare_service_images "$IMAGE_SHA" server client
    elif [[ "$needs_server" -eq 1 ]]; then
      if [[ "$use_prebuilt_plan" -eq 1 ]]; then
        report_step pull_server
        echo "→ Pulling prebuilt server image (${IMAGE_SHA:0:7})..."
      else
        report_step build_server
        echo "→ Building the server image..."
      fi
      prepare_service_images "$IMAGE_SHA" server
    elif [[ "$needs_client" -eq 1 ]]; then
      if [[ "$use_prebuilt_plan" -eq 1 ]]; then
        report_step pull_client
        echo "→ Pulling prebuilt client image (${IMAGE_SHA:0:7})..."
      else
        report_step build_client
        echo "→ Building the client image..."
      fi
      prepare_service_images "$IMAGE_SHA" client
    fi

    if [[ "$needs_migrate" -eq 1 ]]; then
      report_step migrate
      echo "→ Applying database migrations..."
      "${COMPOSE[@]}" run --rm --no-deps server npx prisma migrate deploy
    fi

    if [[ "$needs_compose_up" -eq 1 ]]; then
      report_step start
      echo "→ Updating production Compose services..."
      "${COMPOSE[@]}" up -d
    elif [[ "$needs_server" -eq 1 && "$needs_client" -eq 1 ]]; then
      report_step start
      echo "→ Starting the server and client..."
      "${COMPOSE[@]}" up -d --no-deps server client
    elif [[ "$needs_server" -eq 1 ]]; then
      report_step start
      echo "→ Starting the server..."
      "${COMPOSE[@]}" up -d --no-deps server
    elif [[ "$needs_client" -eq 1 ]]; then
      report_step start
      echo "→ Starting the client..."
      "${COMPOSE[@]}" up -d --no-deps client
    fi

    if [[ "$needs_nginx_reload" -eq 1 ]]; then
      report_step nginx
      if [[ -f nginx/conf.d/default.conf ]] && grep -Eq 'location[[:space:]]+=[[:space:]]+/news/feed[[:space:]]*\{' nginx/conf.d/default.conf; then
        echo "→ Updating Nginx /news/feed location for multi-source RSS routes..."
        sed -i -E 's#location[[:space:]]+=[[:space:]]+/news/feed[[:space:]]*\{#location ~ ^/news/feed(/|$) {#g' nginx/conf.d/default.conf
      fi
      if [[ -f nginx/conf.d/default.conf ]] && grep -Eq 'location[[:space:]]+~[[:space:]]+\^/news/feed\(/\|\$\)[[:space:]]*\{' nginx/conf.d/default.conf && ! grep -Eq 'limit_req[[:space:]]+zone=news_feed\b' nginx/conf.d/default.conf; then
        echo "→ Adding news_feed rate limit to Nginx /news/feed location..."
        sed -i -E '/location[[:space:]]+~[[:space:]]+\^\/news\/feed\(\/\|\$\)[[:space:]]*\{/a\        limit_req zone=news_feed burst=10 nodelay;' nginx/conf.d/default.conf
      fi
      echo "→ Testing and reloading Nginx..."
      "${COMPOSE[@]}" exec -T nginx nginx -t
      "${COMPOSE[@]}" exec -T nginx nginx -s reload
    fi

    if [[ "$needs_cron" -eq 1 ]]; then
      report_step cron
      echo "→ Updating production cron schedules..."
      /bin/bash "$SCRIPT_DIR/install-prod-test-schedule.sh"
    fi

    printf 'BOT_DEPLOYED_SHA:%s\n' "$NEW_SHA"
    ;;
  frontend)
    IMAGE_SHA="$(resolve_prebuilt_image_sha)"
    if can_use_prebuilt_for_services client; then
      report_step pull_images
      echo "→ Pulling prebuilt client image (${IMAGE_SHA:0:7})..."
    else
      report_step build
      echo "→ Building the client image..."
    fi
    prepare_service_images "$IMAGE_SHA" client
    report_step start
    echo "→ Starting the client..."
    "${COMPOSE[@]}" up -d --no-deps client
    ;;
  backend)
    IMAGE_SHA="$(resolve_prebuilt_image_sha)"
    if can_use_prebuilt_for_services server; then
      report_step pull_images
      echo "→ Pulling prebuilt server image (${IMAGE_SHA:0:7})..."
    else
      report_step build
      echo "→ Building the server image..."
    fi
    prepare_service_images "$IMAGE_SHA" server
    report_step start
    echo "→ Starting the server..."
    "${COMPOSE[@]}" up -d --no-deps server
    ;;
  both)
    IMAGE_SHA="$(resolve_prebuilt_image_sha)"
    if can_use_prebuilt_for_services server client; then
      report_step pull_images
      echo "→ Pulling prebuilt server and client images (${IMAGE_SHA:0:7})..."
    else
      report_step build
      echo "→ Building the server and client images..."
    fi
    prepare_service_images "$IMAGE_SHA" server client
    report_step start
    echo "→ Starting the server and client..."
    "${COMPOSE[@]}" up -d --no-deps server client
    ;;
  both-migrate)
    IMAGE_SHA="$(resolve_prebuilt_image_sha)"
    if can_use_prebuilt_for_services server client; then
      report_step pull_images
      echo "→ Pulling prebuilt server and client images (${IMAGE_SHA:0:7})..."
    else
      report_step build
      echo "→ Building the server and client images..."
    fi
    prepare_service_images "$IMAGE_SHA" server client

    report_step migrate
    echo "→ Applying database migrations..."
    "${COMPOSE[@]}" run --rm --no-deps server npx prisma migrate deploy

    report_step start
    echo "→ Starting the server and client..."
    "${COMPOSE[@]}" up -d --no-deps server client
    printf 'BOT_DEPLOYED_SHA:%s\n' "$(git rev-parse HEAD)"
    ;;
esac

echo "✓ Production update '$MODE' completed successfully."
