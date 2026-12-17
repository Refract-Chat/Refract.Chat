# Desktop releases

Every release run builds and signs the desktop app alongside the server image and the mobile update, and attaches it to the GitHub release ([Releasing](releasing.md)). These are the desktop's own parts. Files named here are in `electron/` unless the path says otherwise.

## Code signing

Release builds are signed from two secrets of the `signing` environment:

| Secret       | Contents                                                                   |
| ------------ | -------------------------------------------------------------------------- |
| `CS_ENC_KEY` | PEM private key (encrypted or not), optionally followed by the certificate |
| `CS_KEY_PWD` | passphrase of that key                                                     |

The PEM may also be base64-encoded. If it contains no certificate, the committed `electron/codesign.crt` is used.
`scripts/codesign.sh` does the work:

- **Windows**: electron-builder only signs from a `.pfx`, so `codesign.sh pfx` builds a temporary one from the PEM and
  CI passes it as `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`. electron-builder then signs the app exe, installer,
  uninstaller, portable exe and native `.node` addons.
- **Linux**: AppImages can't carry an embedded signature, so `codesign.sh appimage` writes a detached CMS signature,
  `<file>.AppImage.p7s`, released alongside each one.

Without `CS_ENC_KEY` the builds are unsigned, and a stable release refuses to build.

Encrypting an existing key for `CS_ENC_KEY`:

```bash
openssl pkey -in codesign.key -aes256 -out codesign.enc.key   # prompts for the passphrase → CS_KEY_PWD
cat codesign.enc.key codesign.crt                             # → CS_ENC_KEY
```

Verifying a Linux build:

```bash
openssl cms -verify -binary -inform DER -in Refract.Chat-X.AppImage.p7s -content Refract.Chat-X.AppImage \
  -CAfile codesign.crt -purpose any -out /dev/null
```

## Update feeds

Every build writes the feed next to the installers: `latest.yml` (Windows) and `latest-linux.yml` (Linux), whatever
the version. `scripts/release.sh assets` checks that both feeds name the run's version and every AppImage is signed,
and collects the installers, blockmaps, `.p7s` signatures and feeds, and for a release the portable exe and
`install-linux.sh`. A prerelease like `1.9.12-develop.1413` gets its feeds as `<channel>.yml` / `<channel>-linux.yml`,
named after its first prerelease part, which is the file electron-updater asks a prerelease for. `github-release` attaches them to the release, which is published only once every file is on it.

Installed apps read their feed from this repository's GitHub releases (`publish` in `package.json`): stable from the
latest release, which GitHub never makes a prerelease, and a prerelease channel from its newest prerelease. Updates
are trusted on the feed's SHA-512 alone: `win.verifyUpdateCodeSignature` is off, so Windows doesn't check the
installer's publisher either.

Builds from before the move read the old install bucket (`https://install.refract.chat/`), which CI doesn't update.
They reach GitHub by updating once to a build that reads it: upload that release's installers, blockmaps, `.p7s`
signatures and feeds to the bucket by hand.

## Build channels

Each run's channel and version come from `scripts/release.sh meta`, the same ones the server image and mobile update
get ([releasing](../develop/releasing.md)):

| Channel   | Name    | Released by                | Version                         | Installers                                                                    |
| --------- | ------- | -------------------------- | ------------------------------- | ----------------------------------------------------------------------------- |
| `latest`  | Stable  | a `vX.Y.Z` release of main | the version, `1.9.11`           | `Refract.Chat-1.9.11.AppImage`, `-Setup-1.9.11.exe`, portable                 |
| `develop` | develop | a develop release run      | `1.9.12-develop.<build number>` | `Refract.Chat-1.9.12-develop.1413.AppImage`, `-Setup-1.9.12-develop.1413.exe` |
| (none)    |         | a local build              | `1.0.0`, unchanged              | never released                                                                |

Only release runs build installers: a ready `develop → main` PR, **Run workflow**, or a release tag
([releasing](../develop/releasing.md#what-each-run-does)). A develop build is versioned one patch past the highest
stable tag, with its channel and build number, so each is newer than the last on its channel
(`scripts/release.sh version`, which leaves `1.0.0` outside CI). Its installers carry the version in their names, so
a feed always names the build it describes, and Windows installs fetch the previous build's blockmap to download only
what changed. The newest 10 develop prereleases are kept; releases stay.

The release's `release.json` describes its downloads and the mobile runtime versions
([format](../develop/releasing.md#the-release-manifest)).

## Installing on Linux

```bash
curl -fsSL https://github.com/Refract-Chat/Refract.Chat/releases/latest/download/install-linux.sh | sh
```

`scripts/install-linux.sh` (attached to each `vX.Y.Z` release) checks the machine is 64-bit x86 Linux, reads the latest
release's `latest-linux.yml`, downloads that AppImage, checks it against the feed's SHA-512, and installs it for the
current user:

- `~/.refract/Refract.Chat.AppImage`, a fixed name with no version in it, so electron-updater replaces that same file on
  update and the launcher keeps working
- `~/.refract/icon.png` and `~/.local/share/applications/Refract.Chat.desktop`, both taken from the AppImage

Run it again to reinstall; `sh install-linux.sh --uninstall` removes it but keeps settings in `~/.config/@refract-chat/electron`.
AppImages need FUSE 2 (`libfuse2` / `fuse2` / `fuse-libs`); the script warns when it's missing. It doesn't check the
`.p7s` signature: it comes from the same release as the files, so use the `openssl cms -verify` command above to check a
download by hand.
