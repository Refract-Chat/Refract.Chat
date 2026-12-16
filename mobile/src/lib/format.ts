import type { IChannel, IUserSimple } from "@refract-chat/sdk";

export function userDisplayName(user: Pick<IUserSimple, "username" | "displayName"> | null | undefined): string {
  return user?.displayName || user?.username || "Unknown user";
}

/** A direct message has no name of its own; it is named after whoever else is in it. */
export function privateChannelName(channel: IChannel, currentUserId: number | null): string {
  if (channel.name) return channel.name;
  const others = (channel.members ?? []).filter((member) => member.userId !== currentUserId);
  if (others.length === 0) return "Just You";
  const names = others.map((member) => userDisplayName(member.user));
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

/** Up to two letters for an avatar without a picture. */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/[\s_\-.]+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

const toDate = (value: string | number) => new Date(value);

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function formatTime(value: string | number): string {
  return toDate(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** For lists: a time today, a weekday this week, otherwise a date. */
export function formatShortTimestamp(value: string | number): string {
  const date = toDate(value);
  const now = new Date();
  if (isSameDay(date, now)) return formatTime(value);
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  if (days < 6) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** The divider between days in a conversation. */
export function formatDay(value: string | number): string {
  const date = toDate(value);
  const now = new Date();
  if (isSameDay(date, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function sameDay(a: string | number, b: string | number): boolean {
  return isSameDay(toDate(a), toDate(b));
}
