#!/usr/bin/env bash
# What this run checks (.github/workflows/checks.yml), written as step outputs:
#
#   full      every check: the merge queue, a ready PR into main, a merge to develop, a release tag, a run on
#             develop or main
#   release   whether it then builds and publishes: a merge to develop, a tag, a run on develop, a run on main
#             with a version
#   <area>    quick runs only check the areas that changed since the merge base with the target branch
#             (develop for branch pushes and PRs into develop, main for PRs into main)
#
# Inputs are the event's fields, set by the workflow: EVENT, REF_TYPE, REF_NAME, BASE_REF, HEAD_REF, DRAFT, VERSION
# (Run workflow's).
set -euo pipefail

full=false
release=false
base=develop

case "$EVENT" in
  push)
    # ci.yml's tags and merges to develop; branch.yml's pushes to other branches get the quick checks
    if [ "$REF_TYPE" = "tag" ] || [ "$REF_NAME" = "develop" ]; then
      full=true
      release=true
    fi
    ;;
  pull_request)
    base="$BASE_REF"
    # the develop → main PR's commits are develop's, which develop's own run checks: nothing runs, and
    # ci / checks passes
    if [ "$base" = "main" ] && [ "$HEAD_REF" = "develop" ]; then
      base=""
    elif [ "$base" = "main" ] && [ "$DRAFT" != "true" ]; then
      full=true
    fi
    ;;
  merge_group)
    full=true
    ;;
  workflow_dispatch)
    # main releases the version given; develop, without one, publishes a prerelease
    if [ "$REF_NAME" = "main" ]; then
      [ -n "$VERSION" ] || {
        echo "::error::Give the version to release, like v1.2.0."
        exit 1
      }
    elif [ "$REF_NAME" != "develop" ] || [ -n "$VERSION" ]; then
      echo "::error::Run this workflow on main with the version to release, or on develop without one for a prerelease."
      exit 1
    fi
    full=true
    release=true
    ;;
  *)
    echo "::error::No plan for a $EVENT run."
    exit 1
    ;;
esac

areas="sdk backend migrations frontend regression mobile website electron scripts"

if [ "$full" = "true" ] || [ -z "$base" ]; then
  changed=""
else
  git fetch --quiet --no-tags origin "+refs/heads/$base:refs/remotes/origin/$base"
  changed="$(git diff --name-only "$(git merge-base "origin/$base" HEAD)" HEAD)"
fi

# the paths that make each area's quick checks run; a change to CI itself runs all of them
pattern() {
  case "$1" in
    sdk) echo '^sdk/' ;;
    backend) echo '^(backend|sdk)/' ;;
    migrations) echo '^(backend/(migrations|src|models)/|backend/scripts/check-mariadb-(migrations|calendar)\.mjs$|backend/config/config\.json$|backend/(package\.json|yarn\.lock)$|sdk/)' ;;
    frontend) echo '^(frontend/|sdk/|electron/src/shared/desktopProtocol\.ts$)' ;;
    regression) echo '^(frontend/|sdk/|electron/src/shared/desktopProtocol\.ts$|backend/public/activities/)' ;;
    mobile) echo '^(mobile|sdk)/' ;;
    website) echo '^(website/|sdk/src/|frontend/public/brand/)' ;;
    electron) echo '^electron/' ;;
    scripts) echo '^(scripts/|electron/scripts/release\.sh$)' ;;
  esac
}

{
  echo "full=$full"
  echo "release=$release"
  for area in $areas; do
    if [ "$full" = "true" ] || grep -qE "^\.github/|$(pattern "$area")" <<<"$changed"; then
      echo "$area=true"
    else
      echo "$area=false"
    fi
  done
} | tee -a "$GITHUB_OUTPUT"
