import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";

export type MentionType = "everyone" | "channel" | "role" | "user";
export interface MessageMention {
  type: MentionType;
  id?: number;
  token: string;
  start: number;
  end: number;
}

const MENTION = new RegExp(
  LITERAL_PATTERN_SOURCE + /|<@(user|role):([1-9]\d*)>|(?<![\p{L}\p{N}_@])@(everyone|channel)\b/u.source,
  "giu",
);

/** Stable IDs survive renames. Code and escaped text never ping anyone. */
export function parseMentions(content: string): MessageMention[] {
  const mentions: MessageMention[] = [];
  for (const match of content.matchAll(MENTION)) {
    const type = (match[1] ?? match[3])?.toLowerCase() as MentionType | undefined;
    if (!type) continue;
    const id = match[2] ? Number(match[2]) : undefined;
    if (id !== undefined && !Number.isSafeInteger(id)) continue;
    mentions.push({ type, id, token: match[0], start: match.index!, end: match.index! + match[0].length });
  }
  return mentions;
}

/**
 * The `@name` being typed just before the caret, for a composer's mention
 * picker: where its `@` is, where it ends, and what follows the `@`, lowercased.
 */
export function findMentionQuery(text: string, caret: number): { term: string; start: number; end: number } | null {
  const match = /(?:^|\s)@([^@\n<>]*)$/.exec(text.slice(0, caret));
  if (!match || match[1].length > 60) return null;
  return { term: match[1].toLowerCase(), start: caret - match[1].length - 1, end: caret };
}

export function mentionToken(type: MentionType, id?: number): string {
  if (type === "everyone" || type === "channel") return `@${type}`;
  if (!Number.isSafeInteger(id) || id! <= 0) throw new Error("Mention requires a positive ID");
  return `<@${type}:${id}>`;
}

/**
 * Between instances, mentions name people and roles by GUID instead of by
 * local id: `<@guid:user:example.com:...>`. Each side keeps its own ids, so a
 * message is rewritten on its way out and again where it lands.
 */
export function federatedMentionToken(guid: string): string {
  return `<@guid:${guid}>`;
}

const FEDERATED_MENTION = new RegExp(LITERAL_PATTERN_SOURCE + /|<@guid:((user|role):[^\s<>]+)>/.source, "g");

/** Rewrite `<@user:N>` and `<@role:N>` for sending to another instance. Unknown ids become plain text. */
export function toFederatedMentions(
  content: string,
  guidFor: (type: "user" | "role", id: number) => string | null | undefined,
): string {
  let result = "";
  let cursor = 0;
  for (const mention of parseMentions(content)) {
    if ((mention.type !== "user" && mention.type !== "role") || mention.id === undefined) continue;
    const guid = guidFor(mention.type, mention.id);
    result += content.slice(cursor, mention.start) + (guid ? federatedMentionToken(guid) : `@${mention.type}`);
    cursor = mention.end;
  }
  return result + content.slice(cursor);
}

/** The GUIDs a message from another instance mentions, so they can be looked up before {@link fromFederatedMentions}. */
export function parseFederatedMentionGuids(content: string): string[] {
  const guids = new Set<string>();
  for (const match of content.matchAll(FEDERATED_MENTION)) if (match[1]) guids.add(match[1]);
  return [...guids];
}

/** Turn a message from another instance back into local mention tokens. Unknown GUIDs become plain text. */
export function fromFederatedMentions(content: string, idFor: (guid: string) => number | null | undefined): string {
  return content.replace(FEDERATED_MENTION, (token, guid: string | undefined, type: "user" | "role" | undefined) => {
    if (!guid || !type) return token;
    const id = idFor(guid);
    return id ? mentionToken(type, id) : `@${type}`;
  });
}
