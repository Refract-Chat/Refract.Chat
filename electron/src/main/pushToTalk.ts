/**
 * Push to talk while the window is not focused.
 *
 * A web page only sees keys while it has focus, so the main process listens
 * to the operating system instead (uiohook-napi) - but only for the one key
 * or button bound to push to talk, and only while push to talk is on. Nothing
 * about any other key ever leaves the main process.
 *
 * Kept free of Electron and the native hook so it can be tested on its own.
 */

/** a binding as the page describes it: a KeyboardEvent.code, or a MouseEvent.button */
export type PushToTalkBinding = { kind: "key"; code: string } | { kind: "mouse"; button: number };

/** what the hook is told to watch: its own keycode names and button numbers */
export type HookTarget = { kind: "key"; keyName: string } | { kind: "mouse"; button: number };

const NAMED_KEYS = new Map<string, string>(
  Object.entries({
    Space: "Space",
    CapsLock: "CapsLock",
    PageUp: "PageUp",
    PageDown: "PageDown",
    End: "End",
    Home: "Home",
    ArrowLeft: "ArrowLeft",
    ArrowUp: "ArrowUp",
    ArrowRight: "ArrowRight",
    ArrowDown: "ArrowDown",
    Insert: "Insert",
    Delete: "Delete",
    Semicolon: "Semicolon",
    Equal: "Equal",
    Comma: "Comma",
    Minus: "Minus",
    Period: "Period",
    Slash: "Slash",
    Backquote: "Backquote",
    BracketLeft: "BracketLeft",
    Backslash: "Backslash",
    BracketRight: "BracketRight",
    Quote: "Quote",
    NumLock: "NumLock",
    ScrollLock: "ScrollLock",
    PrintScreen: "PrintScreen",
    ControlLeft: "Ctrl",
    ControlRight: "CtrlRight",
    AltLeft: "Alt",
    AltRight: "AltRight",
    ShiftLeft: "Shift",
    ShiftRight: "ShiftRight",
    MetaLeft: "Meta",
    MetaRight: "MetaRight",
    NumpadMultiply: "NumpadMultiply",
    NumpadAdd: "NumpadAdd",
    NumpadSubtract: "NumpadSubtract",
    NumpadDecimal: "NumpadDecimal",
    NumpadDivide: "NumpadDivide",
    NumpadEnter: "NumpadEnter",
  }),
);

/** the hook's name for a KeyboardEvent.code, or null for a key it cannot watch */
export function hookKeyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  // a Map, so a code like "toString" finds nothing inherited
  return NAMED_KEYS.get(code) ?? null;
}

/**
 * The hook's number for a MouseEvent.button. The page counts from 0 (left,
 * middle, right, back, forward); the hook from 1 (left, right, middle, back,
 * forward). Left and right are never push to talk.
 */
export function hookMouseButton(button: number): number | null {
  if (!Number.isInteger(button) || button < 0 || button > 15 || button === 0 || button === 2) return null;
  if (button === 1) return 3;
  return button + 1;
}

/** check a binding sent by the page, and turn it into what the hook watches; null turns it off */
export function hookTarget(value: unknown): HookTarget | null {
  if (!value || typeof value !== "object") return null;
  const binding = value as Partial<PushToTalkBinding> & Record<string, unknown>;
  if (binding.kind === "key" && typeof binding.code === "string" && binding.code.length <= 32) {
    const keyName = hookKeyName(binding.code);
    return keyName ? { kind: "key", keyName } : null;
  }
  if (binding.kind === "mouse" && typeof binding.button === "number") {
    const button = hookMouseButton(binding.button);
    return button === null ? null : { kind: "mouse", button };
  }
  return null;
}

/**
 * Whether the page hears keys itself: its window is focused and the keyboard
 * is in Refract's own frame. An activity's frame holding it keeps them from
 * the page, so the hook's press is needed then, as it is in the background.
 */
export function pageHearsKeys(windowFocused: boolean, focusedFrame: { parent: unknown } | null | undefined): boolean {
  return windowFocused && !focusedFrame?.parent;
}

/**
 * Turns hook events into pressed and released, sending each change once.
 * Presses only count while the window is not focused - when it is, the page
 * sees the key itself - but a release always counts, so a key held while
 * focus moves never leaves the microphone open.
 */
export class PushToTalkTracker {
  private pressed = false;
  private held = false;
  private keycode: number | null = null;
  private button: number | null = null;

  constructor(private readonly send: (pressed: boolean) => void) {}

  /** watch a hook keycode or button (resolved from a HookTarget), or nothing */
  watch(target: { keycode: number } | { button: number } | null): void {
    this.release();
    this.keycode = target && "keycode" in target ? target.keycode : null;
    this.button = target && "button" in target ? target.button : null;
  }

  keyDown(keycode: number, focused: boolean) {
    if (keycode === this.keycode) this.press(focused);
  }
  keyUp(keycode: number) {
    if (keycode === this.keycode) this.release();
  }
  mouseDown(button: unknown, focused: boolean) {
    if (button === this.button) this.press(focused);
  }
  mouseUp(button: unknown) {
    if (button === this.button) this.release();
  }

  release() {
    const wasHeld = this.held;
    this.held = false;
    this.pressed = false;
    if (wasHeld) this.send(false);
  }

  private press(focused: boolean) {
    // The page handles focused presses, but may lose focus before release.
    // Remember every physical press so that its release always reaches it.
    this.held = true;
    if (focused || this.pressed) return;
    this.pressed = true;
    this.send(true);
  }
}
