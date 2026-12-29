/**
 * A small markdown subset for chat messages.
 *
 * Deliberately hand written rather than pulled from a markdown library: chat
 * only wants a handful of inline marks plus code, and the output is a tree of
 * plain data that the renderer turns into React elements. Nothing is ever
 * interpreted as html, so a message cannot inject markup.
 *
 * Supported, matching what people already type in chat clients:
 *   ```lang\ncode\n```   fenced code block
 *   `code`               inline code
 *   **bold**             bold
 *   *italic* / _italic_  italic
 *   __underline__        underline
 *   ~~strike~~           strikethrough
 *   ||spoiler||          hidden until clicked
 *   > quote              block quote
 *
 * Mentions and GIFs are tokens rather than marks, and come out as their own
 * nodes wherever they sit in the text. So do bare http(s) urls, which become
 * links - only the link itself, never a preview of the page behind it.
 */

import {
  LITERAL_PATTERN_SOURCE,
  parseEmojis,
  parseGifs,
  parseLinks,
  parseMentions,
  splitCodeFences,
  type MessageEmoji,
  type MessageGif,
  type MessageMention,
} from "@refract-chat/sdk";

export { parseLinks, type MessageLink } from "@refract-chat/sdk";

export type InlineNode =
  | { type: "mention"; mention: MessageMention }
  | { type: "gif"; gif: MessageGif }
  | { type: "emoji"; emoji: MessageEmoji }
  | { type: "link"; href: string; text: string }
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "underline"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "spoiler"; children: InlineNode[] };

export type BlockNode =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "quote"; children: InlineNode[] }
  | { type: "codeBlock"; language: string | null; value: string };

// longest markers first so `**` is not mistaken for two `*`
const INLINE_MARKERS: { marker: string; type: InlineNode["type"] }[] = [
  { marker: "***", type: "bold" },
  { marker: "**", type: "bold" },
  { marker: "__", type: "underline" },
  { marker: "~~", type: "strike" },
  { marker: "||", type: "spoiler" },
  { marker: "*", type: "italic" },
  { marker: "_", type: "italic" },
];

// blocks are taken out before inline text is read, so a fence left in it is
// escaped or unclosed: three literal backticks
const FENCE = "```";

// what the marks are written with
const MARK_CHARACTERS = "*_~|`";

/** The mark characters a run of text holds more than one of: a mark needs two ends, so only these can make one. */
function pairableMarks(text: string): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const character of text)
    if (MARK_CHARACTERS.includes(character)) counts.set(character, (counts.get(character) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([character]) => character));
}

/**
 * Parse inline marks inside a single run of text.
 *
 * Unmatched markers are left as literal characters, so typing `2 * 3 * 4` or a
 * lone asterisk reads as itself rather than silently turning into emphasis.
 *
 * A backslash is an escape only in front of something it stops being read as
 * formatting: a mark's character, a mention, emoji or GIF token, a link, or a
 * quote's `>`. One escapes a whole ``` fence. Anywhere else it is a backslash
 * and shows as typed, however many there are, so `C:\Users\name` and `\\server\share` keep every one.
 */
export function parseInline(text: string): InlineNode[] {
  return parseRun(text, pairableMarks(text), false);
}

/**
 * `pairable` is worked out once for the whole text and handed down, as a mark's
 * own two ends are outside the text inside it. `closed` says a closing mark
 * follows this text, which reads the backslashes in front of it in pairs.
 */
