import { mentionToken, type MessageMention, type MentionType } from "@refract-chat/sdk";

import { getUsername } from "./userNames";

export type MentionCandidate = {
  type: MentionType;
  id?: number;
  label: string;
  token: string;
  /** Only for someone from another instance: their address, split for display. */
  remote?: { handle: string; instance: string };
};
export function makeMention(
  type: MentionType,
  label: string,
  id?: number,
  user?: { username?: string; instance?: string | null },
): MentionCandidate {
  const remote =
    user?.username && user.instance
      ? { handle: getUsername({ username: user.username, instance: user.instance }), instance: user.instance }
      : undefined;
  return { type, id, label, token: mentionToken(type, id), remote };
}
/**
 * The text a mention chip shows. `userName` is asked for a user's name as the
 * reader should see it - a server nickname where there is one - so a chip
 * follows renames instead of keeping whatever was current when it was sent.
 */
export function mentionLabel(
  mention: Pick<MessageMention, "type" | "id">,
  userName: (userId: number) => string | undefined,
  roles: readonly { id: number; name: string }[],
): string {
  if (mention.type === "everyone") return "Everyone";
  if (mention.type === "channel") return "channel";
  if (mention.type === "user") return userName(mention.id!) ?? `user-${mention.id}`;
  return roles.find((role) => role.id === mention.id)?.name ?? `role-${mention.id}`;
}
export function findMentionQuery(text: string, caret: number) {
  const match = /(?:^|\s)@([^@\n<>]*)$/.exec(text.slice(0, caret));
  if (!match || match[1].length > 60) return null;
  return { term: match[1].toLowerCase(), start: caret - match[1].length - 1, end: caret };
}
