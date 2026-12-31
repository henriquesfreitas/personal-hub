#!/usr/bin/env bash
# Shared helpers for pulling prebuilt GHCR Docker images on the VPS with safe
# waiting for GitHub Actions and automatic fallback to local Docker builds.
#
# Expected from the sourcing script:
#   - Working directory is the project root
#   - compose_build_service <service> function is defined
#
# Optional environment variables (typically loaded from .env):
#   USE_PREBUILT_IMAGES=true             Enable/disable GHCR pulls (default: true)
#   IMAGE_REGISTRY=ghcr.io/<owner>/<repo> Override registry prefix (default: derived from git origin)
#   PREBUILT_IMAGE_WAIT_SECONDS=420      Max seconds to wait for CI to publish a commit's image
#   PREBUILT_IMAGE_POLL_SECONDS=10       Seconds between registry polls while waiting
#   PREBUILT_IMAGE_FALLBACK_LOCAL=true   Fall back to local build if GHCR is unreachable/unauthorized

load_prebuilt_env_defaults() {
  local env_file="${1:-.env}"
  if [[ ! -f "$env_file" ]]; then
    return 0
  fi
  local key raw_val
  for key in \
    USE_PREBUILT_IMAGES \
    IMAGE_REGISTRY \
    PREBUILT_IMAGE_WAIT_SECONDS \
    PREBUILT_IMAGE_POLL_SECONDS \
    PREBUILT_IMAGE_FALLBACK_LOCAL; do
    if [[ -n "${!key:-}" ]]; then
      continue
    fi
    raw_val="$(grep -E "^[[:space:]]*(export[[:space:]]+)?${key}=" "$env_file" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
    raw_val="${raw_val%%#*}"
    raw_val="$(printf '%s' "$raw_val" | sed -E "s/^[[:space:]]+//; s/[[:space:]]+$//; s/^(['\"])(.*)\\1$/\\2/")"
    if [[ -n "$raw_val" ]]; then
      printf -v "$key" '%s' "$raw_val"
      export "${key?}"
    fi
  done
}

prebuilt_is_truthy() {
  local val
  val="$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  [[ "$val" == "1" || "$val" == "true" || "$val" == "yes" || "$val" == "on" ]]
}

prebuilt_images_enabled() {
  if [[ "${FORCE_LOCAL_BUILD:-0}" -eq 1 || "${NO_CACHE:-0}" -eq 1 ]]; then
    return 1
  fi
  prebuilt_is_truthy "${USE_PREBUILT_IMAGES:-true}"
}

