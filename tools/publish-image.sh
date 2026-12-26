#!/usr/bin/env bash
# Pushes every local tag of an image and sets the step output "digest" to the pushed manifest's digest.
# Usage: publish-image.sh <repository>
set -euo pipefail

repository=$1

docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin <<<"$GITHUB_TOKEN"
trap 'docker logout ghcr.io' EXIT
docker push --all-tags "$repository"

digests=$(docker image inspect --format '{{json .RepoDigests}}' "$repository:latest" |
  jq -r --arg prefix "$repository@" '.[] | select(startswith($prefix)) | ltrimstr($prefix)')
if [[ ! $digests =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "Expected one digest for $repository, got: $digests" >&2
  exit 1
fi
echo "digest=$digests" >>"$GITHUB_OUTPUT"
