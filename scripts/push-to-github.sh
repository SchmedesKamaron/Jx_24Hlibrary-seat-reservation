#!/usr/bin/env bash
# Push this repository to GitHub over HTTPS.
# Usage: bash scripts/push-to-github.sh https://github.com/<user>/<repo>.git
# Note: SSH is blocked on some networks; use HTTPS + Personal Access Token.
set -euo pipefail

REPO_URL="${1:-}"
if [ -z "$REPO_URL" ]; then
  echo "Usage: bash scripts/push-to-github.sh <https-repo-url>" >&2
  exit 1
fi
if [[ "$REPO_URL" != https://* ]]; then
  echo "Only HTTPS remote URLs are supported by this helper." >&2
  exit 1
fi

cd "$(dirname "$0")/.."

if [ ! -d .git ]; then
  git init
  git add .
  git commit -m "feat: initial release - library seat reservation mini program"
  git branch -M main
fi

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REPO_URL"
else
  git remote add origin "$REPO_URL"
fi

echo "Pushing to $REPO_URL"
git push -u origin main
