import { useMemo, useSyncExternalStore } from "react";

import { userStore, type IUserPresence } from "../lib/stores/userStore";
import { useStoreValue } from "./useStoreValue";

/** one person's status, undefined until it is known; renders again only when it changes */
export function usePresence(userId: number | null | undefined): IUserPresence | undefined {
  return useStoreValue(userStore.presence, userId);
}

/**
 * Everyone's status, for lists that sort, group or filter by it. The function
 * changes whenever anyone's status does, so a component using it renders
 * again then.
 */
export function usePresenceLookup(): (userId: number) => IUserPresence | undefined {
  const revision = useSyncExternalStore(userStore.presence.subscribe, userStore.presence.revision);
  // `revision` is what says a status changed
  return useMemo(() => (userId: number) => userStore.presence.get(userId), [revision]);
}
