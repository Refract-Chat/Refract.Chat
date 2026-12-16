import type { ReactNode } from "react";
import { RoomContext } from "@livekit/components-react";

import { useActiveRoom } from "../lib/voice/activeRoom";

/**
 * The call's room, for livekit's hooks and components below. Each call surface
 * provides it for itself, rather than the whole app, so livekit loads with the
 * first call instead of with the page.
 */
export function CallRoomProvider({ children }: { children: ReactNode }) {
  const room = useActiveRoom();
  return <RoomContext.Provider value={room}>{children}</RoomContext.Provider>;
}
