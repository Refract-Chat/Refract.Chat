import { useMemo, useSyncExternalStore } from "react";
import type { IUserFull, IUserOwn, IUserSimple } from "@refract-chat/sdk";

import { NO_MEMBERS, serverMemberStore } from "../lib/stores/serverMemberStore";
import { userStore } from "../lib/stores/userStore";
import { mergeUserRecords } from "../lib/userRecords";
import { useCurrentUser } from "./useCurrentUser";
import { useStoreValue } from "./useStoreValue";

/** a person as this client knows them; the signed-in user is their whole own record */
export type KnownUser = IUserFull | IUserSimple | IUserOwn;

/**
 * The signed-in user is refreshed by AuthContext, everyone's record by socket
 * events; whichever changed last has the current name and picture.
 */
function withSelf(currentUser: IUserOwn | null, userId: number | null | undefined, stored: IUserSimple | undefined) {
  if (!currentUser || currentUser.id !== userId) return stored;
  return mergeUserRecords(currentUser, stored as Partial<IUserOwn> | undefined);
}

/** one person's record; renders again only when it changes, and not for their status (usePresence) */
export function useUser(userId: number | null | undefined): KnownUser | undefined {
  const stored = useStoreValue(userStore, userId);
  const currentUser = useCurrentUser();
  return useMemo(() => withSelf(currentUser, userId, stored), [currentUser, userId, stored]);
}

/**
 * Looking people up, for lists and loops. The functions change whenever
 * anyone's record does, so a component using them renders again then; status
 * changes do not reach it (usePresenceLookup). Socket handlers and callbacks
 * that only need the latest read `userStore` itself.
 */
export function useUserLookup() {
  const revision = useSyncExternalStore(userStore.subscribe, userStore.revision);
  const currentUser = useCurrentUser();

  return useMemo(() => {
    const self = currentUser ? withSelf(currentUser, currentUser.id, userStore.get(currentUser.id)) : undefined;
    return {
      getUser: (userId: number): KnownUser | undefined =>
        self && userId === currentUser?.id ? self : userStore.get(userId),
      /** a call participant's user id: their voice identity is their guid */
      getUserIdByGuid: (guid: string | null | undefined): number | undefined =>
        guid ? userStore.byGuid(guid) : undefined,
      /** everyone known, without status */
      users: userStore.all(),
    };
    // `revision` is what says the store changed
  }, [revision, currentUser]);
}

/**
 * A server's members as users, each with their current record and status;
 * members not known to lib/stores/userStore yet are left out.
 */
export function useServerMembers(serverId: number | null | undefined): IUserFull[] {
  const members = useStoreValue(serverMemberStore, serverId, NO_MEMBERS);
  const revision = useSyncExternalStore(userStore.subscribe, userStore.revision);
  const presenceRevision = useSyncExternalStore(userStore.presence.subscribe, userStore.presence.revision);

  return useMemo(
    () =>
      members.flatMap((member) => {
        const user = userStore.get(member.userId);
        if (!user) return [];
        const status = userStore.presence.get(member.userId);
        return [{ ...user, activeStatus: "offline", statusMessage: null, statusEmoji: null, ...status } as IUserFull];
      }),
    // the revisions are what say a record or a status changed
    [members, revision, presenceRevision],
  );
}
