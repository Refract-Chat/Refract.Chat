import { CODE_FENCE_LANGUAGE, LITERAL_PATTERN_SOURCE, findOpeningFence } from "@refract-chat/sdk";

export type ComposerFormat = "bold" | "italic";

type Selection = { start: number; end: number };

const hasFormat = (stars: number, format: ComposerFormat) =>
  stars >= 1 && stars <= 3 && (format === "bold" ? stars >= 2 : stars % 2 === 1);

const leadingStars = (text: string) => /^\*+/.exec(text)?.[0].length ?? 0;
const trailingStars = (text: string) => /\*+$/.exec(text)?.[0].length ?? 0;

// Escaped punctuation and code do not toggle the surrounding Markdown mark.
const FORMAT_RUNS = new RegExp(`${LITERAL_PATTERN_SOURCE}|\\*+`, "g");
const formatRuns = (text: string, format: ComposerFormat) =>
  Array.from(text.matchAll(FORMAT_RUNS)).filter((run) => run[0].startsWith("*") && hasFormat(run[0].length, format));

/**
 * Keyboard formatting belongs in the message text: browser-only <b>/<i>
 * styles cannot survive sending, draft restoration or an emoji rerender.
 */
export function toggleComposerFormatting(
  text: string,
  selection: Selection,
  format: ComposerFormat,
): { text: string; start: number; end: number } {
  const width = format === "bold" ? 2 : 1;
  const marker = "*".repeat(width);
  let start = Math.max(0, Math.min(selection.start, selection.end, text.length));
  let end = Math.max(start, Math.min(Math.max(selection.start, selection.end), text.length));

  const remove = (from: number, to: number, inside: Selection) => ({
    text: text.slice(0, from) + text.slice(from + width, to - width) + text.slice(to),
    start: inside.start - width,
    end: inside.end - width,
  });

  if (start === end) {
    const before = trailingStars(text.slice(0, start));
    const after = leadingStars(text.slice(start));

    // An empty pair is a toggle, including one nested inside the other mark.
    if (before === after && hasFormat(before, format)) {
      return remove(start - before, end + after, { start, end });
    }

    // At the closing delimiter, resume typing outside the formatted span.
    // The nearest matching opener must have text after it; a mark starting
    // immediately after the caret is not a closing delimiter.
    if (hasFormat(after, format)) {
      const runs = formatRuns(text.slice(0, start), format);
      const opener = runs[runs.length - 1];
      if (runs.length % 2 === 1 && opener.index! + opener[0].length < start) {
        return { text, start: start + after, end: start + after };
      }
    }

    return {
      text: text.slice(0, start) + marker + marker + text.slice(end),
      start: start + width,
      end: start + width,
    };
  }

  // Whitespace stays outside the mark, including newlines at either edge.
  const selected = text.slice(start, end);
  const leading = /^\s*/.exec(selected)![0].length;
  const trailing = /\s*$/.exec(selected)![0].length;
  if (leading === selected.length) return { text, start, end };
  start += leading;
  end -= trailing;

  const contents = text.slice(start, end);
  const innerBefore = leadingStars(contents);
  const innerAfter = trailingStars(contents);
  // A full marked selection can be toggled too, as with Ctrl+A then Ctrl+B.
  if (innerBefore === innerAfter && contents.length > innerBefore + innerAfter && hasFormat(innerBefore, format)) {
    if (formatRuns(contents.slice(innerBefore, -innerAfter), format).length === 0) {
      return remove(start, end, { start: start + width, end: end - width });
    }

    // Several independent spans are not one enclosing mark. Apply the mark
    // to the whole selection, retaining any other style those spans carry.
    let normalized = "";
    let cursor = 0;
    for (const run of formatRuns(contents, format)) {
      normalized += contents.slice(cursor, run.index!) + run[0].slice(width);
      cursor = run.index! + run[0].length;
    }
    normalized += contents.slice(cursor);
    return {
      text: text.slice(0, start) + marker + normalized + marker + text.slice(end),
      start: start + width,
      end: start + width + normalized.length,
    };
  }

  const before = trailingStars(text.slice(0, start));
  const after = leadingStars(text.slice(end));
  if (before === after && hasFormat(before, format) && formatRuns(contents, format).length === 0) {
    return remove(start - before, end + after, { start, end });
  }

  return {
    text: text.slice(0, start) + marker + contents + marker + text.slice(end),
    start: start + width,
    end: end + width,
  };
}

