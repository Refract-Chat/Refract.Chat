import { useMemo } from "react";

import { useSession } from "../contexts/SessionContext";
import type { AccountOwner } from "../lib/diskCache";

/** The signed-in account, as the owner of what is cached for it (lib/diskCache); null while signed out. */
export function useCacheOwner(): AccountOwner | null {
  const { instanceUrl, user } = useSession();
  const userId = user?.id;
  return useMemo(() => (instanceUrl && userId !== undefined ? { instanceUrl, userId } : null), [instanceUrl, userId]);
}
