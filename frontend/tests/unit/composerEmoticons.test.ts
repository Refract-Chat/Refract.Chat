import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ComposerEmoticons } from "../../src/lib/composerEmoticons.ts";

describe("composer emoticon conversions", () => {
  it("restores the exact shortcut with one Backspace and preserves its trailing space", () => {
    const shortcuts = new ComposerEmoticons();
    const converted = shortcuts.convert("hi :-s ", 7)!;
    assert.deepEqual(converted, { text: "hi 😟 ", caret: 6 });
    assert.deepEqual(shortcuts.restore(converted.text, { start: 6, end: 6 }), { text: "hi :-s ", caret: 7 });
    assert.equal(shortcuts.restore("hi :-s ", { start: 7, end: 7 }), null);
    assert.equal(shortcuts.convert("hi :-s  ", 8), null);
    assert.equal(shortcuts.convertForSend("hi :-s still worried :S"), "hi :-s still worried 😟");
  });

  it("handles skin tones and restores emoji directly beside the caret", () => {
    const shortcuts = new ComposerEmoticons();
    const converted = shortcuts.convert("(y) ", 4)!;
    assert.deepEqual(converted, { text: "👍🏻 ", caret: 5 });
    assert.deepEqual(shortcuts.restore(converted.text, { start: 4, end: 4 }), { text: "(y) ", caret: 3 });
  });

  it("restores only the adjacent conversion and preserves other identical shortcuts", () => {
    const shortcuts = new ComposerEmoticons();
    assert.deepEqual(shortcuts.convert(":S :S ", 6), { text: "😟 😟 ", caret: 6 });
    assert.deepEqual(shortcuts.restore("😟 😟 ", { start: 3, end: 3 }), { text: ":S 😟 ", caret: 3 });
    assert.deepEqual(shortcuts.restore(":S 😟 ", { start: 6, end: 6 }), { text: ":S :S ", caret: 6 });
    assert.equal(shortcuts.convertForSend(":S :S :S"), ":S :S 😟");
  });

  it("moves converted and literal shortcuts when other text is edited", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert(":S ", 3);
    shortcuts.sync("before 😟 ");
    assert.deepEqual(shortcuts.restore("before 😟 ", { start: 10, end: 10 }), { text: "before :S ", caret: 10 });
    shortcuts.sync("prefix before :S ");
    shortcuts.sync("prefix before :S after");
    assert.equal(shortcuts.convertForSend("prefix before :S after"), "prefix before :S after");
    shortcuts.sync(":S after");
    assert.equal(shortcuts.convertForSend(":S after :S"), ":S after 😟");
  });

  it("treats an edited restored shortcut as a new shortcut", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert(":S ", 3);
    shortcuts.restore("😟 ", { start: 3, end: 3 });
    shortcuts.sync(":s ");
    assert.deepEqual(shortcuts.convert(":s ", 3), { text: "😟 ", caret: 3 });
  });

  it("leaves selections, manually inserted emoji and distant conversions to normal deletion", () => {
    const shortcuts = new ComposerEmoticons();
    assert.equal(shortcuts.restore("😟 ", { start: 3, end: 3 }), null);
    shortcuts.reset("");
    shortcuts.convert(":S ", 3);
    assert.equal(shortcuts.restore("😟 ", { start: 0, end: 2 }), null);
    assert.equal(shortcuts.restore("😟  ", { start: 4, end: 4 }), null);
    assert.equal(shortcuts.restore("😟 text", { start: 7, end: 7 }), null);
  });

  it("preserves code, custom emoji names, escapes and text beyond the caret", () => {
    const shortcuts = new ComposerEmoticons();
    const text = "`:S` \\:S :Smile: :S (Y)";
    const caret = text.indexOf("(Y)");
    assert.deepEqual(shortcuts.convert(text, caret), { text: "`:S` \\:S :Smile: 😟 (Y)", caret });
    assert.equal(shortcuts.convertForSend("`:S` \\:S :Smile: 😟 (Y)"), "`:S` \\:S :Smile: 😟 👍🏻");
  });

  it("reset discards provenance and literal exceptions for a new draft", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert(":S ", 3);
    shortcuts.restore("😟 ", { start: 3, end: 3 });
    shortcuts.reset(":S ");
    assert.equal(shortcuts.convertForSend(":S "), "😟 ");
    shortcuts.reset("😟 ");
    assert.equal(shortcuts.restore("😟 ", { start: 3, end: 3 }), null);
  });

  it("undo and redo restore conversion provenance and literal decisions", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert(":S ", 3);
    const converted = shortcuts.getState();
    shortcuts.restore("😟 ", { start: 3, end: 3 });
    const restored = shortcuts.getState();
    shortcuts.restoreState("😟 ", converted);
    assert.deepEqual(shortcuts.restore("😟 ", { start: 3, end: 3 }), { text: ":S ", caret: 3 });
    shortcuts.restoreState("😟 ", converted);
    shortcuts.restoreState(":S ", restored);
    assert.equal(shortcuts.convertForSend(":S "), ":S ");
  });

  it("ordinary edits never revive old shortcut decisions", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert(":S ", 3);
    shortcuts.restore("😟 ", { start: 3, end: 3 });
    shortcuts.sync("");
    shortcuts.sync(":S ");
    assert.equal(shortcuts.convertForSend(":S "), "😟 ");
  });

  it("restores conversions beside sentence punctuation while keeping its delimiter", () => {
    const shortcuts = new ComposerEmoticons();
    assert.deepEqual(shortcuts.convert(":S!? ", 5), { text: "😟!? ", caret: 5 });
    assert.deepEqual(shortcuts.restore("😟!? ", { start: 5, end: 5 }), { text: ":S!? ", caret: 5 });
    assert.equal(shortcuts.convertForSend(":S!? "), ":S!? ");
    shortcuts.reset("");
    shortcuts.convert(":S! ", 4);
    assert.deepEqual(shortcuts.restore("😟! ", { start: 3, end: 3 }), { text: ":S! ", caret: 3 });
  });

  it("keeps literal decisions when formatting wraps and unwraps unchanged text", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert("hi :S ", 6);
    shortcuts.restore("hi 😟 ", { start: 6, end: 6 });
    shortcuts.sync("hi :S bye");
    shortcuts.sync("**hi :S bye**");
    assert.deepEqual(shortcuts.getState().literal, [{ start: 5, end: 7, original: ":S" }]);
    shortcuts.sync("hi :S bye");
    assert.equal(shortcuts.convertForSend("hi :S bye"), "hi :S bye");
  });

  it("keeps converted spellings inside a formatted selection", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert("hi :-s ", 7);
    shortcuts.sync("hi 😟 bye");
    shortcuts.sync("**hi 😟 bye**");
    assert.deepEqual(shortcuts.restore("**hi 😟 bye**", { start: 7, end: 7 }), { text: "**hi :-s bye**", caret: 8 });
  });

  it("history states distinguish different shortcuts rendering as the same emoji", () => {
    const shortcuts = new ComposerEmoticons();
    shortcuts.convert("(Y) ", 4);
    const uppercase = shortcuts.getState();
    shortcuts.sync("");
    shortcuts.convert("(y) ", 4);
    const lowercase = shortcuts.getState();
    shortcuts.restoreState("👍🏻 ", uppercase);
    assert.deepEqual(shortcuts.restore("👍🏻 ", { start: 5, end: 5 }), { text: "(Y) ", caret: 4 });
    shortcuts.restoreState("👍🏻 ", lowercase);
    assert.deepEqual(shortcuts.restore("👍🏻 ", { start: 5, end: 5 }), { text: "(y) ", caret: 4 });
    assert.deepEqual(uppercase.converted, [{ start: 0, end: 4, original: "(Y)" }]);
  });
});
