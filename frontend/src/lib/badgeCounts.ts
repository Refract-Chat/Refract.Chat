/**
 * The counts behind the desktop app's taskbar or dock badge: everything
 * unread, and the mentions among it, in direct messages and every server.
 * One sum for the badge (components/DesktopBadgeBridge) and for local
 * control, which gives the same two numbers to programs outside the app.
 */
export interface BadgeCounts {
  unread: number;
  mentions: number;
}

const NOTHING: BadgeCounts = Object.freeze({ unread: 0, mentions: 0 });

/** signed out, nothing is unread */
export function badgeCounts(
  signedIn: boolean,
  totalUnreadCount: number,
  privateMentionCount: number,
  mentionsByServer: Readonly<Record<number, number>>,
): BadgeCounts {
  if (!signedIn) return NOTHING;
  return {
    unread: totalUnreadCount,
    mentions: Object.values(mentionsByServer).reduce((total, count) => total + count, privateMentionCount),
  };
}
