import { useCallback, useSyncExternalStore } from "react";

import { serverMemberStore } from "../lib/stores/serverMemberStore";
import { getUserDisplayName } from "../lib/userNames";
import { useUserLookup } from "./useUsers";

/**
 * What to call someone: their nickname in a server, else their display name,
 * else their username without its federation suffix. `serverId` null is somewhere without nicknames - a
 * direct message - and `fallback` is used when the user is not known here.
 * The function changes when a nickname or anyone's record does.
 */
export function useDisplayName() {
  const nicknameRevision = useSyncExternalStore(serverMemberStore.subscribe, serverMemberStore.nicknameRevision);
  const { getUser } = useUserLookup();

  return useCallback(
    (userId: number, serverId?: number | null, fallback?: string) => {
      if (serverId) {
        const nickname = serverMemberStore.nickname(serverId, userId);
        if (nickname) return nickname;
      }
      const user = getUser(userId);
      return (user && getUserDisplayName(user)) || fallback || "Unknown";
    },
    // `nicknameRevision` is what says a nickname changed
    [nicknameRevision, getUser],
  );
}
