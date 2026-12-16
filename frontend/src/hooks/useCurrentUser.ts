import { useCallback, useRef } from "react";
import type { IUserOwn, IUserStatus } from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";

/**
 * The signed-in user, as AuthContext holds it. Their own status lives on this
 * record too: a status set here or on another device is written back to it.
 */
export function useCurrentUser(): IUserOwn | null {
  return useAuth().user;
}

/** this user's own status; offline until it is known */
export function useOwnStatus(): IUserStatus {
  return useCurrentUser()?.activeStatus ?? "offline";
}

/** for socket handlers: whether this user is on do not disturb, as of the last render */
export function useIsDoNotDisturb(): () => boolean {
  const user = useCurrentUser();
  const latest = useRef(user);
  latest.current = user;
  return useCallback(() => latest.current?.activeStatus === "dnd", []);
}
