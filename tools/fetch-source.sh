#!/usr/bin/env bash
# Checks out a pinned upstream repository and applies this repository's patches to it.
# Usage: fetch-source.sh <core|proxy|smokeTests> <directory>
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
source=$1
directory=$2
commit=$(jq -er --arg source "$source" '.[$source].commit' "$root/upstream.json")

case $source in
  core) repository=dependabot-core ;;
  proxy) repository=proxy ;;
  smokeTests) repository=smoke-tests ;;
  *)
    echo "Unknown source: $source" >&2
    exit 1
    ;;
esac

git init --quiet "$directory"
git -C "$directory" fetch --quiet --depth 1 "https://github.com/dependabot/$repository" "$commit"
git -C "$directory" checkout --quiet --detach FETCH_HEAD

if [[ -d "$root/patches/$repository" ]]; then
  # git apply fails when the lines a patch replaces have changed, so an upstream change is never built unpatched.
  for patch in "$root/patches/$repository"/*.patch; do
    echo "Applying $(basename "$patch")"
    git -C "$directory" apply --verbose "$patch"
  done
fi

if [[ $source == core ]]; then
  git -C "$directory" submodule update --quiet --init --recursive --depth 1
fi
