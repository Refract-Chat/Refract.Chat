#!/usr/bin/env bash
# Windows / Git Bash entry point. Paths are relative to this file, not your terminal.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
case "${OSTYPE:-}" in
  msys*|cygwin*) ;;
  *) echo "This helper is for Windows Git Bash. See website/src/docs/develop/getting-started.md for manual commands." >&2; exit 1 ;;
esac

exec powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass \
  -File "$(cygpath -w "$ROOT/scripts/dev.ps1")" "$@"
