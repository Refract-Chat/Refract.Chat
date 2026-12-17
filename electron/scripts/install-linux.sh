#!/bin/sh
# Installs (or updates) the Refract.Chat desktop app for the current user:
#
#   curl -fsSL https://github.com/Refract-Chat/Refract.Chat/releases/latest/download/install-linux.sh | sh
#
# The AppImage goes to ~/.refract/Refract.Chat.AppImage and a launcher to
# ~/.local/share/applications. The name has no version in it on purpose: the
# app's auto-updater then replaces that same file, so the launcher keeps working.
#
# Run again to reinstall; pass --uninstall to remove it.
set -eu

# the latest release of the repository in build.publish in electron/package.json
FEED_URL="${REFRACT_UPDATE_URL:-https://github.com/Refract-Chat/Refract.Chat/releases/latest/download}"
INSTALL_DIR="$HOME/.refract"
APPIMAGE="$INSTALL_DIR/Refract.Chat.AppImage"
DESKTOP_FILE="${XDG_DATA_HOME:-$HOME/.local/share}/applications/refract-chat.desktop"

die() {
  echo "Error: $*" >&2
  exit 1
}

if [ "${1:-}" = "--uninstall" ]; then
  rm -rf "$INSTALL_DIR"
  rm -f "$DESKTOP_FILE"
  echo "Refract.Chat removed. Your settings in ~/.config/@refract-chat were kept."
  exit 0
fi

# 1. can this machine run it?
[ "$(uname -s)" = "Linux" ] || die "this installer is for Linux only."
case "$(uname -m)" in
  x86_64 | amd64) ;;
  *) die "$(uname -m) is not supported yet: Refract.Chat is only built for 64-bit x86 (x86_64)." ;;
esac
[ "$(id -u)" -ne 0 ] || die "run this as your normal user, not root: it installs into your home folder."
command -v curl >/dev/null || die "curl is required. Install it with your package manager and try again."
if ! ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'; then
  echo "Warning: FUSE 2 (libfuse.so.2) was not found, and AppImages need it to start." >&2
  echo "         Install libfuse2 (Debian/Ubuntu), fuse2 (Arch) or fuse-libs (Fedora)." >&2
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" "$APPIMAGE.part"' EXIT

# 2. which file is the latest release?
curl -fsSL "$FEED_URL/latest-linux.yml" -o "$TMP/latest-linux.yml" || die "could not reach the update server."
FILE="$(sed -n 's/^path: *//p' "$TMP/latest-linux.yml")"
SHA512="$(sed -n 's/^sha512: *//p' "$TMP/latest-linux.yml")"
VERSION="$(sed -n 's/^version: *//p' "$TMP/latest-linux.yml")"
[ -n "$FILE" ] && [ -n "$SHA512" ] || die "the update server returned an unexpected release list."

# 3. download it
echo "Downloading Refract.Chat $VERSION..."
mkdir -p "$INSTALL_DIR"
curl -fL --progress-bar "$FEED_URL/$FILE" -o "$APPIMAGE.part" || die "download failed."

# 4. check it is exactly the file the release lists (the feed's hash is base64)
EXPECTED="$(printf '%s' "$SHA512" | base64 -d | od -An -v -tx1 | tr -d ' \n')"
ACTUAL="$(sha512sum "$APPIMAGE.part" | cut -d' ' -f1)"
[ "$EXPECTED" = "$ACTUAL" ] || die "the download is corrupt (checksum mismatch). Nothing was installed."

# 5. put it in place (a rename, so it is safe while the app is running)
chmod +x "$APPIMAGE.part"
mv -f "$APPIMAGE.part" "$APPIMAGE"

# 6. launcher: reuse the .desktop file and icon inside the AppImage, pointed at our copy.
#    The app copies its own icon over icon.png on each start (linuxLauncher.ts), so an
#    update that changes the icon still reaches the launcher.
(cd "$TMP" && "$APPIMAGE" --appimage-extract '*.desktop' >/dev/null &&
  "$APPIMAGE" --appimage-extract 'usr/share/icons/hicolor/512x512/apps/*' >/dev/null) ||
  die "could not read the launcher from the AppImage."
cp "$TMP"/squashfs-root/usr/share/icons/hicolor/512x512/apps/*.png "$INSTALL_DIR/icon.png"
mkdir -p "$(dirname "$DESKTOP_FILE")"
sed -e "s|^Exec=AppRun|Exec=\"$APPIMAGE\"|" -e "s|^Icon=.*|Icon=$INSTALL_DIR/icon.png|" \
  -e "/^X-AppImage-Version=/d" "$TMP"/squashfs-root/*.desktop >"$DESKTOP_FILE"
if command -v update-desktop-database >/dev/null; then
  update-desktop-database "$(dirname "$DESKTOP_FILE")" >/dev/null 2>&1 || true
fi

echo "Refract.Chat $VERSION is installed in $INSTALL_DIR and in your app launcher."
echo "It keeps itself up to date. To remove it, run this script again with --uninstall."
