import { useSyncExternalStore } from "react";

// the key from when only the profiles hid, so the choice already made carries over
const STORAGE_KEY = "refract:stream-profiles-hidden";
const listeners = new Set<() => void>();
let hidden = readPreference();

function readPreference() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function notify() {
  listeners.forEach((listener) => listener());
}

function onStorage(event: StorageEvent) {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  hidden = readPreference();
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    hidden = readPreference();
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function setHidden(value: boolean) {
  hidden = value;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // The current session still works when browser storage is unavailable.
  }
  notify();
}

/**
 * Whether the call stage's bottom bar is hidden. A device preference: a small
 * screen can stay compact across calls and themes.
 */
export function useBottomBarHidden() {
  const value = useSyncExternalStore(
    subscribe,
    () => hidden,
    () => false,
  );
  return [value, setHidden] as const;
}
