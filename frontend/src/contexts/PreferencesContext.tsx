import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./AuthContext";
import { api, IClientPreferences } from "@refract-chat/sdk";
import { samePreferenceValue } from "../lib/preferenceValues";

/**
 * User preferences persisted to the backend (user.preferences JSON column).
 *
 * Keys use camelCase without any prefix. To add a new preference:
 *  1. Add the key + type to IClientPreferences in the SDK.
 *  2. Add it to DEFAULT_PREFERENCES below (with a sensible default).
 *  3. Read it via `usePreferences().preferences.<key>` in the relevant context/component.
 *  4. Write it via `updatePreferences({ <key>: value })`.
 *
 * Current preference keys:
 *  - hideLeftSidebar     → whether to hide the left sidebar
 *  - hideRightSidebar    → whether to hide the right sidebar
 *  - disableAnimation    → whether to disable UI animations
 *  - enableAnimation     → whether to enable UI animations
 *  - colorCss            → the user's own CSS for the interface's colours (see ThemeContext)
 *  - colorTheme          → a ready-made colour theme; absent is Fusion's own (lib/colorThemes.ts)
 *  - colorThemesUnlocked → the hidden colour themes have been found, so they stay on offer
 *  - reduceTransparency  → solid panels; absent follows the operating system
 *  - glassTransparency   → 0-100, how see-through the glass is; absent is Fusion's own (see ThemeContext)
 *  - livekitAudioConfig  → Livekit audio quality settings (see LivekitContext)
 *  - livekitVideoConfig  → Livekit video quality settings (see LivekitContext)
 *
 * Notification keys are all optional and treated as on when absent, so an
 * existing account gets them without having to opt in:
 *  - enableToastNotifications  → in-app popups for messages and calls
 *  - enableDesktopNotifications → OS notifications while the window is in the background
 *  - enableUnreadBadge          → unread pills in the sidebars and the title count
 *  - enableCallRinging          → ring on an incoming direct-message call
 *  - flashOnNotification        → desktop app: flash the taskbar button and tray icon
 *
 * Also treated as on when absent:
 *  - autoplayGifs → play GIFs in messages; off shows a still frame until hovered
 *  - convertEmoticons → turn emoticons typed in the composer, like :) and :P, into emoji
 *  - spellcheck → underline misspelt words in the composer and offer corrections
 *  - mirrorCamera → show your own camera flipped, as a mirror would; only your own view of it
 *
 * Absent until first used:
 *  - spellcheckLanguage → the spellchecker's English; absent follows the browser (lib/spelling.ts)
 *  - emojiUsage → how often each emoji was used, for quick reactions (the SDK's emojiUsage)
 *  - pinnedReactions → quick reactions the user pinned, ahead of the most used (the SDK's emojiUsage)
 */
export type IUserPreferences = IClientPreferences;

export const DEFAULT_PREFERENCES: IUserPreferences = {
  // Leave reduceTransparency absent so existing accounts follow their OS setting.
  hideLeftSidebar: false,
  pushRingAllDevices: false,
  calendarRemindersEnabled: true,
  calendarReminderMinutes: 15,
  alwaysShowNsfwChannels: false,
  hideRightSidebar: false,
  disableAnimation: false,
  enableAnimation: true,
  showProfileStyles: true,
  animateOtherProfiles: true,
  alwaysAnimateOtherProfiles: false,
  disabledProfileStylesForUsers: [],
  disabledProfileStylesForServers: [],
};

interface IPreferencesContextValue {
  /** User preferences merged with defaults. */
  preferences: IUserPreferences;
  /**
   * Merge a partial update into preferences and persist to the backend.
   * Debounced — rapid calls within 800 ms are coalesced into one API request.
   */
  updatePreferences: (partial: Partial<IUserPreferences>, options?: { immediate?: boolean }) => void;
  /** True once the initial preferences have been resolved (either from server or defaults). */
  isLoaded: boolean;
  /**
   * Increments when the account or the saved preference values change.
   * Consumers can watch this to re-sync their local state without reacting to their own writes.
   */
  version: number;
}

const PreferencesContext = createContext<IPreferencesContextValue>({
  preferences: DEFAULT_PREFERENCES,
  updatePreferences: () => {},
  isLoaded: false,
  version: 0,
});

export const usePreferences = (): IPreferencesContextValue => useContext(PreferencesContext);

