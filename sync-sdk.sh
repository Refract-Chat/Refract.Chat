#!/bin/bash
# Rebuild the SDK and push it into the packages that consume it.
#
# yarn v1 copies `../sdk` into each package's node_modules instead of symlinking,
# and vite additionally pre-bundles it into node_modules/.vite/deps. Both caches
# have to be refreshed or the running app keeps serving the previous build --
# which shows up as "does not provide an export named ..." in the browser.
#
# Use relink-sdk.sh instead when package.json dependencies changed; this script
# only refreshes the built output.
set -euo pipefail

cd "$(dirname "$0")"

echo "==> building sdk"
(cd sdk && yarn build)

for pkg in backend frontend mobile; do
  target="$pkg/node_modules/@refract-chat/sdk/dist"
  if [ -d "$target" ]; then
    echo "==> syncing dist into $pkg"
    rm -rf "$target"
    mkdir -p "$target"
    cp -r sdk/dist/. "$target/"
  else
    echo "!! $pkg has no installed sdk copy, run ./relink-sdk.sh" >&2
  fi
done

# .vite-second belongs to the second instance's dev server (vite.second.config.ts).
for cache in .vite .vite-second; do
  if [ -d "frontend/node_modules/$cache" ]; then
    echo "==> clearing vite dependency cache ($cache)"
    rm -rf "frontend/node_modules/$cache"
  fi
done

# Clearing the cache under a running dev server does not refresh it - it breaks
# it. The server keeps its old module graph, now requests the pre-bundled sdk
# from a directory that no longer exists (404), and any open browser tab carries
# on with the sdk it loaded before. Source files still hot reload, so the app
# looks current while quietly calling the old sdk.
#
# Ports match server.port in frontend/vite.config.js and vite.second.config.ts.
stale=0
for entry in "3001:start" "3002:start:second"; do
  VITE_PORT="${entry%%:*}"
  START_SCRIPT="${entry#*:}"
  if curl -s -o /dev/null --max-time 2 "http://localhost:${VITE_PORT}/"; then
    stale=1
    echo "" >&2
    echo "!! a dev server is running on :${VITE_PORT} and is now serving a stale sdk." >&2
    echo "!! restart it with:   cd frontend && yarn ${START_SCRIPT} --force" >&2
  fi
done
if [ "$stale" -eq 1 ]; then
  echo "!! then hard-reload any open tab (ctrl+shift+r) - a soft reload keeps the old sdk." >&2
  echo "" >&2
else
  echo "==> done."
fi
