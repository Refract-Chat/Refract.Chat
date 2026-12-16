# Desktop releases

Every release pipeline builds, signs and publishes the desktop app alongside the server image and the mobile update ([Releasing](releasing.md)). These are the desktop's own parts. Files named here are in `electron/` unless the path says otherwise.

## Code signing

Release builds are signed from two variables (set as masked, protected GitLab CI/CD variables):

| Variable     | Contents                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `CS_ENC_KEY` | PEM private key (encrypted or not), optionally followed by the certificate; File or plain text |
| `CS_KEY_PWD` | passphrase of that key                                                                         |

The PEM may also be base64-encoded. If it contains no certificate, the committed `electron/codesign.crt` is used.
`scripts/codesign.sh` does the work:

- **Windows**: electron-builder only signs from a `.pfx`, so `codesign.sh pfx` builds a temporary one from the PEM and
  CI passes it as `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`. electron-builder then signs the app exe, installer,
  uninstaller, portable exe and native `.node` addons.
- **Linux**: AppImages can't carry an embedded signature, so `codesign.sh appimage` writes a detached CMS signature,
  `<file>.AppImage.p7s`, published alongside each one.

Without `CS_ENC_KEY` the builds are unsigned; the tag release job refuses to publish.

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

Every build writes the feed next to the installers: `latest.yml` (Windows) and `latest-linux.yml` (Linux), or
`<channel>.yml` / `<channel>-linux.yml` for a prerelease version like `1.9.8-develop.412`, whose first prerelease part
names its channel. The `electron:publish` CI job (`scripts/release.sh publish`) uploads the installers, blockmaps and
`.p7s` signatures, then the feed files last with `Cache-Control: no-cache`, so apps never see a release before its
files are there. After every publisher succeeds, `release:channels` records the channel and client download details
in the bucket's `channels.json`. When it runs, and for which channel, is the whole pipeline's decision
([releasing](../develop/releasing.md)). It needs these
masked CI/CD variables, available to every tag and branch that publishes:

| Variable                | Contents                                                       |
| ----------------------- | -------------------------------------------------------------- |
| `AWS_ACCESS_KEY_ID`     | access key of an IAM user allowed `s3:PutObject` on the bucket |
| `AWS_SECRET_ACCESS_KEY` | its secret                                                     |

The bucket needs public read (a bucket policy granting `s3:GetObject` to `*`); uploads set no ACL, so it works with
ACLs disabled. Old stable versions are kept: installs fetch the previous version's blockmap to download only what
changed.

Anyone who can write to the bucket can ship code to every install. Updates are trusted on the feed's SHA-512 alone:
`win.verifyUpdateCodeSignature` is off, so Windows doesn't check the installer's publisher either.

## Build channels

Each pipeline's channel and version come from `scripts/release.sh meta`, the same ones the server image and mobile
update get ([releasing](../develop/releasing.md)):

| Channel   | Name    | Published by               | Version                     | Installers                                                                  |
| --------- | ------- | -------------------------- | --------------------------- | --------------------------------------------------------------------------- |
| `latest`  | Stable  | a tag `vX.Y.Z` on main     | the tag, `1.9.11`           | `Refract.Chat-1.9.11.AppImage`, `-Setup-1.9.11.exe`, portable               |
| `develop` | develop | a develop release pipeline | `1.9.12-develop.<pipeline>` | `Refract.Chat-1.9.12-develop.413.AppImage`, `-Setup-1.9.12-develop.413.exe` |
| (none)    |         | a local build              | `1.0.0`, unchanged          | never published                                                             |

CI publishes only `latest` and `develop`, matching Docker and mobile. The ready `develop → main` MR runs the full
suite, builds both packages, and publishes them on `develop`. Its draft pipelines run quick checks without packaging;
use **Build → Pipelines → New pipeline → develop** to validate and publish on demand. Develop pushes build and
publish only when no MR is open, so there is no duplicate branch pipeline. Feature MRs and main merges don't build
installers. A release tag on main runs the full suite again, builds both packages, and publishes `latest`.

A branch build is versioned one patch past the highest stable tag, with its channel and the pipeline's number, so
each is newer than the last on its channel (`scripts/release.sh version`, which leaves `1.0.0` outside CI). Like a
release, its installers carry the version in their names and are kept, so an uploaded file never changes: the CDN can
cache it, a feed always names the build it describes, and Windows installs fetch the previous build's blockmap to
download only what changed. Nothing deletes old branch builds from the bucket.

`channels.json` keeps each channel's `{ id, name, version, publishedAt, commit }` fields for the desktop switcher,
and adds `platforms` with desktop downloads/feeds and mobile runtime versions for the website
([catalog format](../develop/releasing.md#shared-client-catalog)). The `release:channels` job is its only writer, serialized
by the `release-channels` resource group. Desktop assets and feeds still publish in the `electron-publish` group.

## Installing on Linux

```bash
curl -fsSL https://install.refract.chat/install-linux.sh | sh
```

`scripts/install-linux.sh` (uploaded to the bucket with each release) checks the machine is 64-bit x86 Linux,
reads `latest-linux.yml`, downloads that AppImage, checks it against the feed's SHA-512, and installs it for the current
user:

- `~/.refract/Refract.Chat.AppImage`, a fixed name with no version in it, so electron-updater replaces that same file on
  update and the launcher keeps working
- `~/.refract/icon.png` and `~/.local/share/applications/Refract.Chat.desktop`, both taken from the AppImage

Run it again to reinstall; `sh install-linux.sh --uninstall` removes it but keeps settings in `~/.config/@refract-chat/electron`.
AppImages need FUSE 2 (`libfuse2` / `fuse2` / `fuse-libs`); the script warns when it's missing. It doesn't check the
`.p7s` signature: it comes from the same bucket as the files, so use the `openssl cms -verify` command above to check a
download by hand.