derive_github_repo_slug() {
  local remote_url slug
  remote_url="$(git remote get-url origin 2>/dev/null || true)"
  if [[ -z "$remote_url" ]]; then
    return 1
  fi

  case "$remote_url" in
    git@github.com:*)
      slug="${remote_url#git@github.com:}"
      ;;
    ssh://git@github.com/*)
      slug="${remote_url#ssh://git@github.com/}"
      ;;
    https://github.com/*)
      slug="${remote_url#https://github.com/}"
      ;;
    http://github.com/*)
      slug="${remote_url#http://github.com/}"
      ;;
    *)
      return 1
      ;;
  esac

  slug="${slug%.git}"
  slug="${slug%/}"
  if [[ "$slug" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    printf '%s\n' "$slug"
    return 0
  fi
  return 1
}

resolve_image_registry() {
  local raw="${IMAGE_REGISTRY:-}"
  if [[ -n "$raw" ]]; then
    raw="${raw%/}"
    printf '%s\n' "$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
    return 0
  fi

  local slug
  slug="$(derive_github_repo_slug 2>/dev/null || true)"
  if [[ -z "$slug" ]]; then
    return 1
  fi

  printf 'ghcr.io/%s\n' "$(printf '%s' "$slug" | tr '[:upper:]' '[:lower:]')"
}

service_has_local_changes() {
  local service="$1"
  local dirty
  dirty="$(git status --porcelain -- "$service" 2>/dev/null || true)"
  [[ -n "$dirty" ]]
}

can_use_prebuilt_for_services() {
  if ! prebuilt_images_enabled; then
    return 1
  fi
  if ! resolve_image_registry >/dev/null 2>&1; then
    return 1
  fi
  local service
  for service in "$@"; do
    if service_has_local_changes "$service"; then
      return 1
    fi
  done
  return 0
}

# Match the exact paths trigger of .github/workflows/docker-images.yml so commits
# that only change docs/scripts/tests still resolve to the last commit that
# triggered a Docker image publish.
resolve_prebuilt_image_sha() {
  local sha
  sha="$(git log -n 1 --format=%H -- \
    server client .github/workflows/docker-images.yml \
    ':(exclude)server/src/__tests__' \
    ':(exclude)server/**/*.test.*' \
    ':(exclude)server/**/*.spec.*' \
    ':(exclude)server/vitest.config.ts' \
    ':(exclude)server/eslint.config.mjs' \
    ':(exclude)server/.prettierrc' \
    ':(exclude)client/src/__tests__' \
    ':(exclude)client/**/*.test.*' \
    ':(exclude)client/**/*.spec.*' \
    ':(exclude)client/e2e' \
    ':(exclude)client/playwright*.config.ts' \
    ':(exclude)client/vitest.config.ts' \
    ':(exclude)client/eslint.config.mjs' \
    ':(exclude)client/.prettierrc' 2>/dev/null || true)"
  if [[ -n "$sha" ]]; then
    printf '%s\n' "$sha"
  else
    git rev-parse HEAD
  fi
}

# Prints "<state>|<html_url>" where state is one of:
#   running, success, failed, cancelled, skipped, none, unknown
check_gha_workflow_run_status() {
  local repo_slug="$1"
  local target_sha="$2"
  local workflow_file="$3"
  local event_filter="${4:-}"
  if [[ -z "$repo_slug" || -z "$target_sha" || -z "$workflow_file" ]] || ! command -v python3 >/dev/null 2>&1; then
    printf 'unknown|\n'
    return 0
  fi

  GHA_REPO="$repo_slug" GHA_SHA="$target_sha" GHA_WORKFLOW="$workflow_file" GHA_EVENT="$event_filter" python3 - <<'PY'
import json
import os
import urllib.error
import urllib.request

repo = os.environ["GHA_REPO"]
sha = os.environ["GHA_SHA"]
workflow = os.environ["GHA_WORKFLOW"]
event_filter = os.environ.get("GHA_EVENT", "").strip()
query = f"head_sha={sha}&per_page=10"
if event_filter:
    query = f"{query}&event={event_filter}"
url = f"https://api.github.com/repos/{repo}/actions/workflows/{workflow}/runs?{query}"
headers = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "finance-manager-vps-deploy",
}
gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
if gh_token:
    headers["Authorization"] = f"Bearer {gh_token}"

req = urllib.request.Request(url, headers=headers)
try:
    with urllib.request.urlopen(req, timeout=10) as resp:
        payload = json.loads(resp.read(512 * 1024).decode("utf-8", errors="replace"))
except (urllib.error.URLError, TimeoutError, ValueError, OSError):
    print("unknown|")
    raise SystemExit(0)

if not isinstance(payload, dict):
    print("unknown|")
    raise SystemExit(0)

runs = payload.get("workflow_runs")
if not isinstance(runs, list) or not runs:
    print("none|")
    raise SystemExit(0)

valid_runs = [r for r in runs if isinstance(r, dict)]
if not valid_runs:
    print("unknown|")
    raise SystemExit(0)

# Prefer a non-skipped run when multiple runs exist for the same head_sha
# (e.g. a skipped daily schedule run alongside a push-triggered run).
selected = next(
    (r for r in valid_runs if str(r.get("conclusion") or "").lower() != "skipped"),
    valid_runs[0],
)
status = str(selected.get("status") or "").lower()
conclusion = str(selected.get("conclusion") or "").lower()
html_url = str(selected.get("html_url") or "")

if status in {"queued", "in_progress", "waiting", "requested", "pending"}:
    print(f"running|{html_url}")
elif conclusion == "success":
    print(f"success|{html_url}")
elif conclusion in {"failure", "timed_out", "startup_failure", "action_required"}:
    print(f"failed|{html_url}")
elif conclusion == "cancelled":
    print(f"cancelled|{html_url}")
elif conclusion == "skipped":
    print(f"skipped|{html_url}")
else:
    print(f"unknown|{html_url}")
PY
}

