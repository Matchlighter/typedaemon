#!/bin/bash
# Renders the PNG icons Home Assistant needs from the SVG sources in icon/. Output is committed; rerun after
# changing an SVG. Uses librsvg in a throwaway Alpine container so the host needs no SVG renderer.
#
#   script/icons.sh
#
# SVG consumers (dashboard, docs) reference icon/ directly and need no rendering.

set -euo pipefail
cd "$(dirname "$0")/.."

BG=icon/typedaemon-o3-upright-bg.svg

# "<svg> <size> <out.png>" per line
TARGETS="
$BG 128 hassio/addon/icon.png
$BG 256 custom_components/typedaemon/brand/icon.png
$BG 512 custom_components/typedaemon/brand/icon@2x.png
"

docker run --rm -i -e OWNER="$(id -u):$(id -g)" -v "$PWD:/w" -w /w alpine:latest sh -euc '
  apk add -q --no-cache rsvg-convert >/dev/null
  while read -r svg size out; do
    [ -n "$svg" ] || continue
    mkdir -p "$(dirname "$out")"
    rsvg-convert -w "$size" -h "$size" -o "$out" "$svg"
    chown "$OWNER" "$out" "$(dirname "$out")"
    echo "$out (${size}px)"
  done
' <<<"$TARGETS"
