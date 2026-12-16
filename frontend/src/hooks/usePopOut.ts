import { useCallback, useSyncExternalStore } from "react";
import { toast } from "sonner";

import {
  canPopOut,
  MAX_POP_OUTS,
  popOutKey,
  popOuts,
  type PopOut,
  type PopOutSize,
  type PopOutTarget,
} from "../lib/popOut";

/** every pop-out window open */
export function usePopOuts(): readonly PopOut[] {
  return useSyncExternalStore(popOuts.subscribe, popOuts.list);
}

/**
 * Popping one thing out (lib/popOut.ts): whether this app can, its window if
 * it is out, and opening, focusing and closing that window. Null `target` is
 * nothing to pop out.
 */
export function usePopOut(target: PopOutTarget | null, title: string, size: PopOutSize) {
  const key = target ? popOutKey(target) : null;
  const popped = useSyncExternalStore(popOuts.subscribe, () => (key ? popOuts.find(key) : null));
  // the target is new every render; its key says whether it changed
  const targetKey = key;
  const open = useCallback(async () => {
    if (!target) return;
    const result = await popOuts.open(target, { title, ...size });
    if (result === "limit") toast.error(`Up to ${MAX_POP_OUTS} windows can be popped out at once. Close one first.`);
    else if (result === "failed") toast.error("The window couldn't be opened.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, title, size.width, size.height]);
  const close = useCallback(() => {
    if (key) popOuts.close(key);
  }, [key]);
  const focus = useCallback(() => popped?.window.focus(), [popped]);
  return { available: !!target && canPopOut(), popped, open, close, focus };
}
