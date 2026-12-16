# Windows HDR screen sharing

On an HDR display, Chromium's older Windows screen capture (DXGI) over-brightens the desktop and clips light shades to white. So the desktop app turns on Windows Graphics Capture (Chromium's `AllowWgcScreenCapturer`) before Electron is ready (`configureScreenCapture` in `electron/src/main/screenPicker.ts`). Chromium already prefers it on Windows 11 24H2 and later; this covers earlier releases too, where WebRTC still checks that it's supported.

Only the capture method changes: the display's HDR setting, the picker, the sound and the [call pipeline](../backend/livekit.md) stay as they are. The share is still SDR, so an HDR game's brightest highlights aren't kept, and window capture isn't affected by this switch.

To compare with the older capture, launch with `--disable-features=AllowWgcScreenCapturer`, after quitting the app fully, tray included.

## Checking it

`yarn --cwd electron test` covers the switch. CI has no HDR monitor, so check the colours by hand on Windows with HDR on:

```sh
yarn --cwd electron test:screen-colors
yarn --cwd electron test:screen-colors --legacy
```

This briefly shows a chart of grey and coloured patches, captures the screen, and compares the patches before and after a local WebRTC connection. It needs no account, saves no images and sends nothing off the computer. It fails over 6 RGB levels of error at capture, or 10 after encoding; the `--legacy` run is expected to fail on an affected display.