function parseRun(text: string, pairable: ReadonlySet<string>, closed: boolean): InlineNode[] {
  const mentions = new Map(parseMentions(text).map((mention) => [mention.start, mention]));
  const gifs = new Map(parseGifs(text).map((gif) => [gif.start, gif]));
  const emojis = new Map(parseEmojis(text).map((emoji) => [emoji.start, emoji]));
  const links = new Map(parseLinks(text).map((link) => [link.start, link]));
  const nodes: InlineNode[] = [];

  // a GIF's path or a url can hold `_` or `*`, which must never close a mark
  // opened outside it
  // nor can inline code, which stays literal: `a || b` inside a spoiler keeps it open
  const codeSpans = Array.from(text.matchAll(/\\(?:```|[\s\S])|```|`[^`]+`/g))
    .filter((match) => match[0].startsWith("`") && match[0] !== FENCE)
    .map((match) => ({ start: match.index!, end: match.index! + match[0].length }));
  const tokens = [...gifs.values(), ...emojis.values(), ...links.values(), ...codeSpans];
  const isInsideToken = (position: number) => tokens.some((token) => position >= token.start && position < token.end);
  // Whether backslashes ending just before `at`, the first of them at `from`,
  // escape what is there. Only something that would otherwise be read as
  // formatting can be escaped; in front of anything else they are literal.
  const escapes = (at: number, from: number): boolean => {
    if (at >= text.length) return closed;
    const character = text[at];
    if (character === "_") {
      // an underscore only marks at the edge of a word (see the marks below)
      const opens = from === 0 || /[\s(\[{'"]/.test(text[from - 1]);
      const closes = at + 1 >= text.length || /[\s.,!?;:)\]}'"]/.test(text[at + 1]);
      return pairable.has("_") && (opens || closes);
    }
    if (MARK_CHARACTERS.includes(character)) return pairable.has(character);
    // the tokens and links the SDK's parsers leave alone after a backslash
    if (character === "<") return /^<[^>\n]*>/.test(text.slice(at));
    if (character === "@") return /^@(everyone|channel)\b/i.test(text.slice(at, at + 9));
    if (character === "h" || character === "H") return /^https?:\/\//i.test(text.slice(at, at + 8));
    // a quote is only a quote at the start of its line
    if (character === ">") return /(^|\n)[ \t]*$/.test(text.slice(0, from));
    return false;
  };
  // an escaped character is literal, so `\|` can never begin a closing `||`
  const isEscaped = (position: number) => {
    let backslashes = 0;
    while (text[position - 1 - backslashes] === "\\") backslashes += 1;
    return backslashes % 2 === 1 && escapes(position, position - backslashes);
  };
  const findClose = (marker: string, from: number) => {
    let at = text.indexOf(marker, from);
    while (at !== -1) {
      if (isInsideToken(at) || isInsideToken(at + marker.length - 1) || isEscaped(at)) {
        at = text.indexOf(marker, at + 1);
        continue;
      }
      if (marker[0] === "*") {
        const run = /^\*+/.exec(text.slice(at))![0].length;
        // A bold delimiter inside italic text is not the italic closer.
        // Shared endings close the inner mark first: **bold *italic***.
        if (marker === "*" && run % 2 === 0) {
          at = text.indexOf(marker, at + run);
          continue;
        }
        return at + run - marker.length;
      }
      return at;
    }
    return at;
  };
  let buffer = "";

  const flush = () => {
    if (buffer.length > 0) {
      nodes.push({ type: "text", value: buffer });
      buffer = "";
    }
  };

  let index = 0;

  while (index < text.length) {
    const mention = mentions.get(index);
    if (mention) {
      flush();
      nodes.push({ type: "mention", mention });
      index = mention.end;
      continue;
    }
    const gif = gifs.get(index);
    if (gif) {
      flush();
      nodes.push({ type: "gif", gif });
      index = gif.end;
      continue;
    }
    const emoji = emojis.get(index);
    if (emoji) {
      flush();
      nodes.push({ type: "emoji", emoji });
      index = emoji.end;
      continue;
    }
    const link = links.get(index);
    if (link) {
      flush();
      nodes.push({ type: "link", href: link.href, text: link.text });
      index = link.end;
      continue;
    }
    if (text[index] === "\\") {
      let next = index + 1;
      while (text[next] === "\\") next += 1;
      const backslashes = next - index;
      if (!escapes(next, index)) {
        // nothing here to escape: every backslash is one that was typed
        buffer += text.slice(index, next);
        index = next;
      } else if (next >= text.length) {
        // before a closing mark, which they were doubled to keep clear of
        buffer += "\\".repeat(Math.ceil(backslashes / 2));
        index = next;
      } else {
        // read in pairs: each pair is one backslash, and one left over makes the next character literal
        buffer += "\\".repeat(Math.floor(backslashes / 2));
        const escaped = backslashes % 2 === 0 ? "" : text.startsWith(FENCE, next) ? FENCE : text[next];
        buffer += escaped;
        index = next + escaped.length;
      }
      continue;
    }

    if (text.startsWith(FENCE, index)) {
      buffer += FENCE;
      index += FENCE.length;
      continue;
    }

    // inline code wins over every other mark, so `**x**` inside backticks stays
    // literal the way a reader would expect
    if (text[index] === "`") {
      const close = text.indexOf("`", index + 1);
      if (close !== -1 && close > index + 1) {
        flush();
        nodes.push({ type: "code", value: text.slice(index + 1, close) });
        index = close + 1;
        continue;
      }
    }

    let marker = INLINE_MARKERS.find((candidate) => text.startsWith(candidate.marker, index));

    if (marker?.marker === "***") {
      const boldClose = findClose("**", index + 3);
      const italicClose = findClose("*", index + 3);
      // The two opening marks can share a boundary but close separately:
      // ***bold** italic* or ***italic* bold**. The last closer owns the
      // outer mark; a shared *** ending keeps the combined mark below.
      if (boldClose !== -1 && italicClose !== -1 && boldClose + 2 !== italicClose + 1) {
        marker = boldClose > italicClose ? { marker: "**", type: "bold" } : { marker: "*", type: "italic" };
      }
    }

    if (marker) {
      const contentStart = index + marker.marker.length;
      const close = findClose(marker.marker, contentStart);

      // underscore marks only apply at word boundaries, so snake_case
      // identifiers like `my_var_name` are not silently italicised
      const isUnderscore = marker.marker === "_" || marker.marker === "__";
      const openerOk = !isUnderscore || index === 0 || /[\s(\[{'"]/.test(text[index - 1]);
      const closerOk =
        !isUnderscore ||
        close === -1 ||
        close + marker.marker.length >= text.length ||
        /[\s.,!?;:)\]}'"]/.test(text[close + marker.marker.length]);

      // an empty or unterminated span is not a mark
      if (openerOk && closerOk && close !== -1 && close > contentStart) {
        flush();
        const children = parseRun(text.slice(contentStart, close), pairable, true);
        nodes.push({
          type: marker.type,
          children: marker.marker === "***" ? [{ type: "italic", children }] : children,
        } as InlineNode);
        index = close + marker.marker.length;
        continue;
      }
    }

    buffer += text[index];
    index += 1;
  }

  flush();
  return nodes;
}

const LITERAL_PATTERN = new RegExp(LITERAL_PATTERN_SOURCE, "g");

/**
 * Hide `text` behind a spoiler, as `/spoiler` and the composer's menu do.
 *
 * A pipe inside would otherwise close the spoiler early and show the rest, so
 * every pipe outside code is escaped, unless it already is. Backslashes at the
 * very end are doubled: the closing mark reads them in pairs, and an odd one would escape it.
 */
export function wrapSpoiler(text: string): string {
  let escaped = "";
  let cursor = 0;
  const escapeProse = (prose: string) => prose.replace(/\|/g, "\\|");
  for (const match of text.matchAll(LITERAL_PATTERN)) {
    escaped += escapeProse(text.slice(cursor, match.index)) + match[0];
    cursor = match.index! + match[0].length;
  }
  escaped += escapeProse(text.slice(cursor));
  return `||${escaped.replace(/\\+$/, (backslashes) => backslashes + backslashes)}||`;
}

/**
 * Split a message into blocks, pulling fenced code out first.
 *
 * Code fences are handled before anything else so their contents are never
 * touched by inline parsing or emoji substitution. Which text is a code block
 * is the SDK's to say (splitCodeFences), so every client agrees.
 */
export function parseMessageMarkdown(content: string): BlockNode[] {
  if (!content) return [];

  const blocks: BlockNode[] = [];
  for (const segment of splitCodeFences(content)) {
    if (segment.kind === "code") blocks.push({ type: "codeBlock", language: segment.language, value: segment.code });
    else pushTextBlocks(blocks, segment.text);
  }
  return blocks;
}

/** Turn a run of non-code text into paragraph and quote blocks. */
function pushTextBlocks(blocks: BlockNode[], text: string): void {
  if (text.length === 0) return;

  const lines = text.split("\n");
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;

    const joined = paragraph.join("\n");
    if (joined.trim().length > 0) {
      blocks.push({ type: "paragraph", children: parseInline(joined) });
    }
    paragraph = [];
  };

  for (const line of lines) {
    const quote = line.match(/^\s*>\s?(.*)$/);

    if (quote) {
      flushParagraph();

      // consecutive quote lines merge into one block
      const previous = blocks[blocks.length - 1];
      if (previous && previous.type === "quote") {
        previous.children.push({ type: "text", value: "\n" }, ...parseInline(quote[1]));
      } else {
        blocks.push({ type: "quote", children: parseInline(quote[1]) });
      }
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();
}
