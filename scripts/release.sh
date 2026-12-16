#!/bin/sh
# Release helpers for CI (website/src/docs/develop/releasing.md):
#
#   scripts/release.sh meta [file]                    write this pipeline's version and channel (release.env)
#   scripts/release.sh list <file> <version> [jq...]  list this pipeline's channel in a channel list in the install bucket
#   scripts/release.sh catalog <eas-update.json>     publish the shared client catalog after all release jobs succeed
#
# meta decides, for every target at once (release:meta hands the file to later jobs as a dotenv report):
#
#   RELEASE_KIND          stable (a vX.Y.Z tag) or develop (a prerelease pipeline)
#   RELEASE_VERSION       1.9.11 for a tag; 1.9.12-develop.413 for a branch: the patch after the
#                         highest release tag, the channel, and the pipeline's number
#   RELEASE_CHANNEL       latest (stable) or develop
#   RELEASE_CHANNEL_NAME  how the build switchers list it: Stable or develop
#   RELEASE_PREVIOUS      for a tag, the release tag before it
#   DOCKER_TAGS           the image tags to point at this build, comma-separated
#   REFRACT_*             what a build shows as itself (frontend/vite.config.js)
#
# list keeps channels.json compatible with desktop's electron/src/main/autoUpdate.ts:
# { id, name, version, publishedAt, commit } plus per-platform details, stable first. It needs
# INSTALL_URL (.gitlab-ci.yml), APP_S3_BUCKET_NAME and the AWS credentials, and one writer per file
# at a time (a resource_group).
#
# Only CI runs this: a local build has no release.env and stays 1.0.0.
set -e

fail() {
  echo "$*" >&2
  exit 1
}

# release tags without their "v", oldest first (sorted field by field: busybox sort has no -V)
releases() {
  git tag --list | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/^v//' | sort -t . -k 1,1n -k 2,2n -k 3,3n
}

meta() {
  output="${1:-release.env}"
  # the tags, and the full history a tag is checked against; a shallow or reused clone may have neither
  [ "$(git rev-parse --is-shallow-repository)" = "false" ] || git fetch --quiet --unshallow origin
  git fetch --quiet --force --tags origin
  previous=""

  if [ -n "$CI_COMMIT_TAG" ]; then
    kind="stable"
    echo "$CI_COMMIT_TAG" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$' ||
      fail "Tag $CI_COMMIT_TAG is not a release version like v1.9.11: only vX.Y.Z tags release, branch builds are the prereleases."
    version="${CI_COMMIT_TAG#v}"

    git fetch --quiet origin "+refs/heads/main:refs/remotes/origin/main"
    git merge-base --is-ancestor "$CI_COMMIT_SHA" origin/main ||
      fail "Tag $CI_COMMIT_TAG is not on main: merge develop into main, then tag there."

    # latest and X.Y only ever move forward, and a version is released once (v1.9.11 and 1.9.11 are the same)
    newest="$(releases | tail -n 1)"
    [ "$newest" = "$version" ] || fail "Tag $CI_COMMIT_TAG is older than release $newest: a release must be newer than every other."
    [ "$(releases | grep -cxF "$version")" -eq 1 ] || fail "Version $version is already tagged."
    before="$(releases | tail -n 2 | head -n 1)"
    [ "$before" = "$version" ] || previous="$(git tag --list "v$before" "$before" | head -n 1)"

    channel="latest"
    channel_name="Stable"
    docker_tags="${version%.*},latest"
  else
    branch="${CI_MERGE_REQUEST_SOURCE_BRANCH_NAME:-$CI_COMMIT_BRANCH}"
    [ "$branch" = "develop" ] || fail "Only develop publishes prereleases; tag a commit on main to publish latest."
    kind="develop"
    channel="develop"
    channel_name="develop"

    release="$(releases | tail -n 1)"
    [ -n "$release" ] || fail "No release tag (vX.Y.Z) to version a $channel build from."
    # the next patch: 1.9.11 -> 1.9.12-develop.413
    version="${release%.*}.$((${release##*.} + 1))-$channel.$CI_PIPELINE_IID"
    docker_tags="$channel"
  fi

  cat >"$output" <<EOF
RELEASE_KIND=$kind
RELEASE_VERSION=$version
RELEASE_CHANNEL=$channel
RELEASE_CHANNEL_NAME=$channel_name
RELEASE_PREVIOUS=$previous
DOCKER_TAGS=$docker_tags
REFRACT_VERSION=$version
REFRACT_GIT_BRANCH=${CI_COMMIT_BRANCH:-$CI_MERGE_REQUEST_SOURCE_BRANCH_NAME}
REFRACT_GIT_COMMIT=$CI_COMMIT_SHORT_SHA
EOF
  cat "$output"
}

