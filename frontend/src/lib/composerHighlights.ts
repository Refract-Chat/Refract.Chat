/** What the composer can paint over its text; each is styled by `::highlight()` in theme.css. */
type ComposerHighlight = "composer-misspelling" | "composer-link";

/**
 * Whether text can be painted through the CSS Custom Highlight API, which
 * styles ranges of text without touching the composer's DOM - wrapping words
 * in elements would fight the browser over the caret on every keystroke.
 */
export function canHighlightComposer(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
}

// every mounted composer's ranges share the one named highlight
const rangesByComposer: Record<ComposerHighlight, Map<HTMLElement, Range[]>> = {
  "composer-misspelling": new Map(),
  "composer-link": new Map(),
};

/** Paint these ranges in one composer, replacing what it had painted under that name before. */
export function setComposerHighlight(name: ComposerHighlight, composer: HTMLElement, ranges: Range[]): void {
  if (!canHighlightComposer()) return;

  const composers = rangesByComposer[name];
  if (ranges.length > 0) composers.set(composer, ranges);
  else composers.delete(composer);

  const all = Array.from(composers.values()).flat();
  if (all.length > 0) CSS.highlights.set(name, new Highlight(...all));
  else CSS.highlights.delete(name);
}
