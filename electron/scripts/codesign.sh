#!/bin/sh
# Code-signing helpers for the desktop builds.
#
#   scripts/codesign.sh check     only fail early when a release build could not be signed
#   scripts/codesign.sh pfx       build a temporary .pfx for electron-builder and print its path
#   scripts/codesign.sh appimage  write a detached signature (<file>.p7s) for each release/*.AppImage
#
# Inputs (secrets of the GitHub `signing` environment):
#   CS_ENC_KEY  PEM private key (may be encrypted), optionally followed by the certificate.
#               Either the PEM text itself or a File variable (a path); plain or base64-encoded.
#   CS_KEY_PWD  passphrase of the key; also used as the .pfx password
# When CS_ENC_KEY has no certificate in it, the committed codesign.crt is used.
#
# Without CS_ENC_KEY every mode does nothing, so unsigned builds still work, except
# for a stable release (RELEASE_KIND=stable, from release.env), which must be signed.
#
# electron-builder only takes a .p12/.pfx for Windows signing, hence the "pfx" mode.
# AppImages have no embedded signature format; verify one with:
#   openssl cms -verify -binary -inform DER -in X.AppImage.p7s -content X.AppImage \
#     -CAfile codesign.crt -purpose any -out /dev/null
set -e

mode="$1"
case "$mode" in
  check | pfx | appimage) ;;
  *) echo "Usage: $0 <check|pfx|appimage>" >&2; exit 1 ;;
esac

if [ -z "$CS_ENC_KEY" ]; then
  if [ "$RELEASE_KIND" = "stable" ]; then
    echo "CS_ENC_KEY is not set for release $RELEASE_VERSION: refusing to build an unsigned release." >&2
    echo "It comes from the signing environment's secrets (Settings > Environments)." >&2
    exit 1
  fi
  echo "CS_ENC_KEY is not set: skipping code signing." >&2
  exit 0
fi
[ -n "$CS_KEY_PWD" ] || { echo "CS_ENC_KEY is set but CS_KEY_PWD is not." >&2; exit 1; }
[ "$mode" = "check" ] && exit 0
export CS_KEY_PWD

work=$(mktemp -d)
chmod 700 "$work"
umask 077

if [ -f "$CS_ENC_KEY" ]; then
  cp "$CS_ENC_KEY" "$work/input"
else
  printf '%s\n' "$CS_ENC_KEY" > "$work/input"
fi
if grep -q -- "-----BEGIN" "$work/input"; then
  mv "$work/input" "$work/key.pem"
else
  base64 -d "$work/input" > "$work/key.pem"
  rm -f "$work/input"
fi

if grep -q -- "-----BEGIN CERTIFICATE-----" "$work/key.pem"; then
  cert="$work/key.pem"
else
  cert="$(cd "$(dirname "$0")/.." && pwd)/codesign.crt"
  [ -f "$cert" ] || { echo "CS_ENC_KEY has no certificate and $cert does not exist." >&2; exit 1; }
fi

if [ "$mode" = "pfx" ]; then
  # left in place for electron-builder; CI containers are thrown away after the job
  openssl pkcs12 -export -name "Refract.Chat" \
    -inkey "$work/key.pem" -passin env:CS_KEY_PWD \
    -in "$cert" -passout env:CS_KEY_PWD -out "$work/codesign.pfx" >&2
  rm -f "$work/key.pem"
  echo "$work/codesign.pfx"
  exit 0
fi

trap 'rm -rf "$work"' EXIT
signed=0
for file in release/*.AppImage; do
  [ -f "$file" ] || continue
  openssl cms -sign -binary -md sha256 -nosmimecap -outform DER -in "$file" \
    -signer "$cert" -inkey "$work/key.pem" -passin env:CS_KEY_PWD -out "$file.p7s"
  # fail the build rather than ship a signature that doesn't check out
  openssl cms -verify -binary -inform DER -in "$file.p7s" -content "$file" \
    -CAfile "$cert" -purpose any -out /dev/null
  signed=$((signed + 1))
done
[ "$signed" -gt 0 ] || { echo "No AppImage found in release/ to sign." >&2; exit 1; }
