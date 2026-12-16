import type { EmojiSearchResult, EmojiSection, StandardEmoji } from "@refract-chat/sdk";

export type PickerRow =
  | { kind: "header"; key: string; id: string; label: string; count: number | null; open: boolean }
  | { kind: "cells"; key: string; cells: EmojiSearchResult[] };

export interface PickerRows {
  rows: PickerRow[];
  /** each row's distance from the top, for FlatList's getItemLayout */
  offsets: number[];
  /** where the section headers are, to keep them in view while their section scrolls */
  headers: number[];
}

interface PickerRowsInput {
  sections: EmojiSection[];
  standard: StandardEmoji[];
  /** what a search found; null while not searching */
  results: EmojiSearchResult[] | null;
  isOpen: (id: string) => boolean;
  columns: number;
  headerHeight: number;
  rowHeight: number;
}

/**
 * The emoji picker as fixed-height rows, so a list of thousands only draws
 * what is on screen: a header per section, and the open ones' emoji, a row of
 * `columns` at a time. A search is one run of rows with no headers, as on the
 * web. A lone section (standard emoji only) needs no header, and is always open.
 */
export function emojiPickerRows(input: PickerRowsInput): PickerRows {
  const { sections, standard, results, isOpen, columns, headerHeight, rowHeight } = input;
  const rows: PickerRow[] = [];
  const offsets: number[] = [];
  const headers: number[] = [];
  let top = 0;

  const push = (row: PickerRow) => {
    if (row.kind === "header") headers.push(rows.length);
    rows.push(row);
    offsets.push(top);
    top += row.kind === "header" ? headerHeight : rowHeight;
  };
  const pushCells = (prefix: string, cells: EmojiSearchResult[]) => {
    for (let start = 0; start < cells.length; start += columns) {
      push({ kind: "cells", key: `${prefix}:${start}`, cells: cells.slice(start, start + columns) });
    }
  };

  if (results) {
    pushCells("search", results);
    return { rows, offsets, headers };
  }

  const titled = sections.length > 1;
  for (const { id, pack } of sections) {
    const open = !titled || isOpen(id);
    if (titled) {
      push({
        kind: "header",
        key: `header:${id}`,
        id,
        label: pack ? pack.name : "Standard emoji",
        count: pack ? pack.emojis.length : null,
        open,
      });
    }
    if (!open) continue;
    pushCells(
      id,
      pack
        ? pack.emojis.map((emoji) => ({ kind: "custom", emoji }))
        : standard.map((emoji) => ({ kind: "standard", emoji })),
    );
  }

  return { rows, offsets, headers };
}
