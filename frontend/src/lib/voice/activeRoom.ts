import { useSyncExternalStore } from "react";
import type { Room } from "livekit-client";

/**
 * The call's room, once it is up, for the surfaces that draw it (the stage,
 * the floating stream player). The room bridge (components/LiveKitBridge)
 * sets it; each surface hands it to livekit's components through
 * components/CallRoomProvider. Kept apart from livekit itself, so the app
 * can know whether there is a room without loading it.
 */
let room: Room | undefined;
const listeners = new Set<() => void>();

export function setActiveRoom(next: Room | null | undefined): void {
  if ((next ?? undefined) === room) return;
  room = next ?? undefined;
  listeners.forEach((listener) => listener());
}

export function useActiveRoom(): Room | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => room,
  );
}
