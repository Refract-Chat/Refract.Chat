import assert from "node:assert/strict";

import { compileMeiliFilter, matchesFilter } from "../../src/lib/search/meiliFilter";
import { toSearchableText } from "../../src/lib/search/document";
import { bytesToStringOffsets } from "../../src/lib/search/meiliEngine";

describe("search library", () => {
  describe("compileMeiliFilter", () => {
    it("lists open channels together and bounds the rest", () => {
      assert.strictEqual(
        compileMeiliFilter({
          channels: [{ channelId: 1 }, { channelId: 2, after: null }, { channelId: 7, after: 1000 }],
        }),
        "(channelId IN [1, 2] OR (channelId = 7 AND createdAt > 1000))",
      );
    });

    it("adds the optional narrowing clauses", () => {
      assert.strictEqual(
        compileMeiliFilter({ channels: [{ channelId: 3 }], authorId: 9, before: 50, after: 10 }),
        "channelId IN [3] AND authorId = 9 AND createdAt < 50 AND createdAt > 10",
      );
    });

    it("refuses to build a filter for no channels", () => {
      assert.strictEqual(compileMeiliFilter({ channels: [] }), null);
    });

    it("only ever splices integers", () => {
      assert.throws(() => compileMeiliFilter({ channels: [{ channelId: "1] OR channelId > 0" as any }] }));
      assert.throws(() => compileMeiliFilter({ channels: [{ channelId: 1 }], authorId: 1.5 }));
    });

    it("agrees with the in-memory predicate", () => {
      const filter = { channels: [{ channelId: 1 }, { channelId: 2, after: 100 }], authorId: 5 };
      const at = (channelId: number, createdAt: number, authorId = 5) => ({ channelId, createdAt, authorId });
      assert.strictEqual(matchesFilter(at(1, 0), filter), true);
      assert.strictEqual(matchesFilter(at(2, 100), filter), false);
      assert.strictEqual(matchesFilter(at(2, 101), filter), true);
      assert.strictEqual(matchesFilter(at(3, 500), filter), false);
      assert.strictEqual(matchesFilter(at(1, 0, 6), filter), false);
    });
  });

  describe("toSearchableText", () => {
    it("blanks mention and gif tokens without moving the words around them", () => {
      const content = "hey <@user:12> look <gif:klipy/ii/abc/c4/80/XtfNihJm.webp:356x200> nice";
      const text = toSearchableText(content);
      assert.strictEqual(text.length, content.length);
      assert.strictEqual(text.indexOf("look"), content.indexOf("look"));
      assert.strictEqual(text.indexOf("nice"), content.indexOf("nice"));
      assert.ok(!text.includes("user"));
      assert.ok(!text.includes("klipy"));
    });

    it("treats missing content as empty", () => {
      assert.strictEqual(toSearchableText(null), "");
    });
  });

  describe("bytesToStringOffsets", () => {
    it("turns meili's UTF-8 byte offsets into string indices", () => {
      // as meilisearch reported it for this text: "hello" starts at byte 17
      const content = "über café 😀 hello wörld";
      const [match] = bytesToStringOffsets(content, [{ start: 17, length: 5 }]);
      assert.strictEqual(content.slice(match.start, match.start + match.length), "hello");

      const [accented] = bytesToStringOffsets(content, [{ start: 23, length: 6 }]);
      assert.strictEqual(content.slice(accented.start, accented.start + accented.length), "wörld");
    });
  });
});
