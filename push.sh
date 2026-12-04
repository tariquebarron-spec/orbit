#!/usr/bin/env bash
# Pushes this folder to github.com/tariquebarron-spec/orbit and turns on Pages.
# Run it from a Terminal on your own Mac:  bash push.sh
set -euo pipefail

REPO="tariquebarron-spec/orbit"
cd "$(dirname "$0")"

echo "==> Preparing repository"
git init -b main 2>/dev/null || git checkout -B main
git add -A
git -c user.name="Tarique Barron" -c user.email="tariquebarron@gmail.com" \
    commit -m "Orbit v1.1 — AI companion PWA" || echo "    (nothing new to commit)"

git remote remove origin 2>/dev/null || true
git remote add origin "https://github.com/$REPO.git"

echo "==> Pushing (GitHub will ask you to sign in the first time)"
git push -u origin main

echo "==> Enabling GitHub Pages"
if command -v gh >/dev/null 2>&1; then
  gh api -X POST "repos/$REPO/pages" \
     -f "source[branch]=main" -f "source[path]=/" 2>/dev/null \
  && echo "    Pages enabled." \
  || echo "    Already enabled, or turn it on at: https://github.com/$REPO/settings/pages"
else
  echo "    No 'gh' command. Turn Pages on here:"
  echo "    https://github.com/$REPO/settings/pages  →  Branch: main / (root)"
fi

echo
echo "Done. In a minute or two your app will be live at:"
echo "    https://tariquebarron-spec.github.io/orbit/"
echo
echo "Open that on your iPhone in Safari → Share → Add to Home Screen."
