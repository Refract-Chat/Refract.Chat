#!/bin/sh
# Desktop release steps for CI (website/src/docs/develop/desktop-releases.md and releasing.md).
#
#   scripts/release.sh version        set the app version in package.json for this run
#   scripts/release.sh assets <dir>   check the built release/ and copy what the GitHub release carries into <dir>
#
# Run from electron/. The run's version and channel come from release.env (../scripts/release.sh meta),
# the same ones the server image and mobile update get:
#
#   run               channel                version                installers
#   a tag v1.9.11     latest (Stable)        1.9.11                 setup, portable, AppImage
#   develop           develop                1.9.12-develop.1413    setup, AppImage
#   outside CI        (none)                 1.0.0, unchanged       never released
set -e

fail() {
  echo "$*" >&2
  exit 1
}

set_version() {
  if [ -z "$RELEASE_VERSION" ]; then
    echo "No RELEASE_VERSION (not a release run): the version stays as it is."
    return
  fi
  # electron-builder names the feed after the prerelease's first part: 1.9.12-develop.1413 writes develop.yml
  # npm version rejects anything that isn't semver
  npm version "$RELEASE_VERSION" --no-git-tag-version --allow-same-version
}

assets() {
  out="$1"
  [ -n "$out" ] || fail "Usage: $0 assets <dir>"
  channel="$RELEASE_CHANNEL"
  [ -n "$channel" ] || fail "No RELEASE_CHANNEL: only release runs publish."
  scripts="$(cd "$(dirname "$0")" && pwd)"
  mkdir -p "$out"
  out="$(cd "$out" && pwd)"

  cd release
  windows_feed="$channel.yml"
  linux_feed="$channel-linux.yml"
  [ -f "$windows_feed" ] && [ -f "$linux_feed" ] || fail "No $channel feed was built: did both package jobs run?"
  # the manifest names downloads by RELEASE_VERSION; both feeds must agree
  version="$(sed -n 's/^version: *//p' "$linux_feed")"
  [ -n "$RELEASE_VERSION" ] && [ "$version" = "$RELEASE_VERSION" ] &&
    [ "$(sed -n 's/^version: *//p' "$windows_feed")" = "$version" ] || fail "Desktop feeds do not match RELEASE_VERSION."

  # signing is enforced by the package jobs; this only catches an AppImage that lost its signature
  for appimage in *.AppImage; do
    [ -f "$appimage.p7s" ] || fail "$appimage has no signature: refusing to release it."
  done

  for file in *.AppImage *.AppImage.p7s *-Setup-*.exe *-Setup-*.exe.blockmap "$windows_feed" "$linux_feed"; do
    cp "$file" "$out/"
  done
  # only a release has the portable exe, and the Linux installer, which reads the latest release
  if [ "$channel" = "latest" ]; then
    for file in *-Portable-*.exe "$scripts/install-linux.sh"; do
      cp "$file" "$out/"
    done
  fi
  echo "Collected $version for $channel in $out."
}

case "$1" in
  version) set_version ;;
  assets)
    shift
    assets "$@"
    ;;
  *) fail "Usage: $0 <version | assets <dir>>" ;;
esac
