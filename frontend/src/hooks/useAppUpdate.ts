import { useCallback, useEffect, useState } from "react";
import { electronAPI, type AppUpdateState } from "../lib/electron";

// how many mounted pages show the update in full (the desktop app settings)
let pagesShowingUpdate = 0;

/** whether the desktop app settings are open, which already offer the restart */
export function isAppUpdateShown(): boolean {
  return pagesShowingUpdate > 0;
}

/**
 * The desktop app's own update: the running version, where the update is at,
 * and the means to check now or restart into it. State is null in the browser
 * and in desktop builds too old to report updates. `shown` marks a page that
 * shows the update in full, while it is mounted.
 */
export function useAppUpdate({ shown = false } = {}) {
  const [state, setState] = useState<AppUpdateState | null>(null);

  useEffect(() => {
    if (!shown) return;
    pagesShowingUpdate++;
    return () => {
      pagesShowingUpdate--;
    };
  }, [shown]);

  useEffect(() => {
    if (!electronAPI.hasAppUpdates()) return;
    let active = true;
    const stop = electronAPI.onUpdateState((next) => setState(next));
    void electronAPI.getUpdateState().then((initial) => {
      // a status heard in the meantime is newer than this one
      if (active && initial) setState((current) => current ?? initial);
    });
    return () => {
      active = false;
      stop();
    };
  }, []);

  // the check's progress arrives as status events
  const check = useCallback(() => void electronAPI.checkForUpdates(), []);

  const install = useCallback(() => electronAPI.installUpdate(), []);

  return { state, check, install };
}
