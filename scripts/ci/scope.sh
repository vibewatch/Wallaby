#!/usr/bin/env bash
set -Eeuo pipefail

all() { for k in full web extension android ios; do echo "$k=true" >> "$GITHUB_OUTPUT"; done; }
if [[ "$EVENT" == workflow_dispatch || "$BASE_REF" == main ]]; then all; exit 0; fi
base=${BASE_SHA:-$BEFORE}
if [[ -z "$base" || "$base" =~ ^0+$ ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then all; exit 0; fi

web=false extension=false android=false ios=false
range="$base..HEAD"
if [[ "$EVENT" == pull_request ]]; then range="$base...HEAD"; fi
files=$(git diff --name-only --no-renames "$range")
while IFS= read -r file; do
  case "$file" in
    ""|docs/*|*.md) ;;
    .github/dependabot.yml|.github/workflows/release.yml|.github/workflows/deploy-vm.yml|.github/workflows/android-release.yml|.github/workflows/ios-release.yml|.github/workflows/ios-screenshots.yml|.github/workflows/pr-title.yml) ;;
    apps/extension/*) extension=true ;;
    apps/mobile/android/*) android=true ;;
    apps/mobile/ios/*) ios=true ;;
    apps/mobile/*) android=true ios=true ;;
    packages/shared/*) web=true extension=true ;;
    .github/*|package.json|package-lock.json|scripts/*) web=true extension=true android=true ios=true ;;
    *) web=true ;;
  esac
done <<< "$files"
echo "full=false" >> "$GITHUB_OUTPUT"
for k in web extension android ios; do echo "$k=${!k}" | tee -a "$GITHUB_OUTPUT"; done
