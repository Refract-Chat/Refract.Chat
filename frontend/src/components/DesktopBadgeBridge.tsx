import { useEffect } from "react";

import { useBadgeCounts } from "../hooks/useBadgeCounts";
import { electronAPI } from "../lib/electron";

/**
 * Keeps the desktop app's taskbar or dock badge and tray icon in step with the
 * unread counts. The counts are the ones the sidebars and window title show,
 * so muting and the unread badge setting apply here too; signed out, nothing
 * is unread (hooks/useBadgeCounts).
 *
 * Does nothing in a browser. Rendered once, near the top of the tree.
 */
export function DesktopBadgeBridge(): null {
  const { unread, mentions } = useBadgeCounts();

  useEffect(() => {
    electronAPI.setBadgeCounts(unread, mentions);
  }, [unread, mentions]);

  // and none is left behind when this goes away
  useEffect(() => () => electronAPI.setBadgeCounts(0, 0), []);

  return null;
}
