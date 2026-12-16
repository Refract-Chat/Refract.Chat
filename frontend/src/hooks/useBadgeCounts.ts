import { useMemo } from "react";

import { badgeCounts, type BadgeCounts } from "../lib/badgeCounts";
import { useCurrentUser } from "./useCurrentUser";
import { useUnreadPart } from "./useUnread";

/**
 * The two counts the desktop app's taskbar or dock badge shows, which local
 * control reports to programs outside the app as well: everything unread, and
 * the mentions among it. They are the counts the sidebars and window title
 * show, so muting and the unread badge setting apply here too, and both are
 * zero while nobody is signed in.
 */
export function useBadgeCounts(): BadgeCounts {
  const totalUnreadCount = useUnreadPart("totalUnreadCount");
  const privateMentionCount = useUnreadPart("privateMentionCount");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const signedIn = !!useCurrentUser();

  return useMemo(
    () => badgeCounts(signedIn, totalUnreadCount, privateMentionCount, mentionsByServer),
    [signedIn, totalUnreadCount, privateMentionCount, mentionsByServer],
  );
}
