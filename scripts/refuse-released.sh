#!/usr/bin/env bash
# Fails when the release of $TAG is out (58.0): releasing it again would make it a pre-release and replace files
# readers have. The list, not the one tag: a tag with no release is then an empty answer, and a failed request is not.
set -euo pipefail
out="$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq '.[] | select(.tag_name == env.TAG and (.prerelease or .draft | not)) | .html_url')"
if [ -n "$out" ]; then
  echo "::error::$TAG is out already ($out). A fix to it is a new version: change VERSION."
  exit 1
fi
