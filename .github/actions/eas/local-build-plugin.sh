#!/bin/sh
# What eas build --local runs as its build plugin (EAS_LOCAL_BUILD_PLUGIN_PATH): the copy pinned here, which must be
# eas-cli's version, without EXPO_TOKEN. The plugin passes its environment to the project's installs, and needs no
# token: eas-cli hands it the job, signing key included.
exec env -u EXPO_TOKEN "$(dirname "$0")/node_modules/.bin/eas-cli-local-build-plugin" "$@"
