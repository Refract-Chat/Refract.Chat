import { useCallback, useEffect, useState } from "react";
import { electronAPI, type AppUpdateState } from "../lib/electron";

/**
 * The desktop app's own update: the running version, where the update is at,
 * and the means to check now or restart into it. State is null in the browser
 * and in desktop builds too old to report updates.
 */
export function useAppUpdate() {
  const [state, setState] = useState<AppUpdateState | null>(null);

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
