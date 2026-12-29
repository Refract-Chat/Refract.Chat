import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";

export interface MessageLink {
  href: string;
  text: string;
  start: number;
  end: number;
}

// Sentence punctuation and unmatched closing brackets stay outside the link.
const LINK_TRAILING_PUNCTUATION = /[.,:;!?*_~'"]$/;
const LINK_BRACKETS: Record<string, string> = { ")": "(", "]": "[" };

const LINK = new RegExp(LITERAL_PATTERN_SOURCE + /|(?<![\p{L}\p{N}_])(https?:\/\/[^\s<>"`|\\]+)/u.source, "giu");

const countOf = (text: string, character: string) => text.split(character).length - 1;

/**
 * Bare http(s) URLs, shared by the browser and native message renderers.
 * Code and escaped text stay literal, and every accepted URL is serialized
 * again so the address opened is exactly the one the parser accepted.
 */
export function parseLinks(text: string): MessageLink[] {
  const links: MessageLink[] = [];

  for (const match of text.matchAll(LINK)) {
    let candidate = match[1];
    if (!candidate) continue;

    for (;;) {
      const last = candidate[candidate.length - 1];
      const opener = LINK_BRACKETS[last];
      if (
        LINK_TRAILING_PUNCTUATION.test(candidate) ||
        (opener && countOf(candidate, last) > countOf(candidate, opener))
      ) {
        candidate = candidate.slice(0, -1);
        continue;
      }
      break;
    }

    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) continue;

    links.push({ href: url.href, text: candidate, start: match.index!, end: match.index! + candidate.length });
  }

  return links;
}

const PROTECTED = new RegExp(
  LITERAL_PATTERN_SOURCE + /|\|\|(?:\\[\s\S]|[^\\])+?\|\||!?\[[^\]\n]*\]\([^\n]*?\)/.source,
  "g",
);

/** The links a preview may stand in for: not one in code, behind a spoiler, or given a label of its own. */
export function parsePreviewLinks(content: string): MessageLink[] {
  const protectedRanges = [...content.matchAll(PROTECTED)].map((match) => ({
    start: match.index!,
    end: match.index! + match[0].length,
  }));
  return parseLinks(content).filter(
    (link) => !protectedRanges.some((range) => link.start < range.end && link.end > range.start),
  );
}
