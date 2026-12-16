import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  DEFAULT_QUICK_REACTIONS,
  emojiInMessage,
  pinQuickReaction,
  quickReactionKeys,
  quickReactions,
  rankEmojiUsage,
  recordEmojiUses,
  unpinQuickReaction,
} from "../src/emojiUsage";
import { reactionFromKey, reactionKey } from "../src/reactions";
import { MAX_EMOJI_USAGE_ENTRIES } from "../src/types/const";
import type { ICustomEmoji } from "../src/types/api.base";

describe("quick reactions", () => {
  it("names reactions as their emojiKey does", () => {
    assert.equal(reactionKey({ emoji: "🔥" }), "🔥");
    assert.equal(reactionKey({ customEmojiId: 12 }), "custom:12");
    assert.deepEqual(reactionFromKey("custom:12"), { customEmojiId: 12 });
    assert.deepEqual(reactionFromKey("👍🏽"), { emoji: "👍🏽" });
    for (const broken of ["custom:", "custom:0", "custom:1.5", "custom:abc", ""]) {
      assert.equal(reactionFromKey(broken), null, broken);
    }
  });

  it("counts each use and ranks the most used first, then the most recent", () => {
    let usage = recordEmojiUses(undefined, ["🔥", "😂"], 1);
    usage = recordEmojiUses(usage, ["🔥"], 2);
    usage = recordEmojiUses(usage, ["🎉"], 3);
    // the same emoji twice in one go counts once
    usage = recordEmojiUses(usage, ["😂", "😂"], 4);
    assert.deepEqual(usage["🔥"], { count: 2, lastUsedAt: 2 });
    assert.deepEqual(usage["😂"], { count: 2, lastUsedAt: 4 });
    assert.deepEqual(rankEmojiUsage(usage), ["😂", "🔥", "🎉"]);
  });

  it("keeps the tally bounded without ever dropping the emoji just used", () => {
    let usage = recordEmojiUses(undefined, [], 0);
    for (let index = 0; index < MAX_EMOJI_USAGE_ENTRIES; index += 1) {
      usage = recordEmojiUses(usage, [`e${index}`], index);
      usage = recordEmojiUses(usage, [`e${index}`], index);
    }
    usage = recordEmojiUses(usage, ["newcomer"], 1000);
    assert.equal(Object.keys(usage).length, MAX_EMOJI_USAGE_ENTRIES);
    assert.deepEqual(usage.newcomer, { count: 1, lastUsedAt: 1000 });
    // the oldest of the least used made room
    assert.equal(usage.e0, undefined);
    assert.ok(usage.e1);
  });

  it("fills five quick reactions with the most used that are still available, then the defaults", () => {
    assert.deepEqual(
      quickReactionKeys(undefined, () => true),
      DEFAULT_QUICK_REACTIONS,
    );
    const usage = {
      "🔥": { count: 9, lastUsedAt: 1 },
      "custom:7": { count: 8, lastUsedAt: 1 },
      "custom:8": { count: 7, lastUsedAt: 1 },
      "👍": { count: 1, lastUsedAt: 1 },
    };
    // custom:8 belongs to a pack since turned off; 👍 is used, so the defaults fill in without it
    const [happy, sad] = DEFAULT_QUICK_REACTIONS;
    assert.deepEqual(
      quickReactionKeys(usage, (key) => key !== "custom:8"),
      ["🔥", "custom:7", "👍", happy, sad],
    );
  });

  it("starts as happy, sad, laughing, thumbs up and a heart", () => {
    assert.deepEqual(
      DEFAULT_QUICK_REACTIONS.map((emoji) => [...emoji].map((point) => point.codePointAt(0)!.toString(16))),
      [["1f600"], ["1f622"], ["1f602"], ["1f44d"], ["2764", "fe0f"]],
    );
  });

  it("puts pinned emoji first, where no amount of using others can move them", () => {
    const usage = {
      "🔥": { count: 90, lastUsedAt: 1 },
      "🎉": { count: 80, lastUsedAt: 1 },
      "custom:8": { count: 70, lastUsedAt: 1 },
    };
    const available = (key: string) => key !== "custom:8";
    assert.deepEqual(quickReactionKeys(usage, available, ["🐢", "🎉"]), [
      "🐢",
      "🎉",
      "🔥",
      ...DEFAULT_QUICK_REACTIONS.slice(0, 2),
    ]);
    // a pinned emoji from a pack since turned off makes room rather than leaving a gap
    assert.deepEqual(quickReactionKeys(usage, available, ["custom:8", "🐢"]).slice(0, 2), ["🐢", "🔥"]);
    const five = ["🐢", "🐙", "🦊", "🐝", "🦉"];
    assert.deepEqual(quickReactionKeys(usage, available, five), five);
  });

  it("describes the row with the custom emoji to draw, offering only those that can be picked", () => {
    const parrot = { id: 7, name: "parrot" } as ICustomEmoji;
    const usage = { "custom:7": { count: 9, lastUsedAt: 1 }, "custom:8": { count: 8, lastUsedAt: 1 } };
    const [first, second] = quickReactions(usage, ["🐢"], new Map([[7, parrot]]));
    assert.deepEqual(first, {
      key: "🐢",
      reaction: { emoji: "🐢" },
      customEmoji: undefined,
      label: "🐢",
      pinned: true,
    });
    assert.deepEqual(second, {
      key: "custom:7",
      reaction: { customEmojiId: 7 },
      customEmoji: parrot,
      label: ":parrot:",
      pinned: false,
    });
  });

  it("pins an emoji dropped on a slot, after those already pinned, replacing one only when all are", () => {
    assert.deepEqual(pinQuickReaction(undefined, "🐢", 3), ["🐢"], "past the pinned, it lands after them");
    assert.deepEqual(pinQuickReaction(["🐢", "🐙"], "🦊", 0), ["🦊", "🐢", "🐙"]);
    assert.deepEqual(pinQuickReaction(["🐢", "🐙", "🦊"], "🐢", 2), ["🐙", "🦊", "🐢"], "a pinned one moves");
    const full = ["🐢", "🐙", "🦊", "🐝", "🦉"];
    assert.deepEqual(pinQuickReaction(full, "🐸", 1), ["🐢", "🐸", "🦊", "🐝", "🦉"]);
    assert.deepEqual(pinQuickReaction(full, "🐸", 9), ["🐢", "🐙", "🦊", "🐝", "🐸"]);
    assert.deepEqual(
      pinQuickReaction(full, "🦉", 0),
      ["🦉", "🐢", "🐙", "🦊", "🐝"],
      "moving in a full row replaces nothing",
    );
    assert.deepEqual(unpinQuickReaction(full, "🦊"), ["🐢", "🐙", "🐝", "🦉"]);
    assert.deepEqual(unpinQuickReaction(undefined, "🦊"), []);
  });

  it("finds each emoji in a sent message once, standard and custom, but not text symbols", () => {
    const ids: Record<string, number> = { partyparrot: 4 };
    const heart = DEFAULT_QUICK_REACTIONS[4];
    assert.deepEqual(
      emojiInMessage(`gg 🎉🎉 :PartyParrot: :unknown: 👍🏽 🇦🇺 ${heart} © ™ ❤`, (name) => ids[name]),
      ["custom:4", "🎉", "👍🏽", "🇦🇺", heart],
    );
  });

  it("keeps joined, keycap and tagged emoji whole", () => {
    const family = "👨‍👩‍👧";
    const keycap = "1️⃣";
    const scotland = "🏴󠁧󠁢󠁳󠁣󠁴󠁿";
    const rainbow = "🏳️‍🌈";
    assert.deepEqual(
      emojiInMessage(`${family}${keycap} 1 ${scotland}${rainbow}`, () => undefined),
      [family, keycap, scotland, rainbow],
    );
  });
});
