import assert from "node:assert/strict";
import { test } from "node:test";

import { STANDARD_EMOJI_PACK_ID } from "@refract-chat/sdk";

import { emojiPickerRows } from "../src/lib/emojiPickerRows.ts";

const standard = Array.from({ length: 10 }, (_, index) => ({ char: `s${index}`, name: `s${index}`, keywords: [] }));
const pack = (slug, count) => ({
  slug,
  name: slug.toUpperCase(),
  emojis: Array.from({ length: count }, (_, index) => ({ id: index + 1, name: `${slug}${index}` })),
});
const sections = [
  { id: STANDARD_EMOJI_PACK_ID, pack: null },
  { id: "pepe", pack: pack("pepe", 3) },
  { id: "cats", pack: pack("cats", 2) },
];
const rows = (overrides) =>
  emojiPickerRows({
    sections,
    standard,
    results: null,
    isOpen: (id) => id !== "cats",
    columns: 4,
    headerHeight: 40,
    rowHeight: 30,
    ...overrides,
  });

test("sections take a header each, and only open ones lay out their emoji, a row of columns at a time", () => {
  const picker = rows();
  assert.deepEqual(
    picker.rows.map((row) => (row.kind === "header" ? `${row.label}:${row.open}` : row.cells.length)),
    ["Standard emoji:true", 4, 4, 2, "PEPE:true", 3, "CATS:false"],
  );
  assert.deepEqual(picker.headers, [0, 4, 6]);
  assert.deepEqual(picker.offsets, [0, 40, 70, 100, 130, 170, 200]);
  assert.equal(picker.rows[0].count, null);
  assert.equal(picker.rows[4].count, 3);
  assert.deepEqual(picker.rows[5].cells[0], { kind: "custom", emoji: sections[1].pack.emojis[0] });
  assert.deepEqual(picker.rows[1].cells[0], { kind: "standard", emoji: standard[0] });
  assert.equal(new Set(picker.rows.map((row) => row.key)).size, picker.rows.length, "keys are unique");
});

test("a lone section needs no header and stays open, as the status picker's standard set does", () => {
  const picker = rows({ sections: [sections[0]], isOpen: () => false });
  assert.deepEqual(picker.headers, []);
  assert.deepEqual(
    picker.rows.map((row) => row.cells.length),
    [4, 4, 2],
  );
});

test("a search is one run of rows with no headers", () => {
  const results = standard.slice(0, 5).map((emoji) => ({ kind: "standard", emoji }));
  const picker = rows({ results });
  assert.deepEqual(picker.headers, []);
  assert.deepEqual(
    picker.rows.map((row) => row.cells.length),
    [4, 1],
  );
  assert.deepEqual(picker.offsets, [0, 30]);
  assert.deepEqual(rows({ results: [] }).rows, []);
});