check_gha_image_run_status() {
  check_gha_workflow_run_status "$1" "$2" "docker-images.yml"
}

check_gha_ci_run_status() {
  check_gha_workflow_run_status "$1" "$2" "ci.yml" "push"
}

prune_old_prebuilt_tags() {
  local image_repo="$1"
  local keep_ref="$2"
  local ref
  while IFS= read -r ref; do
    if [[ -n "$ref" && "$ref" != "$keep_ref" && "$ref" == "${image_repo}:sha-"* ]]; then
      docker rmi "$ref" >/dev/null 2>&1 || true
    fi
  done < <(docker images --format '{{.Repository}}:{{.Tag}}' "$image_repo" 2>/dev/null || true)
}

# Return codes:
#   0 = pulled and tagged finance-manager-<service>
#   1 = unavailable/unauthorized/timeout/dirty (eligible for local build fallback)
#   2 = GitHub Actions docker-images.yml explicitly failed for this commit
wait_and_pull_prebuilt_service() {
  local service="$1"
  local target_sha="$2"
  local registry repo_slug image_repo image_ref local_tag
  local wait_seconds poll_seconds elapsed=0 last_log_elapsed=-30
  local gha_poll_interval=30 last_gha_check_elapsed=-30 no_run_elapsed=0
  local inspect_err gha_info gha_state="" gha_url="" ci_info ci_state="" ci_url=""

  if service_has_local_changes "$service"; then
    echo "→ Local uncommitted changes detected in ${service}/; using local Docker build."
    return 1
  fi

  registry="$(resolve_image_registry 2>/dev/null || true)"
  if [[ -z "$registry" ]]; then
    echo "→ Could not determine GHCR image registry; using local Docker build."
    return 1
  fi

  repo_slug="$(derive_github_repo_slug 2>/dev/null || true)"
  image_repo="${registry}/${service}"
  image_ref="${image_repo}:sha-${target_sha}"
  local_tag="finance-manager-${service}"

  wait_seconds="${PREBUILT_IMAGE_WAIT_SECONDS:-420}"
  poll_seconds="${PREBUILT_IMAGE_POLL_SECONDS:-10}"
  if ! [[ "$wait_seconds" =~ ^[0-9]+$ ]]; then
    wait_seconds=420
  fi
  if ! [[ "$poll_seconds" =~ ^[0-9]+$ ]] || ((poll_seconds < 3)); then
    poll_seconds=10
  fi

  echo "→ Checking prebuilt image ${image_ref}..."

  while true; do
    if inspect_err="$(docker manifest inspect "$image_ref" 2>&1 >/dev/null)"; then
      echo "→ Pulling prebuilt ${service} image (${image_ref})..."
      if docker pull "$image_ref" && docker tag "$image_ref" "$local_tag"; then
        prune_old_prebuilt_tags "$image_repo" "$image_ref"
        echo "✓ Prebuilt ${service} image ready (tagged as ${local_tag})."
        return 0
      fi
      echo "⚠ Failed to pull ${image_ref}." >&2
      return 1
    fi

    if printf '%s' "$inspect_err" | grep -Eiq 'unauthorized|denied|authentication required|forbidden'; then
      echo "⚠ Registry denied access to ${image_ref}." >&2
      echo "  Hint: Set the GHCR package visibility to Public in GitHub Package Settings (or run 'docker login ghcr.io')." >&2
      return 1
    fi

    # Throttle GitHub API status calls to stay well within the unauthenticated
    # 60 req/hr per-IP limit while still polling docker manifest inspect quickly.
    if ((elapsed - last_gha_check_elapsed >= gha_poll_interval)); then
      gha_info="$(check_gha_image_run_status "$repo_slug" "$target_sha")"
      gha_state="${gha_info%%|*}"
      gha_url="${gha_info#*|}"
      last_gha_check_elapsed=$elapsed

      case "$gha_state" in
        failed)
          echo "ERROR: GitHub Actions Docker image build failed for ${target_sha:0:7}${gha_url:+ ($gha_url)}." >&2
          return 2
          ;;
        cancelled)
          echo "→ GitHub Actions Docker build for ${target_sha:0:7} was cancelled${gha_url:+ ($gha_url)}."
          return 1
          ;;
        none|skipped)
          ci_info="$(check_gha_ci_run_status "$repo_slug" "$target_sha")"
          ci_state="${ci_info%%|*}"
          ci_url="${ci_info#*|}"
          if [[ "$ci_state" == "failed" ]]; then
            echo "ERROR: GitHub Actions CI failed for ${target_sha:0:7}${ci_url:+ ($ci_url)}; Docker images will not be published." >&2
            return 2
          fi
          if [[ "$ci_state" == "running" ]]; then
            # Reset the post-CI wait counter while CI is still active so we don't
            # abort during the brief window between CI success and workflow_run queuing.
            no_run_elapsed=0
          elif [[ "$gha_state" == "skipped" && "$ci_state" == "success" ]]; then
            echo "→ GitHub Actions Docker build was skipped for ${target_sha:0:7} after CI passed${gha_url:+ ($gha_url)}."
            return 1
          else
            no_run_elapsed=$((no_run_elapsed + gha_poll_interval))
            if ((no_run_elapsed >= 90)); then
              echo "→ No GitHub Actions Docker build run found for ${target_sha:0:7} after ${elapsed}s."
              return 1
            fi
          fi
          ;;
        success)
          if ((elapsed >= 30)); then
            echo "⚠ GitHub Actions reported success for ${target_sha:0:7}, but ${image_ref} is not pullable." >&2
            echo "  Hint: Verify the GHCR package is Public or log in with 'docker login ghcr.io'." >&2
            return 1
          fi
          ;;
      esac
    fi

    if ((elapsed >= wait_seconds)); then
      echo "⚠ Timed out after ${wait_seconds}s waiting for prebuilt image ${image_ref}." >&2
      return 1
    fi

    if ((elapsed - last_log_elapsed >= 30)); then
      if [[ "$gha_state" == "running" ]]; then
        echo "→ Waiting for GitHub Actions to finish publishing ${service} (${target_sha:0:7}, ${elapsed}s/${wait_seconds}s)..."
      elif [[ ("$gha_state" == "none" || "$gha_state" == "skipped") && "${ci_state:-}" == "running" ]]; then
        echo "→ Waiting for GitHub Actions CI to finish before ${service} image publish (${target_sha:0:7}, ${elapsed}s/${wait_seconds}s)..."
      else
        echo "→ Waiting for prebuilt ${service} image (${target_sha:0:7}, ${elapsed}s/${wait_seconds}s)..."
      fi
      last_log_elapsed=$elapsed
    fi

    sleep "$poll_seconds"
    elapsed=$((elapsed + poll_seconds))
  done
}

prepare_service_image() {
  local service="$1"
  local target_sha="$2"
  local rc=0

  if prebuilt_images_enabled; then
    if wait_and_pull_prebuilt_service "$service" "$target_sha"; then
      return 0
    else
      rc=$?
    fi

    if [[ "$rc" -eq 2 ]]; then
      echo "ERROR: Refusing to compile locally after GitHub Actions CI or Docker build failure. Fix the failure or re-run with --local-build." >&2
      return 1
    fi

    if ! prebuilt_is_truthy "${PREBUILT_IMAGE_FALLBACK_LOCAL:-true}"; then
      echo "ERROR: Prebuilt image unavailable for ${service} and PREBUILT_IMAGE_FALLBACK_LOCAL is false." >&2
      return 1
    fi

    echo "→ Falling back to local Docker build for ${service}..."
  fi

  compose_build_service "$service"
}

prepare_service_images() {
  local target_sha="$1"
  shift
  local service
  for service in "$@"; do
    prepare_service_image "$service" "$target_sha"
  done
}