const SAVE_DEBOUNCE_MS = 800;

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, token, isAuthenticated } = useAuth();
  const ownerRef = useRef({ userId: user?.id, token });
  ownerRef.current = { userId: user?.id, token };
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveAbortRef = useRef(new AbortController());
  const pendingChangesRef = useRef<Partial<IUserPreferences>>({});
  const syncedUserIdRef = useRef<number | undefined>(undefined);

  const [preferences, setPreferences] = useState<IUserPreferences>(DEFAULT_PREFERENCES);
  const [isLoaded, setIsLoaded] = useState(false);
  // Incremented each time server preferences are applied, so consumers can
  // detect a genuine reload without reacting to their own updatePreferences calls.
  const [version, setVersion] = useState(0);

  // Holds the latest preferences so the debounced save always captures fresh state.
  const preferencesRef = useRef<IUserPreferences>(preferences);
  preferencesRef.current = preferences;

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync preferences from the user object whenever it changes (login / user refresh).
  useEffect(() => {
    if (!isAuthenticated || !user) {
      pendingChangesRef.current = {};
      const hadOwner = syncedUserIdRef.current !== undefined;
      syncedUserIdRef.current = undefined;
      // Logged out — reset to defaults.
      if (hadOwner || !samePreferenceValue(preferencesRef.current, DEFAULT_PREFERENCES)) {
        preferencesRef.current = DEFAULT_PREFERENCES;
        setPreferences(DEFAULT_PREFERENCES);
        setVersion((v) => v + 1);
      }
      setIsLoaded(true);
      return;
    }

    const serverPrefs: Partial<IUserPreferences> =
      user.preferences && typeof user.preferences === "object" ? user.preferences : {};

    const changedOwner = syncedUserIdRef.current !== user.id;
    if (changedOwner) pendingChangesRef.current = {};
    syncedUserIdRef.current = user.id;
    // Profile/status refreshes can arrive before the debounce or an outstanding
    // save finishes. Preserve the edits that have not been saved yet.
    const next = { ...DEFAULT_PREFERENCES, ...serverPrefs, ...pendingChangesRef.current };
    // A server echo (or a presence/profile update) is not a new preference
    // revision. Rehydrating every echo made consumers save the same data again.
    if (changedOwner || !samePreferenceValue(preferencesRef.current, next)) {
      preferencesRef.current = next;
      setPreferences(next);
      setVersion((v) => v + 1);
    }
    setIsLoaded(true);
  }, [user, isAuthenticated]);

  const scheduleSave = useCallback(
    (immediate = false) => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
      }
      const save = async () => {
        const ownsSession = () => ownerRef.current.token === token && ownerRef.current.userId === user?.id;
        if (!isAuthenticated || !token || !user?.id || !ownsSession()) return;
        const snapshot = preferencesRef.current;
        const signal = saveAbortRef.current.signal;
        // Preserve edit order even when an earlier save takes longer than the
        // debounce. A queued write must still belong to the current session.
        saveQueueRef.current = saveQueueRef.current.then(async () => {
          if (!ownsSession() || signal.aborted) return;
          try {
            await api.user.updateUserPreferences(snapshot, { token, signal });
            if (!ownsSession() || signal.aborted) return;
            // A newer edit to the same field still belongs to the next save.
            for (const key of Object.keys(pendingChangesRef.current) as (keyof IUserPreferences)[]) {
              if (pendingChangesRef.current[key] === snapshot[key]) delete pendingChangesRef.current[key];
            }
          } catch (err) {
            if (!signal.aborted) console.error("[PreferencesContext] failed to save preferences:", err);
          }
        });
        await saveQueueRef.current;
      };
      if (immediate) void save();
      else saveTimerRef.current = setTimeout(save, SAVE_DEBOUNCE_MS);
    },
    [isAuthenticated, token, user?.id],
  );

  const updatePreferences = useCallback(
    (partial: Partial<IUserPreferences>, options?: { immediate?: boolean }) => {
      const next = { ...preferencesRef.current, ...partial };
      if (samePreferenceValue(preferencesRef.current, next)) {
        // A caller may still explicitly flush a real edit waiting in the debounce.
        if (options?.immediate && Object.keys(pendingChangesRef.current).length > 0) scheduleSave(true);
        return;
      }
      pendingChangesRef.current = { ...pendingChangesRef.current, ...partial };
      preferencesRef.current = next;
      setPreferences(next);
      scheduleSave(options?.immediate);
    },
    [scheduleSave],
  );

  // A pending save belongs to the account/session that scheduled it.
  useEffect(() => {
    ownerRef.current = { userId: user?.id, token };
    saveAbortRef.current = new AbortController();
    if (Object.keys(pendingChangesRef.current).length > 0) scheduleSave();
    return () => {
      if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      ownerRef.current = { userId: undefined, token: null };
      saveAbortRef.current.abort();
    };
  }, [token, user?.id, scheduleSave]);

  const value = useMemo(
    () => ({ preferences, updatePreferences, isLoaded, version }),
    [preferences, updatePreferences, isLoaded, version],
  );
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
};
