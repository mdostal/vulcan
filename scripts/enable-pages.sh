#!/usr/bin/env bash
# One-time setup: enable GitHub Pages on mdostal/vulcan using GitHub Actions
# as the deployment source (no force-push to gh-pages branch).
#
# Requires: gh CLI, authenticated with a token that has repo admin access.
# Run once; re-running is safe (POST → 409, then PATCH succeeds).
set -euo pipefail

REPO="mdostal/vulcan"

echo "Enabling GitHub Pages on $REPO (GitHub Actions source)..."

if gh api "repos/$REPO/pages" \
    -X POST \
    -H "Accept: application/vnd.github+json" \
    -f build_type=workflow 2>/dev/null; then
  echo "Pages created with GitHub Actions source."
else
  echo "POST returned non-zero — Pages may already exist. Switching to GitHub Actions source..."
  gh api "repos/$REPO/pages" \
    -X PUT \
    -H "Accept: application/vnd.github+json" \
    -f build_type=workflow
  echo "Pages source updated to GitHub Actions."
fi

echo ""
echo "Done. Confirm at: https://github.com/$REPO/settings/pages"
echo "Expected: 'Source: GitHub Actions'"
