import {
  emojiMedia,
  findCodeFences,
  parseEmojis,
  parseEmojiShortcodes,
  messagePreviewText,
  parseGifs,
  parseLinks,
  parseMessageInvites,
  parseMessageLocations,
  parseMentions,
  type MessageGif,
  type MessageInvite,
  type MessageMention,
  type MessageLocation,
  type ICustomEmoji,
} from "@refract-chat/sdk";

export type ContentPart =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "mention"; mention: MessageMention }
  | { kind: "emoji"; emoji: Pick<ICustomEmoji, "name" | "media">; text: string }
  // a fenced code block, drawn as a block of its own (components/CodeBlock)
  | { kind: "code"; language: string | null; code: string };

export interface SplitContent {
  parts: ContentPart[];
  // drawn as pictures under the text rather than inline
  gifs: MessageGif[];
  locations: MessageLocation[];
  invites: MessageInvite[];
}

const EMPTY_EMOJI: ReadonlyMap<string, ICustomEmoji> = new Map();

/**
 * Cut message text into plain runs, links, mentions, emoji and code blocks, lifting out map and GIF
 * previews and, given this instance's address, invite links.
 */
export function splitContent(
  content: string,
  emojiByName = EMPTY_EMOJI,
  instanceUrl: string | null = null,
): SplitContent {
  const mentions = parseMentions(content).map((mention) => ({
    start: mention.start,
    end: mention.end,
    part: { kind: "mention", mention } as ContentPart,
  }));
  const gifs = parseGifs(content);
  const locations = parseMessageLocations(content);
  const invites = instanceUrl ? parseMessageInvites(content, instanceUrl) : [];
  const links = parseLinks(content).map((link) => ({
    start: link.start,
    end: link.end,
    part: { kind: "link", text: link.text, href: link.href } as ContentPart,
  }));
  // As with mentions, code and escaped tokens keep their literal text. Links
  // and GIFs start before any emoji inside them and take precedence below.
  const emojis = parseEmojiShortcodes(content).flatMap((match) => {
    const emoji = emojiByName.get(match.name.toLowerCase());
    return emoji?.media?.url
      ? [
          {
            start: match.start,
            end: match.end,
            part: { kind: "emoji", emoji, text: content.slice(match.start, match.end) } as ContentPart,
          },
        ]
      : [];
  });
  const tokens = [
    ...parseEmojis(content).map((emoji) => ({
      start: emoji.start,
      end: emoji.end,
      part: {
        kind: "emoji",
        emoji: { name: emoji.name, media: emojiMedia(emoji) },
        text: `:${emoji.name}:`,
      } as ContentPart,
    })),
    ...mentions,
    ...gifs.map((gif) => ({ start: gif.start, end: gif.end, part: null })),
    ...[...locations, ...invites].map(({ start, end }) => ({ start, end, part: null })),
    ...links,
    ...emojis,
    // the SDK's other parsers already leave code alone, so nothing above starts inside a block
    ...findCodeFences(content).map((fence) => ({
      start: fence.start,
      end: fence.end,
      part: { kind: "code", language: fence.language, code: fence.code } as ContentPart,
    })),
  ].sort((a, b) => a.start - b.start);

  const parts: ContentPart[] = [];
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    if (token.start > cursor) parts.push({ kind: "text", text: content.slice(cursor, token.start) });
    if (token.part) parts.push(token.part);
    cursor = token.end;
  }
  if (cursor < content.length) parts.push({ kind: "text", text: content.slice(cursor) });

  // A message made entirely of previews leaves only the spaces around them.
  const hasText = parts.some((part) => part.kind === "mention" || part.kind === "code" || part.text.trim().length > 0);
  return { parts: hasText ? parts : [], gifs, locations, invites };
}

/** One line of plain text for a preview, with mentions as names, GIFs as a word and spoilers hidden. */
export function previewText(content: string, mentionLabel: (mention: MessageMention) => string): string {
  return messagePreviewText(content, { mentionLabel, singleLine: true });
}

/**
 * A message's text for another app, from the share sheet: as a preview reads it
 * (mentions as names, GIFs as a word, spoilers hidden, since what is shared is
 * read without the message around it), with its lines kept.
 */
export function shareableText(content: string, mentionLabel: (mention: MessageMention) => string): string {
  return messagePreviewText(content, { mentionLabel });
}

/** The address that opens one message, as the web's message links give it: the instance asks who can read it. */
export function messageLink(instanceUrl: string, guid: string): string {
  return `${instanceUrl.replace(/\/+$/, "")}/message/${encodeURIComponent(guid)}`;
}

export type ContentRun =
  | { kind: "text"; parts: ContentPart[]; start: number }
  | { kind: "code"; code: Extract<ContentPart, { kind: "code" }>; start: number };

/**
 * The parts drawn as one paragraph each, between the code blocks drawn as
 * blocks of their own. `start` is the first part's index, a key that stays put.
 */
export function contentRuns(parts: ContentPart[]): ContentRun[] {
  const runs: ContentRun[] = [];
  parts.forEach((part, index) => {
    if (part.kind === "code") {
      runs.push({ kind: "code", code: part, start: index });
      return;
    }
    const last = runs[runs.length - 1];
    if (last?.kind === "text") last.parts.push(part);
    else runs.push({ kind: "text", parts: [part], start: index });
  });
  return runs;
}
