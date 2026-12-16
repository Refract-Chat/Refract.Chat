import { findEmoticons } from "./emoticons.ts";

interface TrackedEmoticon {
  readonly start: number;
  readonly end: number;
  readonly original: string;
}

interface ComposerEdit {
  text: string;
  caret: number;
}

export interface ComposerEmoticonState {
  readonly converted: readonly TrackedEmoticon[];
  readonly literal: readonly TrackedEmoticon[];
}

/** Remember which emoji were typed as shortcuts, and which conversions were declined. */
export class ComposerEmoticons {
  private text = "";
  private converted: TrackedEmoticon[] = [];
  private literal: TrackedEmoticon[] = [];

  reset(text: string): void {
    this.restoreState(text);
  }

  /** Each editor history snapshot owns its exact shortcut spellings and decisions. */
  getState(): ComposerEmoticonState {
    return {
      converted: this.converted.map((span) => ({ ...span })),
      literal: this.literal.map((span) => ({ ...span })),
    };
  }

  restoreState(text: string, state?: ComposerEmoticonState): void {
    this.text = text;
    this.converted = state ? state.converted.map((span) => ({ ...span })) : [];
    this.literal = state ? state.literal.map((span) => ({ ...span })) : [];
  }

  /** Move tracked spans with an edit, discarding any span whose contents were edited. */
  sync(text: string): void {
    if (text === this.text) return;

    let start = 0;
    while (start < text.length && start < this.text.length && text[start] === this.text[start]) start += 1;
    let previousEnd = this.text.length;
    let nextEnd = text.length;
    while (previousEnd > start && nextEnd > start && this.text[previousEnd - 1] === text[nextEnd - 1]) {
      previousEnd -= 1;
      nextEnd -= 1;
    }
    const delta = nextEnd - previousEnd;
    const previousMiddle = this.text.slice(start, previousEnd);
    const nextMiddle = text.slice(start, nextEnd);
    // Formatting can insert or remove markers on both sides of a selection.
    // Preserve its unchanged interior only when there is one possible match.
    const uniqueIndex = (haystack: string, needle: string) => {
      if (!needle) return -1;
      const index = haystack.indexOf(needle);
      return index !== -1 && haystack.indexOf(needle, index + 1) === -1 ? index : -1;
    };
    const wrappedAt = uniqueIndex(nextMiddle, previousMiddle);
    const unwrappedAt = wrappedAt === -1 ? uniqueIndex(previousMiddle, nextMiddle) : -1;
    const retained =
      wrappedAt !== -1
        ? { start, end: previousEnd, delta: wrappedAt }
        : unwrappedAt !== -1
          ? { start: start + unwrappedAt, end: start + unwrappedAt + nextMiddle.length, delta: -unwrappedAt }
          : null;
    const remap = (spans: TrackedEmoticon[]) =>
      spans.flatMap((span) => {
        if (span.end <= start) return [span];
        if (span.start >= previousEnd) return [{ ...span, start: span.start + delta, end: span.end + delta }];
        if (retained && span.start >= retained.start && span.end <= retained.end) {
          return [{ ...span, start: span.start + retained.delta, end: span.end + retained.delta }];
        }
        return [];
      });
    this.converted = remap(this.converted);
    this.literal = remap(this.literal);
    this.text = text;
  }

  /** Convert completed shortcuts before the caret while preserving declined conversions. */
  convert(text: string, caret: number): ComposerEdit | null {
    this.sync(text);
    const matches = findEmoticons(text.slice(0, caret)).filter(
      (match) => !this.literal.some((span) => match.start < span.end && match.end > span.start),
    );
    if (!matches.length) return null;

    let next = text;
    let nextCaret = caret;
    // Applying one replacement at a time keeps existing tracked spans between
    // two shortcuts, as well as those before and after them.
    for (const match of matches.reverse()) {
      next = next.slice(0, match.start) + match.emoji + next.slice(match.end);
      this.sync(next);
      this.converted.push({ start: match.start, end: match.start + match.emoji.length, original: match.text });
      nextCaret += match.emoji.length - match.text.length;
    }
    return { text: next, caret: nextCaret };
  }

  /** One Backspace beside an automatic emoji restores its exact shortcut spelling. */
  restore(text: string, selection: { start: number; end: number }): ComposerEdit | null {
    this.sync(text);
    if (selection.start !== selection.end) return null;
    const caret = selection.start;
    const match = this.converted.find((span) => span.end <= caret && /^[.,!?]*\s?$/.test(text.slice(span.end, caret)));
    if (!match) return null;

    const next = text.slice(0, match.start) + match.original + text.slice(match.end);
    this.sync(next);
    this.literal.push({ start: match.start, end: match.start + match.original.length, original: match.original });
    return { text: next, caret: caret + match.original.length - (match.end - match.start) };
  }

  /** Sending also converts a final shortcut, but never one the author restored. */
  convertForSend(text: string): string {
    this.sync(text);
    let next = text;
    for (const match of findEmoticons(text).reverse()) {
      if (this.literal.some((span) => match.start < span.end && match.end > span.start)) continue;
      next = next.slice(0, match.start) + match.emoji + next.slice(match.end);
    }
    return next;
  }
}
