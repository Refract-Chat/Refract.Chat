#!/bin/sh
# Release helpers for CI (website/src/docs/develop/releasing.md):
#
#   scripts/release.sh meta [file]                           write this run's version and channel (release.env)
#   scripts/release.sh current                               print whether develop is still at this run's commit
#   scripts/release.sh manifest <eas-update.json|""> <assets>   write <assets>/release.json, the release's manifest
#                                                            ("" for a release without a mobile update)
#
# meta reads what CI knows about the run:
#
#   SOURCE_TAG     the tag the run is for (v1.9.11), or empty
#   SOURCE_VERSION the version Run workflow on main releases (v1.9.11), whose tag CI creates, or empty
#   SOURCE_BRANCH  the branch it builds otherwise (only develop publishes prereleases)
#   SOURCE_COMMIT  the commit it builds
#   BUILD_NUMBER   a number that grows with every run, for a develop build's version
#
# and decides, for every target at once (the meta job hands the file to every later job):
#
#   RELEASE_KIND          stable (vX.Y.Z) or develop (a prerelease)
#   RELEASE_VERSION       1.9.11 for a release; 1.9.12-develop.1413 for develop: the patch after the
#                         highest release tag, the channel, and the build number
#   RELEASE_CHANNEL       latest (stable) or develop
#   RELEASE_CHANNEL_NAME  how the build switchers list it: Stable or develop
#   RELEASE_TAG           the release's tag: the run's own, or v<version>, which CI creates
#   RELEASE_COMMIT        the commit it builds
#   RELEASE_PREVIOUS      for a release, the release tag before it
#   DOCKER_TAGS           the image tags to point at this build, comma-separated
#   REFRACT_*             what a build shows as itself (frontend/vite.config.js)
#
# Only CI runs this: a local build has no release.env and stays 1.0.0.
set -e

fail() {
  echo "$*" >&2
  exit 1
}

# release tags without their "v", and the version given, if any, oldest first
# (sorted field by field: busybox sort has no -V)
releases() {
  {
    git tag --list | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/^v//'
    [ -z "$1" ] || echo "$1"
  } | sort -t . -k 1,1n -k 2,2n -k 3,3n
}

meta() {
  output="${1:-release.env}"
  [ -n "$SOURCE_COMMIT" ] || fail "No SOURCE_COMMIT: CI sets it to the commit it builds."
  # the tags, and the full history a tag is checked against; a shallow clone has neither
  [ "$(git rev-parse --is-shallow-repository)" = "false" ] || git fetch --quiet --unshallow origin
  git fetch --quiet --force --tags origin
  previous=""
  branch=""

  if [ -n "$SOURCE_TAG" ] || [ -n "$SOURCE_VERSION" ]; then
    kind="stable"
    name="${SOURCE_TAG:-$SOURCE_VERSION}"
    echo "$name" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$' ||
      fail "$name is not a release version like v1.9.11: only vX.Y.Z releases, develop builds are the prereleases."
    version="${name#v}"
    tag="${SOURCE_TAG:-v$version}"

    git fetch --quiet origin "+refs/heads/main:refs/remotes/origin/main"
    git merge-base --is-ancestor "$SOURCE_COMMIT" origin/main ||
      fail "$name is not on main: merge develop into main, then release from there."

    # latest and X.Y only ever move forward, and a version is released once (v1.9.11 and 1.9.11 are the same);
    # a new version's tag doesn't exist yet, so it's counted with the tags
    new="${SOURCE_VERSION:+$version}"
    newest="$(releases "$new" | tail -n 1)"
    [ "$newest" = "$version" ] || fail "$name is older than release $newest: a release must be newer than every other."
    [ "$(releases "$new" | grep -cxF "$version")" -eq 1 ] || fail "Version $version is already tagged."
    before="$(releases "$new" | tail -n 2 | head -n 1)"
    [ "$before" = "$version" ] || previous="$(git tag --list "v$before" "$before" | head -n 1)"

    channel="latest"
    channel_name="Stable"
    docker_tags="${version%.*},latest"
  else
    branch="$SOURCE_BRANCH"
    [ "$branch" = "develop" ] || fail "Only develop publishes prereleases; release main with a version to publish latest."
    echo "$BUILD_NUMBER" | grep -Eq '^[0-9]+$' || fail "BUILD_NUMBER must be a whole number, not '$BUILD_NUMBER'."
    kind="develop"
    channel="develop"
    channel_name="develop"

    release="$(releases | tail -n 1)"
    [ -n "$release" ] || fail "No release tag (vX.Y.Z) to version a $channel build from."
    # the next patch: 1.9.11 -> 1.9.12-develop.1413
    version="${release%.*}.$((${release##*.} + 1))-$channel.$BUILD_NUMBER"
    tag="v$version"
    docker_tags="$channel"
  fi

  cat >"$output" <<EOF
RELEASE_KIND=$kind
RELEASE_VERSION=$version
RELEASE_CHANNEL=$channel
RELEASE_CHANNEL_NAME=$channel_name
RELEASE_TAG=$tag
RELEASE_COMMIT=$SOURCE_COMMIT
RELEASE_PREVIOUS=$previous
DOCKER_TAGS=$docker_tags
REFRACT_VERSION=$version
REFRACT_GIT_BRANCH=$branch
REFRACT_GIT_COMMIT=$(printf '%.8s' "$SOURCE_COMMIT")
EOF
  cat "$output"
}

