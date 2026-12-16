#!/bin/sh
# Desktop release steps for CI (website/src/docs/develop/desktop-releases.md and releasing.md).
#
#   scripts/release.sh version   set the app version in package.json for this pipeline
#   scripts/release.sh publish   upload release/ to the update bucket (release:channels lists it afterwards)
#
# Run from electron/. The pipeline's version and channel come from release.env (../scripts/release.sh meta),
# the same ones the server image and mobile update get:
#
#   pipeline          channel                version                installers
#   a tag v1.9.11     latest (Stable)        1.9.11                 versioned names, kept, plus portable
#   develop / its MR  develop                1.9.12-develop.412     versioned names, kept
#   outside CI        (none)                 1.0.0, unchanged       never published
#
# publish needs APP_S3_BUCKET_NAME, AWS_DEFAULT_REGION, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, and aws.
set -e

fail() {
  echo "$*" >&2
  exit 1
}

set_version() {
  if [ -z "$RELEASE_VERSION" ]; then
    echo "No RELEASE_VERSION (not a release pipeline): the version stays as it is."
    return
  fi
  # electron-builder names the feed after the prerelease's first part: 1.9.12-develop.412 writes develop.yml
  # npm version rejects anything that isn't semver
  npm version "$RELEASE_VERSION" --no-git-tag-version --allow-same-version
}

# upload <file> [aws s3 cp options]
upload() {
  file="$1"
  shift
  aws s3 cp "$file" "s3://$APP_S3_BUCKET_NAME/$(basename "$file")" --only-show-errors "$@"
}

# for what must be read fresh: the feeds and the install script
upload_uncached() {
  upload "$@" --cache-control "no-cache, max-age=0"
}

publish() {
  channel="$RELEASE_CHANNEL"
  [ -n "$channel" ] || fail "No RELEASE_CHANNEL: only release pipelines publish."
  [ -n "$AWS_ACCESS_KEY_ID" ] && [ -n "$AWS_SECRET_ACCESS_KEY" ] || fail "AWS credentials are not set."
  [ -n "$APP_S3_BUCKET_NAME" ] && [ -n "$AWS_DEFAULT_REGION" ] || fail "APP_S3_BUCKET_NAME / AWS_DEFAULT_REGION are not set."

  cd release
  windows_feed="$channel.yml"
  linux_feed="$channel-linux.yml"
  [ -f "$windows_feed" ] && [ -f "$linux_feed" ] || fail "No $channel feed was built: did both package jobs run?"
  # The shared catalog uses RELEASE_VERSION for download URLs; both feeds must agree.
  version="$(sed -n 's/^version: *//p' "$linux_feed")"
  [ -n "$RELEASE_VERSION" ] && [ "$version" = "$RELEASE_VERSION" ] &&
    [ "$(sed -n 's/^version: *//p' "$windows_feed")" = "$version" ] || fail "Desktop feeds do not match RELEASE_VERSION."

  # signing is enforced by the package jobs; this only catches an AppImage that lost its signature
  for appimage in *.AppImage; do
    [ -f "$appimage.p7s" ] || fail "$appimage has no signature: refusing to publish it."
  done

  # installers first: a feed must never name one that isn't there yet. Their names carry the version, so a file never
  # changes once uploaded and the CDN can keep it; a reused name would let it serve the last build against the new feed.
  for file in *.AppImage *.AppImage.p7s *-Setup-*.exe *-Setup-*.exe.blockmap; do
    upload "$file"
  done
  # a release also has the portable exe and the Linux install script (curl ... | sh), which reads latest-linux.yml
  if [ "$channel" = "latest" ]; then
    for file in *-Portable-*.exe; do
      upload "$file"
    done
    upload_uncached ../scripts/install-linux.sh --content-type "text/x-shellscript"
  fi

  # then the feeds, so installs see the build as soon as it is complete
  upload_uncached "$windows_feed" --content-type "text/yaml"
  upload_uncached "$linux_feed" --content-type "text/yaml"

  echo "Published $version to $channel."
}

case "$1" in
  version) set_version ;;
  publish) publish ;;
  *) fail "Usage: $0 <version|publish>" ;;
esac
