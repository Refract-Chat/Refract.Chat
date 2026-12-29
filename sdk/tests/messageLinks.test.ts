import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  CODE_FENCE_LANGUAGE,
  CODE_LANGUAGES,
  findCodeFences,
  findCodeLanguage,
  splitCodeFences,
} from "../src/codeLanguages";
import { highlightCode, MAX_HIGHLIGHTED_CODE_LENGTH } from "../src/highlight";
import { parseLinks } from "../src/messageLinks";

describe("message links", () => {
  it("preserves displayed text and offsets while normalizing the opened address", () => {
    const text = "See HTTPS://Example.COM/Path?q=1#part and http://localhost:8778.";
    const links = parseLinks(text);
    assert.deepEqual(
      links.map(({ text, href }) => ({ text, href })),
      [
        { text: "HTTPS://Example.COM/Path?q=1#part", href: "https://example.com/Path?q=1#part" },
        { text: "http://localhost:8778", href: "http://localhost:8778/" },
      ],
    );
    for (const link of links) assert.equal(text.slice(link.start, link.end), link.text);
  });

  it("keeps sentence punctuation out and balanced URL parentheses in", () => {
    assert.deepEqual(
      parseLinks("(https://example.com/Foo_(bar)), https://example.com?q=1!").map((link) => link.text),
      ["https://example.com/Foo_(bar)", "https://example.com?q=1"],
    );
  });

  it("ignores code, escaped URLs, malformed addresses and unsafe schemes", () => {
    assert.deepEqual(
      parseLinks(
        "`https://inline.test` ```\nhttps://fenced.test\n``` \\https://escaped.test https:// javascript:alert(1) file:///tmp/secret",
      ),
      [],
    );
  });
});

