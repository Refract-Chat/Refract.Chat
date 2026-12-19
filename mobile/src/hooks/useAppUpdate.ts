import { useCallback } from "react";
import * as Updates from "expo-updates";
import type { CurrentlyRunningInfo, Manifest, UpdateInfo } from "expo-updates";

export interface AppUpdateState {
  /** off in development builds, which load their JavaScript from Metro */
  enabled: boolean;
  running: CurrentlyRunningInfo;
  checking: boolean;
  downloading: boolean;
  /** 0 to 1 while downloading */
  progress: number | null;
  /** downloaded, and launched by the next restart */
  pending: UpdateInfo | null;
  checkedAt: Date | null;
  error: Error | null;
}

// shared by every user of the hook, so the screen and the bridge never check at once
let inFlight: Promise<void> | null = null;

async function checkAndFetch(): Promise<void> {
  try {
    const found = await Updates.checkForUpdateAsync();
    if (found.isAvailable) await Updates.fetchUpdateAsync();
  } catch {
    // useUpdates reports it as checkError or downloadError
  }
}

/**
 * The app's own update, as the desktop app's: what's running, where a newer
 * one is at, and the means to check now or restart into it. It reads
 * expo-updates' native state, so it also sees the check made at launch.
 */
export function useAppUpdate() {
  const updates = Updates.useUpdates();

  const state: AppUpdateState = {
    enabled: Updates.isEnabled,
    running: updates.currentlyRunning,
    checking: updates.isChecking,
    downloading: updates.isDownloading,
    progress: updates.downloadProgress ?? null,
    pending: updates.isUpdatePending ? (updates.downloadedUpdate ?? null) : null,
    checkedAt: updates.lastCheckForUpdateTimeSinceRestart ?? null,
    error: updates.checkError ?? updates.downloadError ?? null,
  };

  // the check's progress arrives through useUpdates
  const check = useCallback((): Promise<void> => {
    if (!Updates.isEnabled) return Promise.resolve();
    inFlight ??= checkAndFetch().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }, []);

  const install = useCallback(async () => {
    try {
      await Updates.reloadAsync();
    } catch (caught) {
      console.warn("couldn't restart into the update", caught);
    }
  }, []);

  return { state, check, install };
}

/** The JavaScript the app is running: what it was built with, or a downloaded update. */
export function runningLabel(running: CurrentlyRunningInfo): string {
  if (running.isEmbeddedLaunch) return "Built-in";
  return running.updateId ? `Update ${running.updateId.slice(0, 8)}` : "—";
}

/** The release an update was published as (its app config's version), if the manifest says. */
export function updateVersion(manifest: Partial<Manifest> | undefined): string | null {
  return (manifest && "extra" in manifest && manifest.extra?.expoClient?.version) || null;
}

/** A fingerprint runtime is a 40-character hash; the start of it is enough to tell builds apart. */
export function shortRuntime(runtime: string | undefined): string {
  if (!runtime) return "—";
  return /^[0-9a-f]{40}$/.test(runtime) ? runtime.slice(0, 12) : runtime;
}
