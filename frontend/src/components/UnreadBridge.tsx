import { useEffect } from "react";

import { useAuth } from "../contexts/AuthContext";
import { useNotificationSettings } from "../contexts/NotificationSettingsContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { peerStore } from "../lib/stores/peerStore";
import { unreadStore } from "../lib/stores/unreadStore";

/**
 * Gives lib/stores/unreadStore what it needs from React - this user's
 * notification settings and the unread badge preference - and reads the
 * counts again when they could have drifted. DataBootstrap mounts it.
 */
export function UnreadBridge(): null {
  const { token } = useAuth();
  const { preferences } = usePreferences();
  const { snapshotRef, version } = useNotificationSettings();
  const badgesEnabled = preferences.enableUnreadBadge ?? true;

  useEffect(() => unreadStore.setBadgesEnabled(badgesEnabled), [badgesEnabled]);

  // read live: the settings are written through before the render that shows them
  useEffect(() => unreadStore.setNotificationSettingsSource(() => snapshotRef.current), [snapshotRef]);

  // Mutes and mention suppression change the totals the server rolls up for
  // the servers not loaded here, and which unread messages count as mentions.
  // A timed mute running out bumps the version too.
  useEffect(() => {
    unreadStore.setNotificationSettingsVersion(version);
    if (!token || version === 0) return;
    void unreadStore.refresh();
  }, [token, version]);

  // muting someone changes which of their messages count: a read already on
  // its way answers for before the mute, and the counts are read once it is written
  useEffect(
    () =>
      peerStore.onMuteChange({
        before: unreadStore.invalidateRequests,
        after: unreadStore.refresh,
      }),
    [],
  );

  // Coming back to the window is the cheapest moment to correct any drift that
  // built up while it was in the background, and the moment the user is most
  // likely to be looking at the badges.
  useEffect(() => {
    if (!token) return;
    const handleFocus = () => {
      if (document.visibilityState !== "visible") return;
      void unreadStore.refresh();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [token]);

  return null;
}
