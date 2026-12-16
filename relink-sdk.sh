#!/usr/bin/env bash
# Rebuild the SDK and reinstall the packages that use it. Use this when the SDK's dependencies
# changed; sync-sdk.sh is quicker when only its code did.
set -euo pipefail

cd "$(dirname "$0")"

yarn --cwd sdk install
yarn --cwd sdk clean
yarn --cwd sdk build

for pkg in backend frontend mobile; do
  rm -rf "$pkg/node_modules"
  yarn --cwd "$pkg" install
done
