import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  codeBlockAt,
  composerCodeBlocks,
  insertCodeBlock,
  setCodeBlockLanguage,
  toggleComposerFormatting,
} from "../../src/lib/composerFormatting.ts";
import { parseMessageMarkdown } from "../../src/lib/messageMarkdown.ts";
import { parseInline } from "../../src/lib/messageMarkdown.ts";

describe("composer formatting shortcuts", () => {
  it("wraps the selected text and keeps that text selected", () => {
    assert.deepEqual(toggleComposerFormatting("hello world", { start: 6, end: 11 }, "bold"), {
      text: "hello **world**",
      start: 8,
      end: 13,
    });
    assert.deepEqual(toggleComposerFormatting("hello world", { start: 6, end: 11 }, "italic"), {
      text: "hello *world*",
      start: 7,
      end: 12,
    });
  });

  it("toggles the same mark off with either its contents or the entire marked span selected", () => {
    for (const format of ["bold", "italic"] as const) {
      const marked = toggleComposerFormatting("hello", { start: 0, end: 5 }, format);
      assert.deepEqual(toggleComposerFormatting(marked.text, marked, format), { text: "hello", start: 0, end: 5 });
      assert.deepEqual(toggleComposerFormatting(marked.text, { start: 0, end: marked.text.length }, format), {
        text: "hello",
        start: 0,
        end: 5,
      });
    }
  });

  it("keeps surrounding whitespace outside the marks", () => {
    assert.deepEqual(toggleComposerFormatting("one  two \nthree", { start: 3, end: 10 }, "bold"), {
      text: "one  **two** \nthree",
      start: 7,
      end: 10,
    });
    assert.deepEqual(toggleComposerFormatting(" \n ", { start: 0, end: 3 }, "italic"), {
      text: " \n ",
      start: 0,
      end: 3,
    });
  });

  it("formats before typing, exits after typing, and removes an unused pair", () => {
    for (const format of ["bold", "italic"] as const) {
      const width = format === "bold" ? 2 : 1;
      const pair = toggleComposerFormatting("", { start: 0, end: 0 }, format);
      assert.deepEqual(toggleComposerFormatting(pair.text, pair, format), { text: "", start: 0, end: 0 });
      const typed = pair.text.slice(0, pair.start) + "hello" + pair.text.slice(pair.end);
      assert.deepEqual(toggleComposerFormatting(typed, { start: width + 5, end: width + 5 }, format), {
        text: typed,
        start: typed.length,
        end: typed.length,
      });
    }
  });

  it("combines bold and italic in either order without removing the other mark", () => {
    for (const [first, second] of [
      ["bold", "italic"],
      ["italic", "bold"],
    ] as const) {
      const firstResult = toggleComposerFormatting("both", { start: 0, end: 4 }, first);
      const both = toggleComposerFormatting(firstResult.text, firstResult, second);
      assert.deepEqual(both, { text: "***both***", start: 3, end: 7 });
      assert.deepEqual(toggleComposerFormatting(both.text, both, second), firstResult);
      assert.deepEqual(parseInline(both.text), [
        { type: "bold", children: [{ type: "italic", children: [{ type: "text", value: "both" }] }] },
      ]);
    }
  });

  it("does not treat an earlier completed span as an active format at the caret", () => {
    const text = "**one** plain **two**";
    const start = text.indexOf("**two");
    const result = toggleComposerFormatting(text, { start, end: start }, "bold");
    assert.equal(result.text, text.slice(0, start) + "****" + text.slice(start));
    assert.equal(result.start, start + 2);
    assert.equal(result.end, start + 2);
  });

  it("does not strip the outside marks of independent formatted spans", () => {
    const text = "**one** plain **two**";
    const result = toggleComposerFormatting(text, { start: 0, end: text.length }, "bold");
    assert.deepEqual(parseInline(result.text), [
      { type: "bold", children: [{ type: "text", value: "one plain two" }] },
    ]);
    assert.deepEqual(toggleComposerFormatting(result.text, result, "bold"), {
      text: "one plain two",
      start: 0,
      end: 13,
    });
  });

  it("preserves emoji, mention and GIF token contents", () => {
    const contents = "🙂 :party: <@user:2> <gif:klipy/hello_world.webp:80x60>";
    const result = toggleComposerFormatting(contents, { start: 0, end: contents.length }, "bold");
    assert.equal(result.text, `**${contents}**`);
    const nodes = parseInline(result.text);
    assert.equal(nodes[0].type, "bold");
    assert.deepEqual(nodes[0].type === "bold" && nodes[0].children.map((node) => node.type), [
      "text",
      "mention",
      "text",
      "gif",
    ]);
  });

  it("preserves nested emphasis when the closing markers meet", () => {
    assert.deepEqual(parseInline("**bold *italic***"), [
      {
        type: "bold",
        children: [
          { type: "text", value: "bold " },
          { type: "italic", children: [{ type: "text", value: "italic" }] },
        ],
      },
    ]);
    assert.deepEqual(parseInline("*italic **bold***"), [
      {
        type: "italic",
        children: [
          { type: "text", value: "italic " },
          { type: "bold", children: [{ type: "text", value: "bold" }] },
        ],
      },
    ]);
  });

  it("preserves nested emphasis when opening markers meet or a word sits inside a longer span", () => {
    assert.deepEqual(parseInline("***one** two*"), [
      {
        type: "italic",
        children: [
          { type: "bold", children: [{ type: "text", value: "one" }] },
          { type: "text", value: " two" },
        ],
      },
    ]);
    assert.deepEqual(parseInline("***one* two**"), [
      {
        type: "bold",
        children: [
          { type: "italic", children: [{ type: "text", value: "one" }] },
          { type: "text", value: " two" },
        ],
      },
    ]);
    assert.deepEqual(parseInline("*one **two** three*"), [
      {
        type: "italic",
        children: [
          { type: "text", value: "one " },
          { type: "bold", children: [{ type: "text", value: "two" }] },
          { type: "text", value: " three" },
        ],
      },
    ]);
  });
});

