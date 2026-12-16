import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  enabledEmojiPacks,
  isEmojiSectionOpen,
  MAX_STANDARD_EMOJI_RESULTS,
  orderEmojiSections,
  searchEmoji,
  standardEmojiFromData,
} from "../src/emojiPicker";
import { STANDARD_EMOJI_PACK_ID } from "../src/types/const";
import type { ICustomEmoji, IEmojiPack } from "../src/types/api.base";

const emoji = (id: number, name: string) => ({ id, name }) as ICustomEmoji;
const pack = (slug: string, emojis: ICustomEmoji[] = []) => ({ slug, name: slug, emojis }) as unknown as IEmojiPack;

describe("emoji picker sections", () => {
  const sectionIds = (order?: string[]) =>
    orderEmojiSections([pack("pepe"), pack("cats"), pack("dogs")], order).map((section) => section.id);

  it("list standard emoji first and packs in instance order until the user picks an order", () => {
    assert.deepEqual(sectionIds(), [STANDARD_EMOJI_PACK_ID, "pepe", "cats", "dogs"]);
    assert.deepEqual(sectionIds([]), [STANDARD_EMOJI_PACK_ID, "pepe", "cats", "dogs"]);
  });

  it("follow a saved emoji order, standard included, with packs added since after it", () => {
    // "gone" is a pack deleted since the order was saved
    assert.deepEqual(sectionIds(["cats", STANDARD_EMOJI_PACK_ID, "gone", "pepe"]), [
      "cats",
      STANDARD_EMOJI_PACK_ID,
      "pepe",
      "dogs",
    ]);
  });

  it("remember which sections are open, with standard open and packs closed by default", () => {
    assert.equal(isEmojiSectionOpen(STANDARD_EMOJI_PACK_ID, undefined), true);
    assert.equal(isEmojiSectionOpen("pepe", undefined), false);
    assert.equal(isEmojiSectionOpen(STANDARD_EMOJI_PACK_ID, { [STANDARD_EMOJI_PACK_ID]: false }), false);
    assert.equal(isEmojiSectionOpen("pepe", { pepe: true, cats: false }), true);
    assert.equal(isEmojiSectionOpen("constructor", {}), false);
  });

  it("leave out the packs the user switched off, and nothing else", () => {
    const packs = [pack("pepe"), pack("cats"), pack("dogs")];
    assert.equal(enabledEmojiPacks(packs, undefined), packs);
    assert.deepEqual(
      enabledEmojiPacks(packs, ["cats", "gone"]).map((entry) => entry.slug),
      ["pepe", "dogs"],
    );
  });
});

describe("emoji picker search", () => {
  const standard = standardEmojiFromData({
    emojis: {
      smileys_people: [
        { n: ["face", "grin", "grinning face"], u: "1f600" },
        { n: ["thumbsup", "thumbs up sign"], u: "1f44d" },
      ],
      flags: [{ n: ["au", "flag-au"], u: "1f1e6-1f1fa" }],
    },
  });

  it("reads emoji-picker-react's data: the character, its full name last, every word as a keyword", () => {
    assert.deepEqual(standard[0], { char: "😀", name: "grinning face", keywords: ["face", "grin", "grinning face"] });
    assert.equal(standard[2].char, "🇦🇺");
  });

  it("merges matches across sections in their order: standard by any word, custom by name", () => {
    const sections = orderEmojiSections(
      [pack("pepe", [emoji(1, "pepe_Grin"), emoji(2, "pepe_sad")]), pack("cats", [emoji(3, "cat_grinning")])],
      ["cats", STANDARD_EMOJI_PACK_ID],
    );
    const found = searchEmoji(sections, standard, "  GRIN ");
    assert.deepEqual(
      found.map((result) => (result.kind === "custom" ? result.emoji.name : result.emoji.char)),
      ["cat_grinning", "😀", "pepe_Grin"],
    );
    assert.deepEqual(searchEmoji(sections, standard, " "), []);
  });

  it("caps standard matches, so a one-letter search doesn't list the whole set", () => {
    const many = Array.from({ length: MAX_STANDARD_EMOJI_RESULTS + 5 }, () => standard[0]);
    assert.equal(
      searchEmoji([{ id: STANDARD_EMOJI_PACK_ID, pack: null }], many, "a").length,
      MAX_STANDARD_EMOJI_RESULTS,
    );
  });
});
