/**
 * Hotkeys that work while the window is not focused.
 *
 * The page binds a key or mouse button, with the modifiers held with it, to
 * each of the call's controls (mute, deafen, the stream, and so on). A web
 * page only sees keys while it has focus, so the main process watches for
 * those presses with the same system input hook push to talk uses
 * (pushToTalk.ts), and tells the page which control was asked for. Only the
 * control's name ever leaves the main process: nothing about any key that is
 * not bound, nor which key ran it.
 *
 * Kept free of Electron and the native hook so it can be tested on its own.
 */

import { hookKeyName, hookMouseButton } from "./pushToTalk.js";

/** how many controls can be bound; the page has far fewer */
export const MAX_HOTKEYS = 16;

/** a control's name, as the page knows it: "toggleMute" */
const ACTION_NAME = /^[a-z][A-Za-z]{0,31}$/;

const CTRL = 1;
const ALT = 2;
const SHIFT = 4;
const META = 8;

/** what is held with the key, as one number, so a press is matched whole: Ctrl+M is not Ctrl+Shift+M */
export function modifierMask(held: { ctrl?: unknown; alt?: unknown; shift?: unknown; meta?: unknown }): number {
  return (
    (held.ctrl === true ? CTRL : 0) |
    (held.alt === true ? ALT : 0) |
    (held.shift === true ? SHIFT : 0) |
    (held.meta === true ? META : 0)
  );
}

/** the same, from one of the hook's events */
export function hookModifiers(event: {
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): number {
  return modifierMask({ ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey });
}

/** a hotkey as the hook is told to watch it: its own keycode names and button numbers */
export type HotkeyTarget = { action: string; modifiers: number } & (
  | { kind: "key"; keyName: string }
  | { kind: "mouse"; button: number }
);

/** a modifier is held with a key; alone it is not a hotkey */
const MODIFIER_KEYS = new Set(["Ctrl", "CtrlRight", "Alt", "AltRight", "Shift", "ShiftRight", "Meta", "MetaRight"]);

/** keys push to talk never takes, which a hotkey may with something held: the hook's name for each */
const EDITING_KEYS = new Map([
  ["Enter", "Enter"],
  ["Tab", "Tab"],
  ["Backspace", "Backspace"],
]);

/**
 * Check the hotkeys sent by the page, and turn them into what the hook
 * watches. Anything that does not fit is left out, and a control named twice
 * keeps its last binding.
 */
export function hotkeyTargets(value: unknown): HotkeyTarget[] {
  if (!Array.isArray(value)) return [];
  const targets = new Map<string, HotkeyTarget>();
  for (const entry of value.slice(0, MAX_HOTKEYS)) {
    if (!entry || typeof entry !== "object") continue;
    const { action, binding } = entry as { action?: unknown; binding?: unknown };
    if (typeof action !== "string" || !ACTION_NAME.test(action)) continue;
    if (!binding || typeof binding !== "object") continue;
    const press = binding as Record<string, unknown>;
    const modifiers = modifierMask(press);
    if (press.kind === "key" && typeof press.code === "string" && press.code.length <= 32) {
      // a key the hook has no name for (Pause, the media keys) is heard only by the page, while focused
      const keyName = hookKeyName(press.code) ?? EDITING_KEYS.get(press.code);
      if (keyName && !MODIFIER_KEYS.has(keyName)) targets.set(action, { action, modifiers, kind: "key", keyName });
    } else if (press.kind === "mouse" && typeof press.button === "number") {
      const button = hookMouseButton(press.button);
      if (button !== null) targets.set(action, { action, modifiers, kind: "mouse", button });
    }
  }
  return [...targets.values()];
}

/** a hotkey once its key's name has been resolved to the hook's keycode */
export type WatchedHotkey = { action: string; modifiers: number } & ({ keycode: number } | { button: number });

/**
 * Turns hook events into the controls asked for, each once per press. A
 * press counts only while the page is not hearing keys itself - when it is,
 * the page runs the hotkey - and a key held down repeats without running its
 * control again.
 */
export class HotkeyTracker {
  private watched: WatchedHotkey[] = [];
  private heldKeys = new Set<number>();

  constructor(private readonly send: (action: string) => void) {}

  /** whether anything is bound, and so whether the hook is needed for it */
  get active(): boolean {
    return this.watched.length > 0;
  }

  /** the controls being listened for, which is what the page is told works while unfocused */
  get actions(): string[] {
    return this.watched.map((hotkey) => hotkey.action);
  }

  watch(hotkeys: WatchedHotkey[]): void {
    this.watched = hotkeys;
    this.heldKeys.clear();
  }

  keyDown(keycode: number, modifiers: number, focused: boolean) {
    const bound = this.watched.filter((hotkey) => "keycode" in hotkey && hotkey.keycode === keycode);
    if (bound.length === 0 || this.heldKeys.has(keycode)) return;
    // remembered whoever handles it, so its repeats do nothing if focus moves while it is held
    this.heldKeys.add(keycode);
    if (focused) return;
    for (const hotkey of bound) if (hotkey.modifiers === modifiers) this.send(hotkey.action);
  }

  keyUp(keycode: number) {
    this.heldKeys.delete(keycode);
  }

  mouseDown(button: unknown, modifiers: number, focused: boolean) {
    if (focused) return;
    for (const hotkey of this.watched) {
      if ("button" in hotkey && hotkey.button === button && hotkey.modifiers === modifiers) this.send(hotkey.action);
    }
  }
}