describe("composer code blocks", () => {
  const NL = String.fromCharCode(10);
  const lines = (...parts: string[]) => parts.join(NL);
  const FENCE = "```";

  it("pairs fences as the message view does, reading the language off the opening line", () => {
    const text = lines("intro", FENCE + "TS", "let a = 1;", FENCE, "middle " + FENCE + "x" + FENCE, FENCE + "py");
    const blocks = composerCodeBlocks(text);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].language, "ts");
    assert.equal(blocks[1].language, null);
    assert.equal(blocks[2].close, null);
    // what the composer calls the language is what the sent message is coloured as
    const sent = parseMessageMarkdown(text).find((block) => block.type === "codeBlock");
    assert.ok(sent && sent.type === "codeBlock" && sent.language === blocks[0].language);
  });

  it("finds the block the caret is in, from inside its opening fence to its closing one", () => {
    const text = lines("a", FENCE + "js", "x()", FENCE, "b");
    const open = text.indexOf(FENCE);
    const close = text.lastIndexOf(FENCE);
    assert.equal(codeBlockAt(text, open), null);
    assert.equal(codeBlockAt(text, open + 3)?.language, "js");
    assert.equal(codeBlockAt(text, text.indexOf("x()") + 1)?.language, "js");
    assert.equal(codeBlockAt(text, close)?.language, "js");
    assert.equal(codeBlockAt(text, close + 3), null);
    // escaped fences open nothing, so Enter sends
    const escaped = lines("\\" + FENCE + "js", "x()", "\\" + FENCE);
    assert.equal(codeBlockAt(escaped, escaped.indexOf("x()")), null);
    assert.equal(codeBlockAt(escaped, escaped.length), null);
    // an unclosed block is still being written, up to the end
    assert.equal(codeBlockAt(FENCE + "py", 5)?.language, null);
    assert.equal(codeBlockAt(lines(FENCE + "py", "print()"), 9)?.language, "py");
  });

  it("puts a new block on lines of its own, around the selection, with the caret in its code", () => {
    assert.deepEqual(insertCodeBlock("", { start: 0, end: 0 }, "ts"), {
      text: lines(FENCE + "ts", "", FENCE),
      caret: 6,
    });
    const text = "see this: let a = 1; ok";
    const start = text.indexOf("let");
    const end = text.indexOf(" ok");
    const inserted = insertCodeBlock(text, { start, end }, null);
    assert.equal(inserted.text, lines("see this: ", FENCE, "let a = 1;", FENCE, " ok"));
    assert.equal(inserted.text.slice(inserted.caret - "let a = 1;".length, inserted.caret), "let a = 1;");
    // a block at the start of a line needs no line break before it
    assert.equal(insertCodeBlock(lines("a", ""), { start: 2, end: 2 }, "go").text, lines("a", FENCE + "go", "", FENCE));
  });

  it("changes, adds and removes a block's language without touching its code", () => {
    const named = lines(FENCE + "js", "x()", FENCE);
    const caret = named.indexOf("x()") + 1;
    const changed = setCodeBlockLanguage(named, codeBlockAt(named, caret)!, "typescript", caret);
    assert.equal(changed.text, lines(FENCE + "typescript", "x()", FENCE));
    assert.equal(changed.text[changed.caret - 1], "x");
    assert.equal(setCodeBlockLanguage(named, codeBlockAt(named, caret)!, null, caret).text, lines(FENCE, "x()", FENCE));

    const bare = lines(FENCE, "x()", FENCE);
    assert.equal(
      setCodeBlockLanguage(bare, codeBlockAt(bare, 5)!, "rust", 5).text,
      lines(FENCE + "rust", "x()", FENCE),
    );
    assert.equal(setCodeBlockLanguage(bare, codeBlockAt(bare, 5)!, null, 5).text, bare);

    // code on the opening line, or a block on one line, moves below the new name
    const inline = FENCE + "print(1)" + FENCE;
    const moved = setCodeBlockLanguage(inline, codeBlockAt(inline, 5)!, "python", 5);
    assert.equal(moved.text, lines(FENCE + "python", "print(1)" + FENCE));
    assert.equal(moved.text.slice(moved.caret - 2, moved.caret), "pr");
    const sent = parseMessageMarkdown(moved.text)[0];
    assert.ok(sent.type === "codeBlock" && sent.language === "python" && sent.value === "print(1)");
  });
});
