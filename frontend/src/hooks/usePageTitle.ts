import { useEffect } from "react";

const MAX_DISPLAYED_UNREAD = 99;

/**
 * hook to update the document title based on page context
 *
 * An unread count is prefixed in brackets, which is what shows in a taskbar or
 * a pinned tab when the window itself is not visible.
 */
export function usePageTitle(title: string | null, unreadCount = 0, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const prefix =
      unreadCount > 0 ? `(${unreadCount > MAX_DISPLAYED_UNREAD ? `${MAX_DISPLAYED_UNREAD}+` : unreadCount}) ` : "";

    document.title = title ? `${prefix}${title} | Refract.Chat` : `${prefix}Refract.Chat`;
  }, [title, unreadCount, enabled]);
}
