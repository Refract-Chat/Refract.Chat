#!/bin/bash
# Check every package before a merge request. See website/src/docs/develop/checks.md.
#
#   ./ready.sh          format, type checks, unit tests and builds: quick, light on the machine
#   ./ready.sh --full   also the integration and browser suites, as the pipeline runs them
#
# Each package's `yarn ready` formats its files (format:write) before checking,
# so this modifies files in a dirty tree.
set -euo pipefail

cd "$(dirname "$0")"

script=ready
if [ "${1:-}" = "--full" ]; then script=ready:full; fi

# the SDK first: every other package type-checks and tests against its build
./sync-sdk.sh

for pkg in sdk frontend backend electron mobile website; do
  echo "==> $pkg"
  # packages without heavier suites have no ready:full; their ready is all there is
  if [ "$script" = ready:full ] && node -e "process.exit(require('./$pkg/package.json').scripts['ready:full'] ? 0 : 1)"; then
    yarn --cwd "$pkg" ready:full
  else
    yarn --cwd "$pkg" ready
  fi
  # frontend's ready builds dist/; the backend's federation suite serves that same build
  if [ "$pkg" = frontend ]; then export REFRACT_PREBUILT=1; fi
done

echo "==> release scripts"
node --test scripts/release.test.mjs scripts/eas-apple-auth.test.mjs

if [ "$script" = ready ]; then
  echo "Quick checks passed. The pipeline also runs the integration and browser suites (./ready.sh --full)."
else
  echo "All checks passed. The pipeline also checks migrations against MariaDB (backend:migrations), which runs only there."
fi
