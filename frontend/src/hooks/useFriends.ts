import { useMemo, useSyncExternalStore } from "react";

import { friendStore, NO_FRIENDS, type FriendList, type FriendRow } from "../lib/stores/friendStore";
import { useStoreValue } from "./useStoreValue";
import { useUserLookup, type KnownUser } from "./useUsers";

/** a friendship row with the other person's current record */
export type FriendEntry = FriendRow & { user: KnownUser };

/** a list's rows with their people, leaving out anyone not known yet; renders again when either changes */
function useFriendList(list: FriendList): FriendEntry[] {
  const rows = useStoreValue(friendStore, list, NO_FRIENDS);
  const { getUser } = useUserLookup();
  return useMemo(
    () =>
      rows.flatMap((row) => {
        const user = getUser(row.userId);
        return user ? [{ ...row, user }] : [];
      }),
    [rows, getUser],
  );
}

/** the accepted friends */
export const useFriends = () => useFriendList("friends");
/** requests this user was sent, and sent */
export function useFriendRequests() {
  return { incoming: useFriendList("incoming"), outgoing: useFriendList("outgoing") };
}
/** people this user blocked */
export const useBlockedUsers = () => useFriendList("blocked");

/** how many requests are waiting for this user; renders again only when that number changes */
export function useIncomingRequestCount(): number {
  return useSyncExternalStore(friendStore.subscribe, () => friendStore.get("incoming").length);
}

/** the friends' ids, for telling friends from everyone else; renders again only when the list changes */
export function useFriendIds(): ReadonlySet<number> {
  const rows = useStoreValue(friendStore, "friends", NO_FRIENDS);
  return useMemo(() => new Set(rows.map((row) => row.userId)), [rows]);
}

/**
 * Where this user stands with one person: a friend, blocked, or a request
 * either way. Renders again only when one of the lists changes, not for
 * anyone's record.
 */
export function useRelationship(userId: number | null | undefined) {
  const friends = useStoreValue(friendStore, "friends", NO_FRIENDS);
  const blocked = useStoreValue(friendStore, "blocked", NO_FRIENDS);
  const incoming = useStoreValue(friendStore, "incoming", NO_FRIENDS);
  const outgoing = useStoreValue(friendStore, "outgoing", NO_FRIENDS);
  return useMemo(() => {
    const withThem = (row: FriendRow) => userId != null && friendStore.involves(row, userId);
    return {
      isFriend: friends.some(withThem),
      isBlocked: blocked.some(withThem),
      incomingRequest: incoming.find((row) => row.userId === userId),
      outgoingRequest: outgoing.find((row) => row.userId === userId),
    };
  }, [userId, friends, blocked, incoming, outgoing]);
}

export type { FriendRow };
