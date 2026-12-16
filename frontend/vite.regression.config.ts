import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { rnnoiseWorkletPlugin } from "./rnnoiseWorkletPlugin.js";
import { existsSync, readdirSync } from "node:fs";

// every fixture page is an entry of the build the suite serves
const FIXTURE_DIR = fileURLToPath(new URL("./tests/regression", import.meta.url));
const FIXTURES = readdirSync(FIXTURE_DIR)
  .filter((name) => name.endsWith(".html"))
  .map((name) => resolve(FIXTURE_DIR, name));

// The call's stage, which a fixture loads under its own query so that every
// part of it reads that fixture's contexts.
const STAGE_MODULE =
  /\/(stage\/)?(ChannelCall|CallStage|PeopleRow|ScreenTile|CameraTile|StageTile|VoiceOrbit|ActivityTile|useCallPeople|useStage|useActivitySession)$/;
const withQuery = (source: string, importer: string, query: string) => {
  const path = resolve(dirname(importer.split("?")[0]), source);
  return `${existsSync(`${path}.tsx`) ? `${path}.tsx` : `${path}.ts`}?${query}`;
};

/**
 * A plugin whose resolved paths are normalised. On Windows a path returned by
 * resolveId keeps its backslashes, and the bundler then loads a fixture's
 * contexts twice, once per spelling, splitting the state a fixture and its
 * components share (a call that never connects, a stream request never seen).
 */
function normalized(plugin: Plugin): Plugin {
  const resolveId = plugin.resolveId as (...args: unknown[]) => unknown;
  return {
    ...plugin,
    resolveId(...args) {
      const id = resolveId.apply(this, args);
      return typeof id === "string" ? normalizePath(id) : (id as undefined);
    },
  };
}

