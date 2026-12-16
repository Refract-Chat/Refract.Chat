import { useEffect, useRef, useState } from "react";

import type { PushToTalkBinding } from "../lib/micPipeline";
import { subscribeGlobalPushToTalk } from "../lib/globalPushToTalk";
import { isEditableTarget, isRecordingBinding, subscribeFramePushToTalk, typesCharacter } from "../lib/pushToTalk";

/**
 * Whether the push to talk key is held, reported through onChange as it
 * happens and returned for display. Push to mute's key is held the same way,
 * so it is listened for with this too: the two belong to different input
 * modes, and only the one in use is ever enabled.
 *
 * A web page only sees keys while it has focus. In a browser this therefore
 * works only while the app is the focused window, and losing focus counts as
 * letting go - the key coming up would be missed - rather than leaving the
 * microphone open. For push to mute that ends the mute, which is why its
 * setting says a browser only hears the key while focused. The desktop app
 * also hears the key while it is in the background (lib/globalPushToTalk),
 * and then losing focus changes nothing.
 *
 * An activity's frame with the keyboard is the window losing focus too, as
 * far as the app can tell; its page passes the key back instead
 * (subscribeFramePushToTalk), and the desktop app hears it as well.
 *
 * Listeners are on the window in the capture phase, so a component stopping a
 * key event for its own use cannot swallow the release.
 *
 * `heldElsewhere` is one more finger on the key, from outside the page: a
 * program holding it through the desktop app's local control
 * (lib/localControlLink). It needs no binding at all, and combines with the
 * bound key: held while either is down.
 */
export function usePushToTalk(
  binding: PushToTalkBinding | null,
  enabled: boolean,
  onChange?: (pressed: boolean) => void,
  heldElsewhere = false,
): boolean {
  const [pressed, setPressed] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const heldElsewhereRef = useRef(heldElsewhere);
  heldElsewhereRef.current = heldElsewhere;
  // set while enabled: works out again whether it is held, after a hold from elsewhere changed
  const refresh = useRef<(() => void) | null>(null);

  const kind = binding?.kind;
  const code = binding?.kind === "key" ? binding.code : null;
  const button = binding?.kind === "mouse" ? binding.button : null;
  const blockedInText = binding ? typesCharacter(binding) : false;

  useEffect(() => {
    // the bound key or button is down, and what was last reported with any hold from elsewhere
    let keyDown = false;
    let down = false;
    const report = (next: boolean) => {
      if (down === next) return;
      down = next;
      setPressed(next);
      onChangeRef.current?.(next);
    };
    const update = () => report(keyDown || heldElsewhereRef.current);
    const set = (next: boolean) => {
      keyDown = next;
      update();
    };

    if (!enabled) return;
    refresh.current = update;
    // a hold from elsewhere already down when this starts counts from now
    update();
    // nothing bound: only a hold from elsewhere can press it
    if (!kind) {
      return () => {
        refresh.current = null;
        report(false);
      };
    }

    // the desktop app reports presses made while its window is in the background
    let heardUnfocused = false;
    const global = subscribeGlobalPushToTalk(
      kind === "key" ? { kind: "key", code: code! } : { kind: "mouse", button: button! },
      (pressed) => {
        if (!pressed || !isRecordingBinding()) set(pressed);
      },
    );
    void global.active.then((active) => {
      heardUnfocused = active;
    });
    const unsubscribeFrame = subscribeFramePushToTalk((pressed) => {
      if (!pressed || !isRecordingBinding()) set(pressed);
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (kind !== "key" || event.code !== code || event.repeat || isRecordingBinding()) return;
      if (blockedInText && isEditableTarget(event.target)) return;
      set(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (kind === "key" && event.code === code) set(false);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (kind !== "mouse" || event.button !== button || isRecordingBinding()) return;
      // the back and forward buttons would otherwise navigate the app
      event.preventDefault();
      set(true);
    };
    const onMouseUp = (event: MouseEvent) => {
      if (kind !== "mouse" || event.button !== button) return;
      event.preventDefault();
      set(false);
    };
    // without the desktop app's help a release made elsewhere would be missed
    const release = () => {
      if (!heardUnfocused) set(false);
    };
    const onVisibilityChange = () => {
      if (document.hidden) release();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      global.unsubscribe();
      unsubscribeFrame();
      refresh.current = null;
      report(false);
    };
  }, [enabled, kind, code, button, blockedInText]);

  useEffect(() => {
    refresh.current?.();
  }, [heldElsewhere]);

  return pressed;
}
