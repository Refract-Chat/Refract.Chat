import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  findMentionQuery,
  fromFederatedMentions,
  mentionToken,
  parseFederatedMentionGuids,
  parseMentions,
  toFederatedMentions,
} from "../src/mentions";

describe("mentions", () => {
  it("recognises only the four supported types and preserves source positions", () => {
    const text = "Hi @Everyone @channel <@role:4> <@user:12> @other";
    const mentions = parseMentions(text);
    assert.deepEqual(
      mentions.map((item) => item.type),
      ["everyone", "channel", "role", "user"],
    );
    for (const mention of mentions) assert.equal(text.slice(mention.start, mention.end), mention.token);
    assert.equal(mentions[3].id, 12);
  });
  it("ignores email addresses, code, escapes, partial words and invalid IDs", () => {
    assert.deepEqual(
      parseMentions(
        "me@everyone.com @everyoneElse `@channel` ```\n<@user:1>\n``` \\@everyone <@role:0> <@user:9007199254740993>",
      ),
      [],
    );
  });
  it("reads mentions between escaped fences, which are not code", () => {
    assert.deepEqual(
      parseMentions("\\```\n<@user:1>\n\\``` ```\n<@user:2>\n```").map((mention) => mention.id),
      [1],
    );
  });
  it("uses stable identifiers for user and role mentions", () => {
    assert.equal(mentionToken("role", 4), "<@role:4>");
    assert.equal(mentionToken("user", 12), "<@user:12>");
    assert.throws(() => mentionToken("user", -1));
  });
});

describe("findMentionQuery", () => {
  it("finds the name being typed before the caret, spaces included", () => {
    assert.deepEqual(findMentionQuery("hi @Ali", 7), { term: "ali", start: 3, end: 7 });
    assert.deepEqual(findMentionQuery("@Alice Sm and more", 9), { term: "alice sm", start: 0, end: 9 });
    assert.deepEqual(findMentionQuery("hi @", 4), { term: "", start: 3, end: 4 });
  });
  it("ignores an @ inside a word, after a token or on an earlier line", () => {
    assert.equal(findMentionQuery("me@example", 10), null);
    assert.equal(findMentionQuery("<@user:5> hi", 12), null);
    assert.equal(findMentionQuery("@Ali\nnext", 9), null);
    assert.equal(findMentionQuery("hi there", 8), null);
  });
});

describe("federated mentions", () => {
  const alice = "user:a.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb";
  const mods = "role:a.example:f4f2ba6f-c028-401e-8d48-4c5079cb8364";

  it("swaps local ids for GUIDs and back, leaving code alone", () => {
    const local = "hi <@user:12> and <@role:4>, not `<@user:12>`";
    const wire = toFederatedMentions(local, (type, id) =>
      type === "user" && id === 12 ? alice : id === 4 ? mods : null,
    );
    assert.equal(wire, `hi <@guid:${alice}> and <@guid:${mods}>, not \`<@user:12>\``);
    assert.deepEqual(parseFederatedMentionGuids(wire), [alice, mods]);
    const back = fromFederatedMentions(wire, (guid) => (guid === alice ? 30 : guid === mods ? 9 : null));
    assert.equal(back, "hi <@user:30> and <@role:9>, not `<@user:12>`");
  });

  it("drops what the other side can't resolve to plain text", () => {
    assert.equal(
      toFederatedMentions("<@user:5>", () => null),
      "@user",
    );
    assert.equal(
      fromFederatedMentions(`<@guid:${alice}>`, () => null),
      "@user",
    );
    assert.equal(
      fromFederatedMentions(`\`<@guid:${alice}>\``, () => 1),
      `\`<@guid:${alice}>\``,
    );
  });
});