const FENCE = "```";

/** A fenced code block in the composer's text, closed or still being typed. */
export interface ComposerCodeBlock {
  /** where its opening ``` starts */
  start: number;
  /** where the opening line ends: its newline, or the end of the block when it has none */
  openLineEnd: number;
  /** the language the opening line names, as the message view will read it; null for none */
  language: string | null;
  /** where the closing ``` starts, or null while the block is unclosed */
  close: number | null;
}

/** Every fenced block, paired as the message view pairs them; an unclosed last fence runs to the end. */
export function composerCodeBlocks(text: string): ComposerCodeBlock[] {
  const blocks: ComposerCodeBlock[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = findOpeningFence(text, cursor);
    if (start === -1) break;
    const afterOpen = start + FENCE.length;
    const closeAt = text.indexOf(FENCE, afterOpen);
    const close = closeAt === -1 ? null : closeAt;
    const end = close ?? text.length;
    const newline = text.indexOf("\n", afterOpen);
    const hasNewline = newline !== -1 && newline < end;
    const firstLine = hasNewline ? text.slice(afterOpen, newline).trim() : "";
    blocks.push({
      start,
      openLineEnd: hasNewline ? newline : end,
      language: hasNewline && CODE_FENCE_LANGUAGE.test(firstLine) ? firstLine.toLowerCase() : null,
      close,
    });
    if (close === null) break;
    cursor = close + FENCE.length;
  }
  return blocks;
}

/**
 * The block the caret is inside: past its opening ``` and not past its closing
 * one. There, Enter adds a line of code rather than sending, as in an editor.
 */
export function codeBlockAt(text: string, caret: number): ComposerCodeBlock | null {
  return (
    composerCodeBlocks(text).find(
      (block) => caret >= block.start + FENCE.length && caret <= (block.close ?? text.length),
    ) ?? null
  );
}

/**
 * Name `language` on a block's opening line (null names none), keeping the
 * code as it is: a language already named is replaced, and code that starts on
 * the opening line moves down a line under the new name. The caret keeps its
 * place in the code.
 */
export function setCodeBlockLanguage(
  text: string,
  block: ComposerCodeBlock,
  language: string | null,
  caret: number,
): { text: string; caret: number } {
  const afterOpen = block.start + FENCE.length;
  let from = afterOpen;
  let to = afterOpen;
  let inserted: string;
  if (block.language !== null) {
    // the named language is the whole opening line, give or take spaces
    to = block.openLineEnd;
    inserted = language ?? "";
  } else if (language === null) {
    return { text, caret };
  } else if (
    text.slice(afterOpen, block.openLineEnd).trim() === "" &&
    block.openLineEnd < (block.close ?? text.length)
  ) {
    // an empty opening line takes the name
    to = block.openLineEnd;
    inserted = language;
  } else {
    // code on the opening line (or a block on one line) goes below the name
    inserted = `${language}\n`;
  }
  const next = text.slice(0, from) + inserted + text.slice(to);
  const shift = inserted.length - (to - from);
  return { text: next, caret: caret >= to ? caret + shift : caret <= from ? caret : from + inserted.length };
}

/**
 * A code block in `language` (null for none) around the selection, on lines of
 * its own, with the caret at the end of its code: on the empty line inside it
 * when nothing was selected.
 */
export function insertCodeBlock(
  text: string,
  selection: Selection,
  language: string | null,
): { text: string; caret: number } {
  const start = Math.max(0, Math.min(selection.start, selection.end, text.length));
  const end = Math.max(start, Math.min(Math.max(selection.start, selection.end), text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);
  const code = text.slice(start, end);
  const lead = before.length > 0 && !before.endsWith("\n") ? "\n" : "";
  const trail = after.length > 0 && !after.startsWith("\n") ? "\n" : "";
  const open = `${lead}${FENCE}${language ?? ""}\n`;
  return {
    text: `${before}${open}${code}\n${FENCE}${trail}${after}`,
    caret: start + open.length + code.length,
  };
}
