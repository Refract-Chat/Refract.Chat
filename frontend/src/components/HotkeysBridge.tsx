import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { normalizeHotkeys, type HotkeyAction } from "@refract-chat/sdk";

import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { electronAPI } from "../lib/electron";
import { desktopHotkeys, globalHotkeys, hotkeyForKey, hotkeyForMouse, hotkeyTypes } from "../lib/hotkeys";
import { isEditableTarget, isRecordingBinding } from "../lib/pushToTalk";

/**
 * Runs the call's controls from the hotkeys bound to them (the `hotkeys`
 * preference), in the desktop app.
 *
 * A web page only sees keys while it has focus, so there are two ears: this
 * page for presses made while its window has the keyboard, and the desktop
 * app's input hook for every other (electron/src/main/hotkeys.ts), which sends back
 * only the control asked for. A press is heard by one of them, never both.
 *
 * A control that does not apply right now - mute outside a call, ending a
 * stream that is not running - does nothing.
 */
export function HotkeysBridge(): null {
  const { preferences } = usePreferences();
  const call = useLivekit();
  const bindings = useMemo(() => normalizeHotkeys(preferences.hotkeys), [preferences.hotkeys]);
  // read when a hotkey is pressed, so the listeners are not set up again as the call changes
  const latest = useRef(call);
  latest.current = call;

  const run = useRef((action: string) => {
    const now = latest.current;
    switch (action as HotkeyAction) {
      case "toggleMute":
        if (now.isConnected) void now.toggleMicrophone();
        break;
      case "toggleDeafen":
        if (now.isConnected) now.toggleDeafen();
        break;
      case "toggleCamera":
        if (now.isConnected) void now.toggleCamera();
        break;
      case "startStream":
        if (!now.isConnected || now.isScreenSharing) break;
        // choosing what to share happens in the app's own window
        electronAPI.focusWindow();
        void now
          .startScreenShare()
          .catch((error) => toast.error(error instanceof Error ? error.message : "Could not start screen sharing."));
        break;
      case "endStream":
        if (now.isScreenSharing) void now.stopScreenShare();
        break;
      case "leaveCall":
        if (now.connectedChannelId !== null) now.leaveRTC();
        break;
    }
  }).current;

  // while the window is not focused: the desktop app listens, and says which control
  useEffect(() => {
    if (!electronAPI.hasGlobalHotkeys()) return;
    const bound = desktopHotkeys(bindings);
    let current = true;
    void electronAPI.setHotkeys(bound).then((heard) => {
      if (current) globalHotkeys.set(bound.length > 0 ? { asked: bound.map((hotkey) => hotkey.action), heard } : null);
    });
    if (bound.length === 0) return;
    const stop = electronAPI.onHotkey((action) => {
      if (!isRecordingBinding()) run(action);
    });
    return () => {
      current = false;
      stop();
    };
  }, [bindings, run]);

  // signing out, or the app closing its account, leaves nothing listening
  useEffect(
    () => () => {
      if (!electronAPI.hasGlobalHotkeys()) return;
      globalHotkeys.set(null);
      void electronAPI.setHotkeys([]);
    },
    [],
  );

  // while the window has the keyboard: in the capture phase, ahead of anything that would use the key
  useEffect(() => {
    if (!electronAPI.isElectron() || Object.keys(bindings).length === 0) return;
    let swallowButton: number | null = null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isRecordingBinding()) return;
      const action = hotkeyForKey(bindings, event);
      if (!action) return;
      if (hotkeyTypes(bindings[action]!) && isEditableTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) run(action);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (isRecordingBinding()) return;
      const action = hotkeyForMouse(bindings, event);
      if (!action) return;
      // the back and forward buttons would otherwise navigate the app
      event.preventDefault();
      swallowButton = event.button;
      run(action);
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== swallowButton) return;
      swallowButton = null;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
    };
  }, [bindings, run]);

  return null;
}
