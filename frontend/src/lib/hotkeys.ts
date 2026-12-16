import { sameHotkey, type HotkeyAction, type IHotkeyBinding, type IHotkeyBindings } from "@refract-chat/sdk";

import { electronAPI, type ElectronHotkey } from "./electron.ts";
import { keyLabel, mouseLabel } from "./pushToTalk.ts";

/**
 * Hotkeys for the call's controls, in the desktop app: what each control is
 * called, how a press is read into a binding and matched against one, and the
 * one place the desktop app is told what to listen for while its window is not
 * focused. The bindings themselves are a preference (`hotkeys`, in the SDK).
 *
 * Kept free of React so it can be tested on its own.
 */

export const HOTKEY_CONTROLS: { action: HotkeyAction; label: string; description: string }[] = [
  { action: "toggleMute", label: "Toggle mute", description: "Mute or unmute your microphone." },
  { action: "toggleDeafen", label: "Toggle deafen", description: "Stop or start hearing the call." },
  { action: "toggleCamera", label: "Toggle camera", description: "Turn your camera on or off." },
  {
    action: "startStream",
    label: "Start stream",
    description: "Bring Refract.Chat forward to choose a screen or window to share.",
  },
  { action: "endStream", label: "End stream", description: "Stop sharing your screen." },
  { action: "leaveCall", label: "Disconnect", description: "Leave the call you are in." },
];

type Modifiers = Pick<IHotkeyBinding, "ctrl" | "alt" | "shift" | "meta">;
type HeldModifiers = { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean };

/** keys that are held with another, and so are never the key of a hotkey themselves */
const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;
/** left to their usual job unless something is held with them */
const PLAIN_KEYS_KEPT = new Set(["Enter", "Tab", "Backspace"]);

function heldModifiers(event: HeldModifiers): Modifiers {
  return {
    ...(event.ctrlKey ? { ctrl: true } : {}),
    ...(event.altKey ? { alt: true } : {}),
    ...(event.shiftKey ? { shift: true } : {}),
    ...(event.metaKey ? { meta: true } : {}),
  };
}

/** the system the desktop app is running on, for what its keys are called; none in a browser */
const currentPlatform = () => (typeof window === "undefined" ? null : electronAPI.getPlatform());

/** what the Meta key is called on this computer */
function metaName(platform: string | null) {
  return platform === "darwin" ? "Cmd" : platform === "win32" ? "Win" : "Meta";
}

/** the whole combination as it is shown: "Ctrl + Shift + M" */
export function hotkeyLabel(modifiers: Modifiers, key: string, platform = currentPlatform()): string {
  return [
    modifiers.ctrl && "Ctrl",
    modifiers.alt && (platform === "darwin" ? "Option" : "Alt"),
    modifiers.shift && "Shift",
    modifiers.meta && metaName(platform),
    key,
  ]
    .filter(Boolean)
    .join(" + ");
}

/**
 * The hotkey a key press makes, or null while only modifiers are down or for a
 * key that is not bound: Escape cancels binding, and Enter, Tab and Backspace
 * keep their usual job unless something is held with them.
 */
export function hotkeyFromKey(
  event: HeldModifiers & { code: string; key: string },
  platform = currentPlatform(),
): IHotkeyBinding | null {
  if (!event.code || event.code === "Escape" || MODIFIER_CODES.test(event.code)) return null;
  const modifiers = heldModifiers(event);
  if (PLAIN_KEYS_KEPT.has(event.code) && !modifiers.ctrl && !modifiers.alt && !modifiers.meta) return null;
  // by position for letters and digits: with Shift or AltGr held, `key` is another character
  const key = /^Key[A-Z]$/.test(event.code)
    ? event.code.slice(3)
    : /^Digit[0-9]$/.test(event.code)
      ? event.code.slice(5)
      : keyLabel(event.code, event.key);
  return { kind: "key", code: event.code, ...modifiers, label: hotkeyLabel(modifiers, key, platform) };
}

