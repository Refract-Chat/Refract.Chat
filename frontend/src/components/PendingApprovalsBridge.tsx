import { useEffect } from "react";

import { useAuth } from "../contexts/AuthContext";
import { approvalStore } from "../lib/stores/approvalStore";

/**
 * Keeps the pending approval count (lib/stores/approvalStore) current for an
 * administrator or moderator, including while the administration dialog is
 * closed. Registration has no socket event, so it asks every 30 seconds while
 * the app is in view, and on returning to it; the store asks after
 * reconnecting. DataBootstrap mounts it after DataStoresBridge, so a switch of
 * account empties the store before this starts it again.
 */
export function PendingApprovalsBridge(): null {
  const { token, user, instanceRole } = useAuth();
  const enabled = !!token && (instanceRole === "ADMIN" || instanceRole === "MOD");
  const userId = user?.id;

  useEffect(() => {
    if (!enabled) return;
    approvalStore.start();
    const timer = window.setInterval(approvalStore.refreshIfVisible, 30_000);
    window.addEventListener("focus", approvalStore.refreshIfVisible);
    document.addEventListener("visibilitychange", approvalStore.refreshIfVisible);
    return () => {
      approvalStore.stop();
      window.clearInterval(timer);
      window.removeEventListener("focus", approvalStore.refreshIfVisible);
      document.removeEventListener("visibilitychange", approvalStore.refreshIfVisible);
    };
  }, [enabled, token, userId, instanceRole]);

  return null;
}
