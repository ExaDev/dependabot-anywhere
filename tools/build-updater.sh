#!/usr/bin/env bash
# Builds one updater image from patched upstream source on top of an updater-core image that is already loaded.
# Usage: build-updater.sh <source directory> <ecosystem> <image tag>
set -euo pipefail

source=$1
ecosystem=$2
image=$3

cd "$source"
docker buildx bake "$ecosystem" \
  --load \
  --set '*.cache-from=' \
  --set '*.cache-to=' \
  --set "*.contexts.ghcr.io/dependabot/dependabot-updater-core=docker-image://dependabot-updater-core-local" \
  --set "$ecosystem.tags=$image"