describe("code block highlighting", () => {
  const kinds = (tokens: ReturnType<typeof highlightCode>) =>
    (tokens ?? []).filter((token) => token.kind).map(({ text, kind }) => [text.trim(), kind]);

  it("finds a language by any of its names, and nothing for plain text or unknown names", () => {
    assert.equal(findCodeLanguage("TS")?.id, "typescript");
    assert.equal(findCodeLanguage(" c++ ")?.id, "cpp");
    assert.equal(findCodeLanguage("c#")?.id, "csharp");
    assert.equal(findCodeLanguage("html")?.label, "HTML / XML");
    assert.equal(findCodeLanguage("text"), null);
    assert.equal(findCodeLanguage(""), null);
    assert.equal(findCodeLanguage(null), null);
    // every name leads to one language, and the composer writes one the message view understands
    const names = CODE_LANGUAGES.flatMap((language) => [language.id, ...language.aliases]);
    assert.equal(new Set(names).size, names.length);
    for (const language of CODE_LANGUAGES) {
      assert.match(language.id, /^[a-z0-9+#.-]{1,24}$/);
      assert.ok(highlightCode("x", language.id), `${language.id} has a grammar`);
    }
  });

  it("colours code as tokens whose text is exactly the code, never markup", () => {
    const code = ["const greet = (name: string) => `hi ${name}`; // <b>wave</b>", "return 42;"].join(
      String.fromCharCode(10),
    );
    const tokens = highlightCode(code, "ts")!;
    assert.equal(tokens.map((token) => token.text).join(""), code);
    const coloured = kinds(tokens);
    assert.deepEqual(coloured[0], ["const", "keyword"]);
    assert.ok(coloured.some(([text, kind]) => text === "string" && kind === "builtin"));
    assert.ok(coloured.some(([text, kind]) => text === "// <b>wave</b>" && kind === "comment"));
    assert.ok(coloured.some(([text, kind]) => text === "42" && kind === "number"));
    assert.ok(coloured.some(([text, kind]) => text === "${name}" && kind === "variable"));
  });

  it("colours a language inside another, and leaves unknown, empty and huge blocks plain", () => {
    const html = '<p class="x">hi</p><script>let a = 1;</script>';
    const tokens = highlightCode(html, "html")!;
    assert.equal(tokens.map((token) => token.text).join(""), html);
    const coloured = kinds(tokens);
    assert.ok(coloured.some(([text, kind]) => text === "class" && kind === "attribute"));
    assert.ok(coloured.some(([text, kind]) => text === "let" && kind === "keyword"));
    assert.equal(highlightCode("print(1)", "brainfork"), null);
    assert.equal(highlightCode("print(1)", null), null);
    assert.equal(highlightCode("", "python"), null);
    assert.equal(highlightCode("x".repeat(MAX_HIGHLIGHTED_CODE_LENGTH + 1), "python"), null);
  });
});

describe("code fences", () => {
  const NL = String.fromCharCode(10);
  const lines = (...parts: string[]) => parts.join(NL);
  const FENCE = "```";

  it("pairs each fence with the next, reading a lone name on the opening line as the language", () => {
    const content = lines(
      "look:",
      FENCE + "TS",
      "let a = 1;",
      FENCE,
      "and " + FENCE + "x" + FENCE + " inline",
      FENCE + "py",
    );
    const fences = findCodeFences(content);
    assert.equal(fences.length, 2);
    assert.deepEqual(
      fences.map(({ language, code }) => ({ language, code })),
      [
        { language: "ts", code: "let a = 1;" },
        { language: null, code: "x" },
      ],
    );
    // the newline before the block and the one after it go with it
    assert.equal(content.slice(0, fences[0].start), "look:");
    assert.equal(content.slice(fences[0].end, fences[1].start), "and ");
    // an opening fence nobody closes is only backticks
    assert.deepEqual(splitCodeFences(content), [
      { kind: "text", text: "look:" },
      { kind: "code", language: "ts", code: "let a = 1;" },
      { kind: "text", text: "and " },
      { kind: "code", language: null, code: "x" },
      { kind: "text", text: " inline" + NL + FENCE + "py" },
    ]);
  });

  it("reads a fence after a backslash as only backticks, and a backslash inside a block as code", () => {
    const escaped = lines("\\" + FENCE + "js", "x", "\\" + FENCE);
    assert.deepEqual(findCodeFences(escaped), []);
    assert.deepEqual(splitCodeFences(lines(escaped, FENCE + "ts", "y", FENCE)), [
      { kind: "text", text: escaped },
      { kind: "code", language: "ts", code: "y" },
    ]);
    // a pair of backslashes escapes itself, not the fence
    assert.equal(findCodeFences("\\\\" + FENCE + "x" + FENCE).length, 1);
    assert.deepEqual(
      findCodeFences(lines(FENCE, "C:\\" + FENCE)).map((fence) => fence.code),
      ["C:\\"],
    );
  });

  it("keeps a block's own blank lines, and a first line that is code rather than a name", () => {
    assert.deepEqual(splitCodeFences(lines(FENCE, "", "a", "", FENCE)), [
      { kind: "code", language: null, code: lines("", "a", "") },
    ]);
    assert.deepEqual(splitCodeFences(lines(FENCE + "let a = 1;", "b", FENCE)), [
      { kind: "code", language: null, code: lines("let a = 1;", "b") },
    ]);
    assert.deepEqual(splitCodeFences(lines(FENCE + "c++", "x", FENCE)), [{ kind: "code", language: "c++", code: "x" }]);
    assert.deepEqual(splitCodeFences(lines("a", "", FENCE + "js", "x", FENCE, "", "b")), [
      { kind: "text", text: lines("a", "") },
      { kind: "code", language: "js", code: "x" },
      { kind: "text", text: lines("", "b") },
    ]);
    assert.deepEqual(splitCodeFences("plain text"), [{ kind: "text", text: "plain text" }]);
    assert.deepEqual(splitCodeFences(""), []);
    assert.ok(CODE_FENCE_LANGUAGE.test("objective-c") && !CODE_FENCE_LANGUAGE.test("two words"));
  });
});
