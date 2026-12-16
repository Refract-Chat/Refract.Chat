/**
 * Hotkeys: a key or mouse button, with the modifiers held with it, that runs
 * one of the call's controls in the desktop app from anywhere on the computer.
 * None is set until someone binds one. They are saved with the rest of the
 * preferences, so the shapes are checked here for the app and the API alike.
 *
 * Push to talk is not one of these: it is held rather than pressed, so it
 * stays a single key or button with the microphone settings.
 */

/** the controls a hotkey can run, in the order the settings screen lists them */
export const HOTKEY_ACTIONS = [
  "toggleMute",
  "toggleDeafen",
  "toggleCamera",
  "startStream",
  "endStream",
  "leaveCall",
] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];

/** the modifiers held with the key; absent means not held */
export interface IHotkeyModifiers {
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
}

/**
 * A key by its physical position (`KeyboardEvent.code`), so it keeps working
 * when the keyboard layout changes, or a mouse button other than the two used
 * to click. `label` is the whole combination as it was shown when bound.
 */
export type IHotkeyBinding = IHotkeyModifiers &
  ({ kind: "key"; code: string; label: string } | { kind: "mouse"; button: number; label: string });

export type IHotkeyBindings = Partial<Record<HotkeyAction, IHotkeyBinding>>;

export const MAX_HOTKEY_CODE_LENGTH = 32;
export const MAX_HOTKEY_LABEL_LENGTH = 64;
/** the highest `MouseEvent.button` taken */
export const MAX_HOTKEY_MOUSE_BUTTON = 15;

const MODIFIERS = ["ctrl", "alt", "shift", "meta"] as const;
const KEY_CODE = /^[A-Za-z][A-Za-z0-9]*$/;
/** a modifier is held with a key, never the key itself */
const MODIFIER_CODE = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

/** The binding, with nothing but its own fields, or null for anything that is not one. */
export function parseHotkeyBinding(value: unknown): IHotkeyBinding | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const binding = value as Record<string, unknown>;
  const { label } = binding;
  if (typeof label !== "string" || label.length === 0 || label.length > MAX_HOTKEY_LABEL_LENGTH) return null;
  const modifiers: IHotkeyModifiers = {};
  for (const modifier of MODIFIERS) {
    if (binding[modifier] === undefined || binding[modifier] === false) continue;
    if (binding[modifier] !== true) return null;
    modifiers[modifier] = true;
  }
  if (binding.kind === "key") {
    const { code } = binding;
    if (
      typeof code !== "string" ||
      code.length > MAX_HOTKEY_CODE_LENGTH ||
      !KEY_CODE.test(code) ||
      MODIFIER_CODE.test(code) ||
      code === "Escape"
    )
      return null;
    return { kind: "key", code, ...modifiers, label };
  }
  if (binding.kind === "mouse") {
    const { button } = binding;
    // the main and secondary buttons are for clicking, whatever is held with them
    if (
      typeof button !== "number" ||
      !Number.isInteger(button) ||
      button < 1 ||
      button > MAX_HOTKEY_MOUSE_BUTTON ||
      button === 2
    )
      return null;
    return { kind: "mouse", button, ...modifiers, label };
  }
  return null;
}

const isAction = (name: string): name is HotkeyAction => (HOTKEY_ACTIONS as readonly string[]).includes(name);

/** Saved hotkeys as the app uses them: anything unrecognised is left out. */
export function normalizeHotkeys(value: unknown): IHotkeyBindings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const bindings: IHotkeyBindings = {};
  for (const [action, saved] of Object.entries(value)) {
    const binding = isAction(action) ? parseHotkeyBinding(saved) : null;
    if (binding && isAction(action)) bindings[action] = binding;
  }
  return bindings;
}

/** Whether a value can be saved as hotkeys: known controls only, each with a binding. */
export function isHotkeyBindings(value: unknown): value is IHotkeyBindings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([action, binding]) => isAction(action) && parseHotkeyBinding(binding) !== null);
}

/** Whether two bindings are the same press: the same key or button with the same modifiers. */
export function sameHotkey(a: IHotkeyBinding | null | undefined, b: IHotkeyBinding | null | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "key" ? a.code !== (b as typeof a).code : a.button !== (b as typeof a).button) return false;
  return MODIFIERS.every((modifier) => !!a[modifier] === !!b[modifier]);
}
