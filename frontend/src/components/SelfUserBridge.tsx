import { useEffect } from "react";
import { SocketEventType, type IUserOwn, type IUserProfileUpdatedEvent } from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";
import { useSocket } from "../contexts/SocketContext";
import { userStore } from "../lib/stores/userStore";

/**
 * Keeps the signed-in user's own record in AuthContext current from the
 * socket, for the changes made on their other devices or by an administrator:
 * their status, preferences and Turbo. Everyone's record, theirs included,
 * follows the same events in lib/stores/userStore; this also gives that store
 * the record AuthContext holds, so their own status and picture are known
 * there from sign-in. DataBootstrap mounts it after DataStoresBridge, so a
 * switch of account empties the store before this fills it again.
 */
export function SelfUserBridge(): null {
  const { socket } = useSocket();
  const { user, updateUser } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (user) userStore.add([user]);
  }, [user]);

  useEffect(() => {
    if (userId === null) return;
    const unsubscribes = [
      // Private self updates include account preferences, including a Turbo
      // unlock performed in another open session.
      socket.on(SocketEventType.USER_UPDATE, (data: any) => {
        const updated = data?.user;
        if (updated?.id === userId && "preferences" in updated) updateUser(updated as IUserOwn);
      }),
      socket.on(SocketEventType.USER_PROFILE_UPDATED, (data: IUserProfileUpdatedEvent) => {
        const updated = data?.user;
        if (updated?.id !== userId || updated.id !== data.userId || updated.turbo === undefined) return;
        updateUser({ turbo: updated.turbo, updatedAt: updated.updatedAt });
      }),
      // their own status, set on another device
      socket.on(SocketEventType.USER_STATUS, (data: any) => {
        const { activeStatus, statusMessage, statusEmoji, mobilePlatform } = data ?? {};
        if (data?.userId !== userId || !activeStatus) return;
        updateUser({ activeStatus, statusMessage, statusEmoji, mobilePlatform: mobilePlatform ?? null });
      }),
    ];
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [socket, userId, updateUser]);

  return null;
}
