#!/usr/bin/env bash
# Prints the updater images upstream publishes, as a JSON array, read from upstream's own bake file.
# Fails if upstream has a Dockerfile that its bake file does not publish, other than the two named below.
# Usage: image-matrix.sh <dependabot-core directory>
set -euo pipefail

core=$1
bake=$(docker buildx bake --file "$core/docker-bake.hcl" --print ecosystem)

# common is not an ecosystem, and silent is the fake one upstream tests its updater with.
unpublished=$(comm -23 \
  <(cd "$core" && printf '%s\n' */Dockerfile | grep -vxE '(common|silent)/Dockerfile' | sort) \
  <(jq -r '.target[].dockerfile' <<<"$bake" | sort -u))
if [[ -n $unpublished ]]; then
  echo "Upstream Dockerfiles missing from docker-bake.hcl: $unpublished" >&2
  exit 1
fi

jq -ce '.target | keys | map(select(. != "updater-core"))' <<<"$bake"
