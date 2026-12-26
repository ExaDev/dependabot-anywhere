#!/usr/bin/env bash
# Downloads the pinned Dependabot CLI for this machine, checks it against upstream.json and prints its path.
# Usage: install-cli.sh <directory>
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
directory=$1

case $(uname -m) in
  x86_64) platform=linux-amd64 ;;
  aarch64 | arm64) platform=linux-arm64 ;;
  *)
    echo "Unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

version=$(jq -er .cli.version "$root/upstream.json")
checksum=$(jq -er --arg platform "$platform" '.cli.sha256[$platform]' "$root/upstream.json")
archive="dependabot-$version-$platform.tar.gz"

mkdir -p "$directory"
curl -fsSL --retry 3 "https://github.com/dependabot/cli/releases/download/$version/$archive" -o "$directory/$archive"
echo "$checksum  $directory/$archive" | sha256sum --check >&2
tar -xzf "$directory/$archive" -C "$directory" dependabot
echo "$directory/dependabot"
