#!/usr/bin/env bash
# Install one package's dependencies for CI: install.sh <package> [yarn install args]
#
# Yarn Classic copies ../sdk into a package's node_modules, and can restore an old copy from its
# cache, so the copy is replaced with this run's sdk-dist artifact (the sdk-build job's build).
set -euo pipefail

dir="$1"
shift

attempt=1
until yarn --cwd "$dir" install --frozen-lockfile --production=false --non-interactive --network-timeout 60000 "$@"; do
  if [ "$attempt" -ge 4 ]; then
    echo "yarn install in $dir failed after $attempt attempts." >&2
    exit 1
  fi
  delay=$((attempt * 20))
  echo "yarn install in $dir failed (attempt $attempt), retrying in ${delay}s..." >&2
  sleep "$delay"
  attempt=$((attempt + 1))
done

sdk_target="$dir/node_modules/@refract-chat/sdk"
if [ -d "$sdk_target" ]; then
  if [ ! -f sdk/dist/index.js ] || [ ! -f sdk/dist/index.d.ts ]; then
    echo "Missing the sdk-dist artifact: this job must download it before installing $dir." >&2
    exit 1
  fi
  mkdir -p "$sdk_target/dist"
  cp -R sdk/dist/. "$sdk_target/dist/"
  cp sdk/package.json "$sdk_target/package.json"
fi
