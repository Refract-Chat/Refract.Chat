import type { PushToTalkBinding } from "./micPipeline";

/** names for keys whose `key` is not something you can show */
const KEY_LABELS: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  CapsLock: "Caps Lock",
  Enter: "Enter",
  Backspace: "Backspace",
  ShiftLeft: "Left Shift",
  ShiftRight: "Right Shift",
  ControlLeft: "Left Ctrl",
  ControlRight: "Right Ctrl",
  AltLeft: "Left Alt",
  AltRight: "Right Alt",
  MetaLeft: "Left Meta",
  MetaRight: "Right Meta",
  ContextMenu: "Menu",
  Insert: "Insert",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "Page Up",
  PageDown: "Page Down",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ScrollLock: "Scroll Lock",
  Pause: "Pause",
  NumLock: "Num Lock",
  PrintScreen: "Print Screen",
};

const MOUSE_LABELS: Record<number, string> = {
  1: "Middle Click",
  3: "Mouse 4",
  4: "Mouse 5",
};

/** keys kept for their usual job: Escape cancels binding, and the rest would get in the way everywhere */
const UNBINDABLE_KEYS = new Set(["Escape", "Enter", "Tab", "Backspace"]);

/** what a key is called where it is shown: its name, or the character it types */
export function keyLabel(code: string, key: string): string {
  const printable = key.length === 1 && key !== " ";
  return KEY_LABELS[code] ?? (printable ? key.toUpperCase() : code.replace(/^Numpad/, "Num "));
}

export function mouseLabel(button: number): string {
  return MOUSE_LABELS[button] ?? `Mouse ${button + 1}`;
}

export function keyBinding(event: KeyboardEvent): PushToTalkBinding | null {
  if (!event.code || UNBINDABLE_KEYS.has(event.code)) return null;
  return { kind: "key", code: event.code, label: keyLabel(event.code, event.key) };
}

/** the main and secondary buttons are for clicking, so only the rest can be bound */
export function mouseBinding(event: MouseEvent): PushToTalkBinding | null {
  if (event.button === 0 || event.button === 2) return null;
  return { kind: "mouse", button: event.button, label: mouseLabel(event.button) };
}

/**
 * Whether the key types something in a text box. Those only work as push to
 * talk outside text boxes, or binding V would transmit every time you typed a
 * word with a V in it.
 */
export function typesCharacter(binding: PushToTalkBinding): boolean {
  return (
    binding.kind === "key" &&
    (/^(Key|Digit)/.test(binding.code) || binding.label.length === 1 || binding.code === "Space")
  );
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(target.type);
  }
  return false;
}

/**
 * Presses an activity's page passes back (ActivityFrame). Keys pressed in a
 * frame never reach the app's window, so while one has the keyboard this is
 * the only way the call hears push to talk.
 */
const framePresses = new Set<(pressed: boolean) => void>();
export function reportFramePushToTalk(pressed: boolean) {
  framePresses.forEach((listener) => listener(pressed));
}
export function subscribeFramePushToTalk(listener: (pressed: boolean) => void): () => void {
  framePresses.add(listener);
  return () => void framePresses.delete(listener);
}

// While the settings screen is waiting for a new binding, the key pressed is
// for that, not for talking.
let recordingBinding = false;
export const setRecordingBinding = (on: boolean) => {
  recordingBinding = on;
};
export const isRecordingBinding = () => recordingBinding;
