#!/usr/bin/env bash
# Plugin packages, ESM and CJS, loaded by the built image: each must load, share the daemon's TypeDaemon SDK
# instance (its probe sees itself through the daemon's `current`) and start. No Home Assistant or MQTT needed.
#   TD_E2E_SKIP_BUILD=1  reuse the existing $TD_IMAGE (default typedaemon:e2e-plugins) instead of rebuilding
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../../.."
image="${TD_IMAGE:-typedaemon:e2e-plugins}"
name="td-e2e-plugins-$$"
scratch="$(mktemp -d)"

cleanup() {
    local status=$?
    if [ "$status" -ne 0 ]; then
        echo "--- container logs (failure) ---"
        docker logs --tail=200 "$name" 2>&1 || true
    fi
    docker rm -f "$name" >/dev/null 2>&1 || true
    rm -rf "$scratch"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [ -z "${TD_E2E_SKIP_BUILD:-}" ]; then
    docker build -t "$image" --build-arg BUILD_VERSION=0.0.0-e2e --build-arg BUILD_CHANNEL=e2e "$root"
fi

mkdir -p "$scratch/config/node_modules"
cp "$here/typedaemon_config.ts" "$scratch/config/"
cp -r "$here"/fixtures/* "$scratch/config/node_modules/"

docker create --name "$name" "$image" >/dev/null
docker cp "$scratch/config/." "$name:/config"
docker start "$name" >/dev/null

fail=0
for probe in esm-type-module esm-mjs cjs-control; do
    result=""
    for _ in $(seq 1 90); do
        result="$(docker exec "$name" cat "/config/probe-$probe.json" 2>/dev/null || true)"
        [ -n "$result" ] && break
        sleep 1
    done
    want='{"isCurrentPlugin":true,"hasHypervisor":true,"started_with":'
    if [[ "$result" == "$want"* ]]; then
        echo "ok   $probe: $result"
    else
        echo "FAIL $probe: ${result:-<no probe written>}"
        fail=1
    fi
done
exit "$fail"
