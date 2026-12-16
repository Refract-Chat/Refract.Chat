import { electronAPI, type ElectronPushToTalkBinding } from "./electron.ts";

/**
 * Push to talk from the desktop app while its window is not focused.
 *
 * The call and the settings screen's microphone test can both be listening at
 * once, but the app watches one binding, so they share it here: the binding is
 * set while anyone is subscribed and cleared when the last one leaves.
 */

type Listener = (pressed: boolean) => void;

const listeners = new Set<Listener>();
let stopListening: (() => void) | null = null;
let boundKey: string | null = null;
let bound: Promise<boolean> = Promise.resolve(false);

/**
 * Hear presses of `binding` made while the window is not focused. `active`
 * resolves to whether that works here - false in a browser, an older desktop
 * build, or where the system refused the input hook.
 */
export function subscribeGlobalPushToTalk(
  binding: ElectronPushToTalkBinding,
  listener: Listener,
): { active: Promise<boolean>; unsubscribe: () => void } {
  if (!electronAPI.hasGlobalPushToTalk()) return { active: Promise.resolve(false), unsubscribe: () => {} };

  listeners.add(listener);
  stopListening ??= electronAPI.onPushToTalk((pressed) => listeners.forEach((each) => each(pressed)));

  const key = JSON.stringify(binding);
  if (key !== boundKey) {
    boundKey = key;
    bound = electronAPI.setPushToTalkBinding(binding);
  }

  let subscribed = true;
  return {
    active: bound,
    unsubscribe: () => {
      if (!subscribed) return;
      subscribed = false;
      listeners.delete(listener);
      if (listeners.size > 0) return;
      stopListening?.();
      stopListening = null;
      boundKey = null;
      bound = Promise.resolve(false);
      void electronAPI.setPushToTalkBinding(null);
    },
  };
}