list() {
  file="$1"
  version="$2"
  [ -n "$file" ] && [ -n "$version" ] || fail "Usage: $0 list <file> <version> [jq args]"
  shift 2
  [ -n "$RELEASE_CHANNEL" ] || fail "No RELEASE_CHANNEL: run after release:meta."
  [ -n "$INSTALL_URL" ] || fail "No INSTALL_URL (.gitlab-ci.yml variables)."

  # One that isn't there yet answers 403 (the bucket has no public listing) or 404 and starts empty;
  # anything else stops here rather than drop the other channels.
  status="$(curl --silent --show-error --header 'Cache-Control: no-cache' --output "$file" --write-out '%{http_code}' "${INSTALL_URL%/}/$file")"
  case "$status" in
    200) ;;
    403 | 404) echo '{ "channels": [] }' >"$file" ;;
    *) fail "Could not read $file (HTTP $status)." ;;
  esac

  jq -e '.channels | type == "array"' "$file" >/dev/null || fail "Invalid channel list in $file."
  jq \
    --arg id "$RELEASE_CHANNEL" \
    --arg name "$RELEASE_CHANNEL_NAME" \
    --arg version "$version" \
    --arg publishedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg commit "$CI_COMMIT_SHORT_SHA" \
    "$@" \
    '.channels |= map(select((.id == "latest" or .id == "develop") and .id != $id)) + [$ARGS.named]
      | .channels |= sort_by(.id != "latest", .id)' \
    "$file" >"$file.next"
  mv "$file.next" "$file"
  aws s3 cp "$file" "s3://$APP_S3_BUCKET_NAME/$file" --only-show-errors \
    --cache-control "no-cache, max-age=0" --content-type "application/json"
  echo "Listed $version on $RELEASE_CHANNEL in $file."
}

catalog() {
  [ -n "$RELEASE_VERSION" ] && [ -n "$INSTALL_URL" ] || fail "No RELEASE_VERSION / INSTALL_URL: run after release:meta."
  case "$RELEASE_CHANNEL" in
    latest | develop) ;;
    *) fail "Only latest and develop have a client catalog." ;;
  esac
  [ -f "$1" ] || fail "Usage: $0 catalog <eas-update.json>"

  # EAS output is the artifact of a successful mobile:eas-update job. Require both
  # platforms, so a partial update cannot become a complete release in the catalog.
  runtimes="$(jq -ce '
    if type != "array" then error("Expected EAS updates") else . end
    | if (map(.platform) | sort) != ["android", "ios"] then error("Expected Android and iOS updates") else . end
    | if all(.[]; (.runtimeVersion | type == "string" and length > 0)) then . else error("Missing runtime version") end
    | map({ (.platform): .runtimeVersion }) | add
  ' "$1")"
  platforms="$(jq -n \
    --arg base "${INSTALL_URL%/}" \
    --arg version "$RELEASE_VERSION" \
    --arg channel "$RELEASE_CHANNEL" \
    --argjson runtimes "$runtimes" '
    {
      windows: {
        updateMethod: "electron-updater",
        feedUrl: ($base + "/" + $channel + ".yml"),
        downloads: ([{ kind: "installer", url: ($base + "/Refract.Chat-Setup-" + $version + ".exe") }]
          + if $channel == "latest" then [{ kind: "portable", url: ($base + "/Refract.Chat-Portable-" + $version + ".exe") }] else [] end)
      },
      linux: {
        updateMethod: "electron-updater",
        feedUrl: ($base + "/" + $channel + "-linux.yml"),
        downloads: [{
          kind: "appimage",
          url: ($base + "/Refract.Chat-" + $version + ".AppImage"),
          signatureUrl: ($base + "/Refract.Chat-" + $version + ".AppImage.p7s")
        }]
      },
      android: { updateMethod: "expo", runtimeVersion: $runtimes.android },
      ios: { updateMethod: "expo", runtimeVersion: $runtimes.ios }
    }
  ')"
  list channels.json "$RELEASE_VERSION" --argjson platforms "$platforms"
}

case "$1" in
  meta)
    shift
    meta "$@"
    ;;
  list)
    shift
    list "$@"
    ;;
  catalog)
    shift
    catalog "$@"
    ;;
  *) fail "Usage: $0 <meta [file] | list <file> <version> [jq args] | catalog <eas-update.json>>" ;;
esac
