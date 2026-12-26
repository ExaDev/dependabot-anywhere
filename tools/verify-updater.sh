#!/usr/bin/env bash
# Checks that an updater image is really arm64: its platform, its Ruby bundle and every binary in it.
# Usage: verify-updater.sh <image>
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
image=$1

platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
echo "Platform: $platform"
[[ $platform == linux/arm64 ]]

docker run --rm "$image" bash -lc 'uname -m && cd /home/dependabot/dependabot-updater && bundle check'

docker run --rm --user root --entrypoint ruby --volume "$root/tools/foreign-binaries.rb:/foreign-binaries.rb:ro" \
  --volume "$root/tools/foreign-binaries.txt:/foreign-binaries.txt:ro" "$image" /foreign-binaries.rb /foreign-binaries.txt
