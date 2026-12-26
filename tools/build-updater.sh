#!/usr/bin/env bash
# Builds one updater image from patched upstream source on top of an updater-core image that is already loaded.
# Usage: build-updater.sh <source directory> <ecosystem> <image tag>
set -euo pipefail

source=$1
ecosystem=$2
image=$3

cd "$source"

# BuildKit drops ":latest" before it looks up a named context, so one that upstream names with it is never used, and
# the build takes upstream's x64 image instead. This repeats each of those contexts without the suffix.
contexts=$(docker buildx bake --print "$ecosystem" | jq -r '
  .target | to_entries[] | .key as $target | .value.contexts // {} | to_entries[]
  | select(.key | endswith(":latest"))
  | "\($target).contexts.\(.key | rtrimstr(":latest"))=\(.value)"')
overrides=()
while IFS= read -r context; do
  [[ -z $context ]] || overrides+=(--set "$context")
done <<<"$contexts"

docker buildx bake "$ecosystem" \
  --load \
  --set '*.cache-from=' \
  --set '*.cache-to=' \
  --set "*.contexts.ghcr.io/dependabot/dependabot-updater-core=docker-image://dependabot-updater-core-local" \
  --set "$ecosystem.tags=$image" \
  "${overrides[@]}"
