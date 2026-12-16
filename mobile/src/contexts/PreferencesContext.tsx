import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { api, type IClientPreferences } from "@refract-chat/sdk";

import { useSession } from "./SessionContext";

// saved once changes stop, as the web client does
const SAVE_DELAY_MS = 800;

export type Preferences = Partial<IClientPreferences>;

interface PreferencesValue {
  /** the account's preferences, shared with the web client, with changes not yet saved applied */
  preferences: Preferences;
  updatePreferences: (changes: Preferences, options?: { immediate?: boolean }) => void;
}

const PreferencesContext = createContext<PreferencesValue | null>(null);

/**
 * The preferences saved on your account (the web client's settings), read
 * from your user and kept current by the session's socket updates.
 */
export function PreferencesProvider({ children }: { children: React.ReactNode }) {
  const { user, token, updateUser } = useSession();
  const userId = user?.id ?? null;
  const saved = user?.preferences && typeof user.preferences === "object" ? user.preferences : null;

  const [pending, setPending] = useState<Preferences>({});
  const pendingRef = useRef<Preferences>({});
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  // another account, or none: what the last one hadn't saved is dropped with it
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      controllerRef.current?.abort();
      pendingRef.current = {};
      setPending({});
    };
  }, [userId, token]);

  const save = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const changes = pendingRef.current;
    if (!token || Object.keys(changes).length === 0) return;

    // the whole set, never just the changes: the server replaces what it holds
    // with what it is sent, so a partial save would wipe the web's settings
    const next = { ...(savedRef.current ?? {}), ...changes } as IClientPreferences;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const response = await api.user.updateUserPreferences(next, { token, signal: controller.signal });
      if (controller.signal.aborted) return;
      updateUser({ preferences: response.preferences ?? next });
      // keep only what changed again while this was saving
      const remaining = Object.fromEntries(
        Object.entries(pendingRef.current).filter(([key, value]) => changes[key as keyof Preferences] !== value),
      ) as Preferences;
      pendingRef.current = remaining;
      setPending(remaining);
    } catch (error) {
      // kept pending, so the next change tries again
      if (!controller.signal.aborted) console.warn("couldn't save preferences", error);
    }
  }, [token, updateUser]);

  const updatePreferences = useCallback(
    (changes: Preferences, options?: { immediate?: boolean }) => {
      pendingRef.current = { ...pendingRef.current, ...changes };
      setPending(pendingRef.current);
      if (timerRef.current) clearTimeout(timerRef.current);
      if (options?.immediate) void save();
      else timerRef.current = setTimeout(() => void save(), SAVE_DELAY_MS);
    },
    [save],
  );

  // the app may not come back from the background, so don't wait out the delay
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" && timerRef.current) void save();
    });
    return () => subscription.remove();
  }, [save]);

  const preferences = useMemo<Preferences>(() => ({ ...(saved ?? {}), ...pending }), [saved, pending]);
  const value = useMemo(() => ({ preferences, updatePreferences }), [preferences, updatePreferences]);
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesValue {
  const context = useContext(PreferencesContext);
  if (!context) throw new Error("usePreferences must be used within PreferencesProvider");
  return context;
}
