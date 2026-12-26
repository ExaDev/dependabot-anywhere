#!/usr/bin/env bash
# Publishes an image in two steps, so that no tag anyone uses names an image that is not attested yet.
#
#   publish-image.sh candidate <repository>          pushes the image and sets the step output "digest"
#   publish-image.sh release <repository> <digest>   points the image's version and "latest" tags at that digest
#
# Docker has to be logged in to the registry already.
set -euo pipefail

step=$1
repository=$2

# The registry sometimes loses a layer while it is being pushed. Pushing again sends only what is missing.
push() {
  for attempt in 1 2 3; do
    if docker push "$1"; then
      return
    elif ((attempt == 3)); then
      exit 1
    fi
    sleep 15
  done
}

# The digest the registry gave to the image that a local tag names.
digest_of() {
  local digest
  digest=$(docker image inspect --format '{{json .RepoDigests}}' "$1" |
    jq -r --arg prefix "$repository@" '.[] | select(startswith($prefix)) | ltrimstr($prefix)')
  if [[ ! $digest =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Expected one digest for $1, got: $digest" >&2
    exit 1
  fi
  echo "$digest"
}

case $step in
  candidate)
    docker tag "$repository:latest" "$repository:candidate"
    push "$repository:candidate"
    digest=$(digest_of "$repository:candidate")
    echo "digest=$digest" >>"$GITHUB_OUTPUT"
    ;;
  release)
    attested=$3
    tags=$(docker image ls --format '{{.Tag}}' "$repository" | grep -vxE 'candidate|<none>')
    for tag in $tags; do
      digest=$(digest_of "$repository:$tag")
      if [[ $digest != "$attested" ]]; then
        echo "$repository:$tag is $digest, but $attested was attested" >&2
        exit 1
      fi
      push "$repository:$tag"
    done
    ;;
  *)
    echo "Unknown step: $step" >&2
    exit 1
    ;;
esac
