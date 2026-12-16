import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";

import { electronAPI } from "../lib/electron";
import { localControlLink } from "../lib/localControlLink";

// everything it does, loaded only once local control is switched on
const LocalControlRunner = lazy(() => import("./LocalControlRunner"));

/**
 * The page's end of the desktop app's local control (Stream Deck Control,
 * electron/src/main/localControl.ts): programs on the same computer, such as a Stream
 * Deck plugin, doing what the call bar does, joining a voice channel, playing
 * soundboard sounds and opening the newest unread conversation.
 *
 * The desktop app owns the socket and checks every command; this hears only
 * whether local control is on, and whether a program is holding push to talk
 * or push to mute (lib/localControlLink, which the call's microphone reads).
 * While it is off, which it is unless the person switched it on, that is all:
 * nothing is reported, nothing is loaded, and the part that does the work
 * (LocalControlRunner) is not even fetched.
 *
 * Rendered once, in the desktop app only, beside HotkeysBridge.
 */
export function LocalControlBridge(): ReactNode {
  const enabled = useSyncExternalStore(localControlLink.subscribe, localControlLink.isEnabled);

  useEffect(() => {
    // the answer to the question is overtaken by any change heard since it was asked
    let asking = true;
    void electronAPI.getLocalControl().then((on) => {
      if (asking) localControlLink.setEnabled(on);
    });
    const stopEnabled = electronAPI.onLocalControl((on) => {
      asking = false;
      localControlLink.setEnabled(on);
    });
    const stopHolds = electronAPI.onLocalControlHolds((held) => localControlLink.setClientHolds(held));
    return () => {
      asking = false;
      stopEnabled();
      stopHolds();
      localControlLink.reset();
    };
  }, []);

  return enabled ? (
    <Suspense fallback={null}>
      <LocalControlRunner />
    </Suspense>
  ) : null;
}