// Exercise real providers and notification UI with deterministic auth/socket
// boundaries. This server never starts or connects to a backend database.
export default defineConfig({
  cacheDir: "node_modules/.vite-regression",
  worker: { format: "es", plugins: () => [rnnoiseWorkletPlugin()] },
  // Scan every fixture before workers navigate. Discovering dependencies such
  // as Recharts from a later entry otherwise reloads already-running tests.
  optimizeDeps: { entries: ["tests/regression/*.html"], force: true, exclude: ["@shiguredo/rnnoise-wasm"] },
  // No SPA fallback: a stray request would otherwise be served the real app's
  // index.html, whose imports (jwt-decode, Radix label) trigger a re-optimise
  // that reloads every open fixture mid-test.
  appType: "mpa",
  plugins: [
    rnnoiseWorkletPlugin(),
    normalized({
      name: "regression-contexts",
      enforce: "pre",
      resolveId(source, importer) {
        if (importer?.endsWith("?voiceStateRegression")) {
          if (/\/LivekitContext$/.test(source)) return withQuery(source, importer, "voiceStateRegression");
          if (/\/(AuthContext|PreferencesContext|useInstanceConfig)$/.test(source))
            return fileURLToPath(new URL("./tests/regression/update-restart-contexts.ts", import.meta.url));
        }
        if (importer?.endsWith("CallVolumeControls.tsx?volumeControlsRegression") && /\/LivekitContext$/.test(source)) {
          return withQuery(source, importer, "quietPreferencesRegression");
        }
        if (importer?.endsWith("?botRegression")) {
          if (/\/useRoleAuthority$/.test(source)) {
            return `${resolve(dirname(importer.split("?")[0]), `${source}.ts`)}?botRegression`;
          }
          if (
            /\/(AuthContext|useCurrentUser|useInstanceConfig|useServers|useUsers|useSelection|usePermissions)$/.test(
              source,
            )
          ) {
            return fileURLToPath(new URL("./tests/regression/bots-contexts.ts", import.meta.url));
          }
        }
        if (
          importer?.endsWith("LivekitContext.tsx?updateRestartRegression") &&
          /\/(AuthContext|PreferencesContext|useInstanceConfig)$/.test(source)
        ) {
          return fileURLToPath(new URL("./tests/regression/update-restart-contexts.ts", import.meta.url));
        }
        // the rejoin offer, over the same real LivekitContext as the fixture's
        if (importer?.endsWith("VoiceRejoinBridge.tsx?updateRestartRegression")) {
          if (/\/(useCurrentUser|useServers|useChannels|useConversations|useAppStatus)$/.test(source))
            return fileURLToPath(new URL("./tests/regression/update-restart-contexts.ts", import.meta.url));
          if (/\/LivekitContext$/.test(source)) return withQuery(source, importer, "updateRestartRegression");
        }
        if (importer?.endsWith("?accountRegression")) {
          if (/\/(AuthContext|PreferencesContext|NotificationSettingsContext)(\.tsx)?$/.test(source))
            return withQuery(source.replace(/\.tsx$/, ""), importer, "accountRegression");
          // Extracted data hooks must read the same real account contexts as
          // DataBootstrap, rather than a second notification context or mocked
          // auth/preferences from the default fixture.
          if (
            /\/(hooks\/(useCurrentUser|useAccountActions|useUsers|usePresence|useDisplayName|useMessages|useNsfwGate)|(components\/)?(PendingApprovalsBridge|SelfUserBridge|UnreadBridge))$/.test(
              source,
            )
          )
            return withQuery(source, importer, "accountRegression");
        }
        if (
          importer?.endsWith("ParticipantVolumeBridge.tsx?volumeRegression") &&
          /\/(LivekitContext|PreferencesContext|usePeerSettings|useUsers)$/.test(source)
        ) {
          return fileURLToPath(new URL("./tests/regression/playback-volume-contexts.ts", import.meta.url));
        }
        if (importer?.endsWith("/SplitConversation.tsx") && /\/ChannelView$/.test(source))
          return withQuery(source, importer, "shellConversationRegression");
        if (importer?.endsWith("?shellConversationRegression")) {
          if (/\/(ChannelView|ChannelCall)$/.test(source))
            return withQuery(source, importer, "shellConversationRegression");
          if (/\/CallStage$/.test(source)) return withQuery(source, importer, "shellStageRegression");
        }
        // the shell's stage: its real data and activities, with the stream fixture's call and tracks
        if (importer?.endsWith("?shellStageRegression")) {
          if (STAGE_MODULE.test(source)) return withQuery(source, importer, "shellStageRegression");
          if (
            source === "@livekit/components-react" ||
            /\/(LivekitContext|StreamViewers|ScreenShareContextMenu|ScreenShareSettingsPopover)$/.test(source)
          ) {
            return fileURLToPath(new URL("./tests/regression/stream-focus-contexts.tsx", import.meta.url));
          }
        }
        if (importer?.endsWith("?modernVoiceRegression")) {
          if (/\/ActivityLauncher$/.test(source) || STAGE_MODULE.test(source))
            return withQuery(source, importer, "modernVoiceRegression");
          if (
            source === "@livekit/components-react" ||
            /\/(useChannels|useConversations|usePermissions|useCurrentUser|useUsers|useDisplayName|useInstanceConfig|LivekitContext|ThemeContext|useOpenConversation|UserMenu|UserAvatar|CallAudioMenuItems|CallPopovers|ScreenShareContextMenu|ScreenShareSettingsPopover|SoundboardPopover|StreamViewers|ProfileView|model)$/.test(
              source,
            )
          ) {
            return fileURLToPath(new URL("./tests/regression/modern-voice-contexts.tsx", import.meta.url));
          }
        }
        if (importer?.endsWith("?streamFocusRegression")) {
          if (
            source === "@livekit/components-react" ||
            /\/(useChannels|useConversations|usePermissions|useCurrentUser|useUsers|useDisplayName|useInstanceConfig|LivekitContext|ThemeContext|useOpenConversation|UserMenu|UserAvatar|StreamViewers|ScreenShareContextMenu|ScreenShareSettingsPopover|ProfileView|model)$/.test(
              source,
            )
          ) {
            return fileURLToPath(new URL("./tests/regression/stream-focus-contexts.tsx", import.meta.url));
          }
          if (STAGE_MODULE.test(source)) return withQuery(source, importer, "streamFocusRegression");
        }
        if (importer?.endsWith("?screenCaptureRegression")) {
          if (/\/LivekitContext$/.test(source)) return withQuery(source, importer, "screenCaptureRegression");
          if (/\/(PreferencesContext|useInstanceConfig)$/.test(source)) {
            return fileURLToPath(new URL("./tests/regression/screen-capture-contexts.ts", import.meta.url));
          }
        }
        if (importer?.endsWith("?streamControlsRegression")) {
          // The call bar's activity children, and the stage's own hooks, must use the fixture's data context too.
          if (/\/ActivityLauncher$/.test(source) || STAGE_MODULE.test(source))
            return withQuery(source, importer, "streamControlsRegression");
          if (
            /\/(useChannels|useConversations|usePermissions|useCurrentUser|useUsers|useDisplayName|useInstanceConfig|LivekitContext|useOpenConversation|CallAudioMenuItems)$/.test(
              source,
            )
          ) {
            return fileURLToPath(new URL("./tests/regression/stream-controls-contexts.ts", import.meta.url));
          }
          if (
            /^\.\.?\/(CallPopovers|ScreenShareContextMenu|ScreenShareSettingsPopover|StreamStatsBadge|StreamViewers|UserAvatar)$/.test(
              source,
            )
          ) {
            return `${resolve(dirname(importer.split("?")[0]), `${source}.tsx`)}?streamControlsRegression`;
          }
        }
        if (
          importer?.endsWith("MicProcessorBridge.tsx?bridgeRegression") &&
          (source === "@livekit/components-react" || /\/LivekitContext$/.test(source))
        ) {
          return fileURLToPath(new URL("./tests/regression/voice-bridge-contexts.ts", import.meta.url));
        }
        if (/\/(AuthContext|SocketContext|PreferencesContext|LivekitContext)(\.tsx)?$/.test(source)) {
          return fileURLToPath(new URL("./tests/regression/contexts.ts", import.meta.url));
        }
      },
    }),
    react(),
    tailwindcss(),
  ],
  // The suite serves this build (vite preview), not the dev server: each test's
  // fresh browser context would otherwise fetch and compile hundreds of modules.
  // Every test still parses what its page loads, so whitespace and syntax are
  // minified: about 7% off the suite's time, and a quicker build. Names are
  // kept (esbuild.minifyIdentifiers), so stack traces and traces still read.
  build: {
    outDir: "dist-regression",
    emptyOutDir: true,
    minify: "esbuild",
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: { input: FIXTURES },
  },
  esbuild: { minifyIdentifiers: false },
  preview: { host: "127.0.0.1", port: 3107, strictPort: true },
  // `yarn vite --config vite.regression.config.ts`, to work on a fixture with reloads
  server: {
    host: "127.0.0.1",
    port: 3107,
    strictPort: true,
    // Each run tests a fixed snapshot. File-sync events can otherwise reload a
    // context module independently of its provider, splitting React identity.
    // Keep Vite's dependency scanner and websocket reload diagnostics active.
    watch: null,
    warmup: { clientFiles: ["./tests/regression/*.html"] },
  },
});
