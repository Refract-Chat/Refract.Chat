import { useSyncExternalStore } from "react";

/**
 * Whether the page is hidden (another tab, a minimised window), for anything
 * that should rest meanwhile: decorative animation stops (data-hidden on the
 * root, hooks/useMotionAllowed), as there is nobody to see it.
 */
const subscribe = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

export const isPageHidden = () => typeof document !== "undefined" && document.hidden;

export function usePageHidden(): boolean {
  return useSyncExternalStore(subscribe, isPageHidden, () => false);
}
