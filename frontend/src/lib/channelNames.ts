import type { IChannel } from "@refract-chat/sdk";
import { getUserDisplayName } from "./userNames.ts";

/**
 * Display name for a private channel.
 *
 * Prefer the shared name, falling back to the other participants.
 */
export function getPrivateChannelDisplayName(channel: IChannel, currentUserId: number | undefined): string {
  if (channel.name?.trim()) return channel.name.trim();
  if (!channel.members) return "Unknown User";

  const otherMembers = channel.members.filter((member) => member.userId !== currentUserId);
  if (otherMembers.length === 0) {
    return channel.members.some((member) => member.userId === currentUserId) ? "Just You" : "Unknown User";
  }

  if (otherMembers.length === 1) {
    const user = otherMembers[0].user;
    return (user && getUserDisplayName(user)) || "Unknown User";
  }

  const names = otherMembers
    .map((member) => member.user && getUserDisplayName(member.user))
    .filter(Boolean) as string[];
  if (names.length === 0) return "Unknown Users";
  if (names.length <= 2) return names.join(", ");

  return `${names.slice(0, 2).join(", ")}, +${names.length - 2}`;
}
