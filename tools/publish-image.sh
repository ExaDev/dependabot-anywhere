#!/usr/bin/env bash
# Pushes every local tag of an image and sets the step output "digest" to the pushed manifest's digest.
# Docker has to be logged in to the registry already.
# Usage: publish-image.sh <repository>
set -euo pipefail

repository=$1

# The registry sometimes loses a layer while it is being pushed. Pushing again sends only what is missing.
for attempt in 1 2 3; do
  if docker push --all-tags "$repository"; then
    break
  elif ((attempt == 3)); then
    exit 1
  fi
  sleep 15
done

digests=$(docker image inspect --format '{{json .RepoDigests}}' "$repository:latest" |
  jq -r --arg prefix "$repository@" '.[] | select(startswith($prefix)) | ltrimstr($prefix)')
if [[ ! $digests =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "Expected one digest for $repository, got: $digests" >&2
  exit 1
fi
echo "digest=$digests" >>"$GITHUB_OUTPUT"