# A develop run that finishes after develop has moved on leaves the channel to the newer run.
current() {
  [ -n "$RELEASE_CHANNEL" ] && [ -n "$RELEASE_COMMIT" ] || fail "No RELEASE_CHANNEL / RELEASE_COMMIT: run after meta."
  if [ "$RELEASE_CHANNEL" != "develop" ]; then
    echo true
    return
  fi
  tip="$(git ls-remote origin refs/heads/develop | cut -f 1)"
  [ -n "$tip" ] || fail "Could not find develop's current commit."
  if [ "$tip" = "$RELEASE_COMMIT" ]; then echo true; else echo false; fi
}

# The release's own description of itself, from the files it carries: where each client's download is,
# and which mobile builds can run its over-the-air update, if it has one. RELEASE_DOWNLOAD_URL is where
# the files are served from (the release's download URL).
manifest() {
  eas="$1"
  assets="$2"
  { [ -z "$eas" ] || [ -f "$eas" ]; } && [ -d "$assets" ] || fail "Usage: $0 manifest <eas-update.json|\"\"> <assets dir>"
  [ -n "$RELEASE_VERSION" ] && [ -n "$RELEASE_DOWNLOAD_URL" ] || fail "No RELEASE_VERSION / RELEASE_DOWNLOAD_URL: run after meta."
  case "$RELEASE_CHANNEL" in
    latest | develop) ;;
    *) fail "Only latest and develop are released." ;;
  esac

  # Require both platforms, so a partial update cannot become a complete release.
  runtimes=null
  if [ -n "$eas" ]; then
    runtimes="$(jq -ce '
      if type != "array" then error("Expected EAS updates") else . end
      | if (map(.platform) | sort) != ["android", "ios"] then error("Expected Android and iOS updates") else . end
      | if all(.[]; (.runtimeVersion | type == "string" and length > 0)) then . else error("Missing runtime version") end
      | map({ (.platform): .runtimeVersion }) | add
    ' "$eas")"
  fi

  # every download it names must be one of the release's files
  for file in "Refract.Chat-Setup-$RELEASE_VERSION.exe" "Refract.Chat-$RELEASE_VERSION.AppImage" \
    "Refract.Chat-$RELEASE_VERSION.AppImage.p7s" "$RELEASE_CHANNEL.yml" "$RELEASE_CHANNEL-linux.yml"; do
    [ -f "$assets/$file" ] || fail "$file is not among the release's files."
  done
  if [ "$RELEASE_CHANNEL" = "latest" ]; then
    [ -f "$assets/Refract.Chat-Portable-$RELEASE_VERSION.exe" ] || fail "A release needs its portable exe."
  fi

  jq -n \
    --arg base "${RELEASE_DOWNLOAD_URL%/}" \
    --arg id "$RELEASE_CHANNEL" \
    --arg name "$RELEASE_CHANNEL_NAME" \
    --arg version "$RELEASE_VERSION" \
    --arg publishedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg commit "$(printf '%.8s' "$RELEASE_COMMIT")" \
    --argjson runtimes "$runtimes" '
    {
      id: $id,
      name: $name,
      version: $version,
      publishedAt: $publishedAt,
      commit: $commit,
      platforms: ({
        windows: {
          updateMethod: "electron-updater",
          feedUrl: ($base + "/" + $id + ".yml"),
          downloads: ([{ kind: "installer", url: ($base + "/Refract.Chat-Setup-" + $version + ".exe") }]
            + if $id == "latest" then [{ kind: "portable", url: ($base + "/Refract.Chat-Portable-" + $version + ".exe") }] else [] end)
        },
        linux: {
          updateMethod: "electron-updater",
          feedUrl: ($base + "/" + $id + "-linux.yml"),
          downloads: [{
            kind: "appimage",
            url: ($base + "/Refract.Chat-" + $version + ".AppImage"),
            signatureUrl: ($base + "/Refract.Chat-" + $version + ".AppImage.p7s")
          }]
        }
      } + if $runtimes == null then {} else {
        android: { updateMethod: "expo", runtimeVersion: $runtimes.android },
        ios: { updateMethod: "expo", runtimeVersion: $runtimes.ios }
      } end)
    }
  ' >"$assets/release.json"
  echo "Wrote $assets/release.json for $RELEASE_VERSION on $RELEASE_CHANNEL."
}

case "$1" in
  meta)
    shift
    meta "$@"
    ;;
  current) current ;;
  manifest)
    shift
    manifest "$@"
    ;;
  *) fail "Usage: $0 <meta [file] | current | manifest <eas-update.json> <assets dir>>" ;;
esac
