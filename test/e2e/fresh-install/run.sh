#!/usr/bin/env bash
# Fresh-install end-to-end test: HA Core + Mosquitto + TypeDaemon (image built from this tree), from empty volumes.
# Everything runs in its own compose project, torn down (containers, volumes, network) on exit, pass or fail.
#   TD_E2E_SKIP_BUILD=1  reuse the existing $TD_IMAGE (default typedaemon:e2e) instead of rebuilding
#   HA_VERSION=...       Home Assistant image tag (default in compose.yml)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../../.."
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-td-e2e-fresh-$$}"

compose() { docker compose -f "$here/compose.yml" "$@"; }

cleanup() {
    local status=$?
    if [ "$status" -ne 0 ]; then
        echo "--- compose logs (failure) ---"
        compose logs --no-color --tail=300 || true
    fi
    compose down --volumes --remove-orphans --timeout 10 || true
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

start=$SECONDS
if [ -z "${TD_E2E_SKIP_BUILD:-}" ]; then
    compose build typedaemon
fi
compose up -d --no-build
"$root/node_modules/.bin/ts-node" --transpile-only "$here/driver.ts"
echo "Fresh-install e2e passed in $((SECONDS - start))s"
