#!/usr/bin/env bash
# Points the major version tag, such as v1, at the latest release, which is what callers of the workflow pin to.
set -euo pipefail

version=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
major=${version%%.*}
commit=$(gh api "repos/$GITHUB_REPOSITORY/commits/$version" --jq .sha)

if gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$major" --silent 2>/dev/null; then
  gh api --method PATCH "repos/$GITHUB_REPOSITORY/git/refs/tags/$major" -f "sha=$commit" -F force=true --silent
else
  gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs" -f "ref=refs/tags/$major" -f "sha=$commit" --silent
fi
echo "$major is $version"
