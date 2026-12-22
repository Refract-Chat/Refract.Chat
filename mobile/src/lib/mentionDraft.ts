import { mentionToken, parseMentions, type IUserSimple, type MentionType } from "@refract-chat/sdk";

/**
 * Something the composer offers after an `@`.
 *
 * A text field can't show a token as a chip, as the web's composer does, so the
 * draft reads `text` and the token is put in its place when the message is sent.
 */
export interface MentionCandidate {
  type: MentionType;
  id?: number;
  /** the name the picker shows */
  label: string;
  /** a person's username, which for someone from another instance is their address */
  handle?: string;
  /** what the draft reads once it is picked, never the same as another candidate's */
  text: string;
  /** what is sent */
  token: string;
  user?: IUserSimple;
}

/** each `@name` picked into the draft, and the token it stands for */
export type DraftMentions = Map<string, string>;

/**
 * What may be mentioned here, in the web's order: everyone and the channel,
 * then roles, then people.
 */
export function mentionCandidates({
  everyone,
  roles,
  users,
}: {
  /** whether this member may mention everyone and the channel */
  everyone: boolean;
  roles: readonly { id: number; name: string }[];
  users: readonly { user: IUserSimple; name: string }[];
}): MentionCandidate[] {
  const list: Omit<MentionCandidate, "text">[] = [
    ...(everyone
      ? [
          { type: "everyone" as const, label: "Everyone", token: mentionToken("everyone") },
          { type: "channel" as const, label: "channel", token: mentionToken("channel") },
        ]
      : []),
    ...roles.map((role) => ({
      type: "role" as const,
      id: role.id,
      label: role.name,
      token: mentionToken("role", role.id),
    })),
    ...users.map(({ user, name }) => ({
      type: "user" as const,
      id: user.id,
      label: name,
      handle: user.username,
      token: mentionToken("user", user.id),
      user,
    })),
  ];
  // two that would read the same are told apart, so each is sent as the one picked
  const plain = (candidate: Omit<MentionCandidate, "text">) =>
    candidate.type === "user" || candidate.type === "role" ? `@${candidate.label}` : candidate.token;
  const counts = new Map<string, number>([
    ["@everyone", 1],
    ["@channel", 1],
  ]);
  for (const candidate of list) {
    if (candidate.type !== "user" && candidate.type !== "role") continue;
    const key = plain(candidate).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return list.map((candidate) => {
    const text = plain(candidate);
    if (candidate.type !== "user" && candidate.type !== "role") return { ...candidate, text };
    if (counts.get(text.toLowerCase()) === 1) return { ...candidate, text };
    return {
      ...candidate,
      text: candidate.type === "user" ? `${text} (@${candidate.handle})` : `${text} (role ${candidate.id})`,
    };
  });
}

/** The candidates matching what follows the `@`: names that start with it first, then names that contain it. */
export function mentionSuggestions(
  candidates: readonly MentionCandidate[],
  term: string,
  limit = 12,
): MentionCandidate[] {
  // "@ " is an at sign in a sentence, not the start of a name
  if (/^\s/.test(term)) return [];
  const starts: MentionCandidate[] = [];
  const contains: MentionCandidate[] = [];
  for (const candidate of candidates) {
    const names = [candidate.label.toLowerCase(), candidate.handle?.toLowerCase() ?? ""];
    if (names.some((name) => name.startsWith(term))) starts.push(candidate);
    else if (names.some((name) => name.includes(term))) contains.push(candidate);
  }
  return [...starts, ...contains].slice(0, limit);
}

/** Put a picked candidate where its `@name` was being typed, with one space after it. */
export function insertMention(
  text: string,
  query: { start: number; end: number },
  candidate: Pick<MentionCandidate, "text">,
): { text: string; caret: number } {
  const before = text.slice(0, query.start) + candidate.text + " ";
  return { text: before + text.slice(query.end).replace(/^ /, ""), caret: before.length };
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// as in the SDK's parseMentions: code and escaped characters are left as typed
const LITERAL = "```[\\s\\S]*?```|`[^`\\n]*`|\\\\[\\s\\S]";
const NAME_BEFORE = /[\p{L}\p{N}_@]$/u;
const NAME_AFTER = /^[\p{L}\p{N}_]/u;

/** The draft as it is sent: each picked `@name` standing on its own becomes its token. */
export function draftToContent(text: string, mentions: ReadonlyMap<string, string>): string {
  const names = [...mentions.keys()]
    .filter((name) => mentions.get(name) !== name)
    // the longest first, so "@Al" doesn't take the start of "@Al Smith"
    .sort((a, b) => b.length - a.length);
  if (names.length === 0) return text;
  const pattern = new RegExp(
    `${LITERAL}|(?<![\\p{L}\\p{N}_@])(${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_])`,
    "gu",
  );
  return text.replace(pattern, (match, name: string | undefined) => (name ? mentions.get(name)! : match));
}

/**
 * A sent message as a draft to edit: each person and role reads as the name
 * `nameFor` gives their token. A token without a name, or one that wouldn't
 * become the same token again when sent, stays as it is.
 */
export function contentToDraft(
  content: string,
  nameFor: (token: string) => string | undefined,
): { text: string; mentions: DraftMentions } {
  const mentions: DraftMentions = new Map();
  let text = "";
  // what sending the draft unchanged must give back
  let sent = "";
  let cursor = 0;
  for (const mention of parseMentions(content)) {
    if ((mention.type !== "user" && mention.type !== "role") || mention.id === undefined) continue;
    const token = mentionToken(mention.type, mention.id);
    const name = nameFor(token);
    if (!name || (mentions.has(name) && mentions.get(name) !== token)) continue;
    // touching a word, the name would be sent as plain text
    if (NAME_BEFORE.test(content.slice(0, mention.start)) || NAME_AFTER.test(content.slice(mention.end))) continue;
    mentions.set(name, token);
    text += content.slice(cursor, mention.start) + name;
    sent += content.slice(cursor, mention.start) + token;
    cursor = mention.end;
  }
  const rest = content.slice(cursor);
  // a name already written as plain text would become a mention too: leave the tokens
  if (draftToContent(text + rest, mentions) !== sent + rest) return { text: content, mentions: new Map() };
  return { text: text + rest, mentions };
}
