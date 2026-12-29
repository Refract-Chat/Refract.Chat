import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  emojiMedia,
  emojiToken,
  isStatusEmoji,
  parseEmojis,
  parseEmojiShortcodes,
  parseStatusEmoji,
  replaceEmojiTokens,
} from "../src/emojis";
import { messagePreviewText } from "../src/messagePreview";

const mediaGuid = "media:remote.example:8778:11111111-1111-4111-8111-111111111111";
const token = emojiToken({ name: "party_parrot", mediaGuid, extension: "gif" });

describe("portable custom emoji", () => {
  it("retains immutable media identity, animation format, source positions and local proxy URL", () => {
    const content = `hello ${token}!`;
    const [emoji] = parseEmojis(content);
    assert.equal(content.slice(emoji.start, emoji.end), token);
    assert.equal(emoji.name, "party_parrot");
    assert.equal(emoji.mediaGuid, mediaGuid);
    assert.equal(emoji.extension, "gif");
    assert.equal(emojiMedia(emoji)?.url, `/api/v1/media/custom_emoji/${encodeURIComponent(mediaGuid)}`);
    assert.equal(replaceEmojiTokens(content), "hello :party_parrot:!");
    assert.equal(messagePreviewText(content), "hello :party_parrot:!");
  });

  it("preserves unknown legacy names as readable labels without guessing a local image", () => {
    const unavailable = emojiToken({ name: "same_name", mediaGuid: null, extension: null });
    assert.equal(emojiMedia(parseEmojis(unavailable)[0]), null);
    assert.equal(replaceEmojiTokens(unavailable), ":same_name:");
    assert.deepEqual(parseEmojiShortcodes(unavailable), []);
  });

  it("does not qualify or render code, escapes, URLs, or tokens a second time", () => {
    assert.deepEqual(parseEmojis(`\`${token}\` \`\`\`\n${token}\n\`\`\` \\${token}`), []);
    assert.deepEqual(parseEmojiShortcodes(`\\${token}`), []);
    const content = `\`:party_parrot:\` \\:party_parrot: https://example.test/:party_parrot: ${token} :party_parrot:`;
    const shortcodes = parseEmojiShortcodes(content);
    assert.equal(shortcodes.length, 1);
    assert.equal(content.slice(shortcodes[0].start, shortcodes[0].end), ":party_parrot:");
  });

  it("refuses invalid names, non-media GUIDs, unsafe extensions and malformed origins", () => {
    for (const changes of [
      { name: "../evil" },
      { mediaGuid: mediaGuid.replace("media:", "user:") },
      { mediaGuid: mediaGuid.replace("remote.example:8778", "evil.example/path") },
      { extension: "svg" },
      { extension: "html" },
    ])
      assert.throws(() => emojiToken({ name: "party", mediaGuid, extension: "gif", ...changes }));
    assert.deepEqual(parseEmojis(token.replace(":gif>", ":svg>")), []);
    assert.deepEqual(parseEmojis(token.replace("media:", "user:")), []);
  });

  it("takes one standard or one custom emoji for a status", () => {
    assert.equal(parseStatusEmoji(token)?.mediaGuid, mediaGuid);
    for (const value of ["🎉", "👨‍👩‍👧", token]) assert.equal(isStatusEmoji(value), true, value);
    for (const value of [`${token} hi`, `${token}${token}`, "far too long to be one", { token }, null])
      assert.equal(isStatusEmoji(value), false, String(value));
  });
});
