import { useEffect, useState } from "react";
import { findCodeLanguage } from "@refract-chat/sdk";
import type { CodeToken } from "@refract-chat/sdk/highlight";

type Highlight = (code: string, language: string | null) => CodeToken[] | null;

// The grammars are their own chunk, fetched the first time a block names a
// language this app colours; plain blocks never load them.
let highlighter: Highlight | null = null;
let loading: Promise<Highlight> | null = null;
const loadHighlighter = () => {
  loading ??= import("@refract-chat/sdk/highlight").then(({ highlightCode }) => (highlighter = highlightCode));
  // a failed fetch (offline, a new deploy) is tried again by the next block rather than remembered
  loading.catch(() => (loading = null));
  return loading;
};

// Scrolling back and forth remounts the same blocks, so their tokens are kept for a while.
const CACHE_LIMIT = 200;
const cache = new Map<string, CodeToken[] | null>();
function highlighted(highlight: Highlight, code: string, language: string): CodeToken[] | null {
  const key = `${language}\u0000${code}`;
  if (cache.has(key)) return cache.get(key)!;
  const tokens = highlight(code, language);
  cache.set(key, tokens);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return tokens;
}

/**
 * A code block's syntax-coloured tokens, or null while the highlighter loads and
 * for a block in plain text or a language this app doesn't colour.
 */
export function useHighlightedCode(code: string, language: string | null): CodeToken[] | null {
  const known = findCodeLanguage(language)?.id ?? null;
  const [tokens, setTokens] = useState(() => (highlighter && known ? highlighted(highlighter, code, known) : null));

  useEffect(() => {
    if (!known) {
      setTokens(null);
      return;
    }
    if (highlighter) {
      setTokens(highlighted(highlighter, code, known));
      return;
    }
    let active = true;
    loadHighlighter()
      .then((highlight) => active && setTokens(highlighted(highlight, code, known)))
      .catch(() => {
        // the block stays plain, which is all it was before
      });
    return () => {
      active = false;
    };
  }, [code, known]);

  return tokens;
}
