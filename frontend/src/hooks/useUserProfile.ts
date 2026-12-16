import { useCallback, useEffect } from "react";
import type { IUserProfile } from "@refract-chat/sdk";

import type { Person } from "../lib/conversationActions";
import { profileStore } from "../lib/stores/profileStore";
import { useStoreValue } from "./useStoreValue";

export interface UserProfileState {
  profile: IUserProfile | null;
  /** nothing to show yet */
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Someone's full profile, fetched the first time it is shown and again when
 * it changes. Pass null to fetch nothing.
 */
export function useUserProfile(person: Person | null | undefined): UserProfileState {
  const userId = person?.id;
  const guid = person?.guid;
  const entry = useStoreValue(profileStore, userId || null);

  useEffect(() => {
    if (userId && guid && profileStore.needsLoad(entry)) void profileStore.load({ id: userId, guid });
  }, [userId, guid, entry]);

  const refresh = useCallback(() => {
    if (userId && guid) void profileStore.load({ id: userId, guid });
  }, [userId, guid]);

  return {
    profile: entry?.profile ?? null,
    loading: !!userId && !entry?.profile && !entry?.error,
    error: entry?.error ?? null,
    refresh,
  };
}