/** the main and secondary buttons are for clicking, so only the rest can be bound */
export function hotkeyFromMouse(
  event: HeldModifiers & { button: number },
  platform = currentPlatform(),
): IHotkeyBinding | null {
  if (event.button === 0 || event.button === 2) return null;
  const modifiers = heldModifiers(event);
  return {
    kind: "mouse",
    button: event.button,
    ...modifiers,
    label: hotkeyLabel(modifiers, mouseLabel(event.button), platform),
  };
}

function modifiersMatch(binding: IHotkeyBinding, event: HeldModifiers) {
  return (
    !!binding.ctrl === event.ctrlKey &&
    !!binding.alt === event.altKey &&
    !!binding.shift === event.shiftKey &&
    !!binding.meta === event.metaKey
  );
}

/** the control a key press asks for: the same key, with exactly the modifiers it was bound with */
export function hotkeyForKey(bindings: IHotkeyBindings, event: HeldModifiers & { code: string }): HotkeyAction | null {
  for (const [action, binding] of Object.entries(bindings) as [HotkeyAction, IHotkeyBinding][]) {
    if (binding.kind === "key" && binding.code === event.code && modifiersMatch(binding, event)) return action;
  }
  return null;
}

export function hotkeyForMouse(
  bindings: IHotkeyBindings,
  event: HeldModifiers & { button: number },
): HotkeyAction | null {
  for (const [action, binding] of Object.entries(bindings) as [HotkeyAction, IHotkeyBinding][]) {
    if (binding.kind === "mouse" && binding.button === event.button && modifiersMatch(binding, event)) return action;
  }
  return null;
}

/**
 * Whether the key types something in a text box. Such a hotkey is left alone
 * while a text box has the keyboard, or binding M would mute you every time
 * you typed a word with an M in it. Ctrl, Alt and Meta make it a shortcut.
 */
export function hotkeyTypes(binding: IHotkeyBinding): boolean {
  if (binding.kind !== "key" || binding.ctrl || binding.alt || binding.meta) return false;
  return (
    /^(Key|Digit|Numpad)/.test(binding.code) ||
    ["Space", "Enter", "Tab", "Backspace", "Delete", "Home", "End"].includes(binding.code) ||
    /^(Arrow|Page|Bracket|Semicolon|Quote|Comma|Period|Slash|Backslash|Backquote|Minus|Equal)/.test(binding.code)
  );
}

/** the bindings with `binding` given to `action`, and taken from any other control that had the same press */
export function assignHotkey(
  bindings: IHotkeyBindings,
  action: HotkeyAction,
  binding: IHotkeyBinding | null,
): IHotkeyBindings {
  const next: IHotkeyBindings = {};
  for (const [other, held] of Object.entries(bindings) as [HotkeyAction, IHotkeyBinding][]) {
    if (other !== action && !sameHotkey(held, binding)) next[other] = held;
  }
  if (binding) next[action] = binding;
  return next;
}

/** what the desktop app is told to listen for: each control and its press, without the label */
export function desktopHotkeys(bindings: IHotkeyBindings): ElectronHotkey[] {
  return (Object.entries(bindings) as [HotkeyAction, IHotkeyBinding][]).map(([action, binding]) => {
    const { label: _label, ...press } = binding;
    return { action, binding: press };
  });
}

/**
 * Which hotkeys the desktop app hears while its window is not focused, as it
 * last answered: the controls it was asked to listen for, and those it is
 * listening for. Null with nothing bound, or before it has answered. A control
 * asked for and not heard works only while the window has the keyboard: none
 * are heard where the system refuses the input hook, and a few keys (Pause,
 * the media keys) are ones the hook cannot watch. HotkeysBridge sets it, and
 * the settings screen reads it.
 */
export interface HeardHotkeys {
  asked: readonly string[];
  heard: readonly string[];
}
let heardEverywhere: HeardHotkeys | null = null;
const statusListeners = new Set<() => void>();
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);
export const globalHotkeys = {
  get: () => heardEverywhere,
  set(next: HeardHotkeys | null) {
    const same =
      next === null || heardEverywhere === null
        ? next === heardEverywhere
        : sameList(next.asked, heardEverywhere.asked) && sameList(next.heard, heardEverywhere.heard);
    if (same) return;
    heardEverywhere = next;
    statusListeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    statusListeners.add(listener);
    return () => void statusListeners.delete(listener);
  },
};
