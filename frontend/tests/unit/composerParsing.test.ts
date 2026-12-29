import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import { emojiStore } from "../../src/lib/stores/emojiStore.ts";
import { parseInline, parseMessageMarkdown } from "../../src/lib/messageMarkdown.ts";
import {
  expandFormattingCommand,
  findSlashCommandQuery,
  parseComposerInput,
  rankSlashCommands,
} from "../../src/lib/slashCommands.ts";
import { inviteLinkUrl } from "../../src/lib/invites.ts";
import { resolvePublicAppUrl } from "../../src/lib/storage.ts";
import { keepsPickerOpen } from "../../src/lib/pickerSelection.ts";
import { describeTimeLeft, pieSlices, pollResults, secondsUntil, toDateTimeLocalValue } from "../../src/lib/polls.ts";
import { registerComposer, requestComposerFocus } from "../../src/lib/composerFocus.ts";
import { isEmoticon, replaceEmoticons, replaceEmoticonsBeforeCaret } from "../../src/lib/emoticons.ts";
import { api, SocketEventType, TYPING_TIMEOUT_MS, maskSpoilers } from "@refract-chat/sdk";
import { readFileSync } from "node:fs";
import nspell from "nspell";
import { wrapSpoiler } from "../../src/lib/messageMarkdown.ts";
import { findCheckableWords, matchCase, resolveSpellcheckLanguage } from "../../src/lib/spelling.ts";
import { createSpeller } from "../../src/lib/speller.ts";
import { describeTyping } from "../../src/lib/typing.ts";
import { typingStore } from "../../src/lib/stores/typingStore.ts";
import { messageGuidFromLink, messageLinkUrl } from "../../src/lib/messageLinks.ts";

describe("message formatting boundaries", () => {
  it("keeps HTML-shaped user input as plain text data", () => {
    const input = '<img src="x" onerror="alert(1)"><script>alert(1)</script>';
    assert.deepEqual(parseMessageMarkdown(input), [{ type: "paragraph", children: [{ type: "text", value: input }] }]);
  });

  it("keeps formatting and mention tokens literal inside code", () => {
    assert.deepEqual(parseInline("`**bold** <@1> <script>`"), [{ type: "code", value: "**bold** <@1> <script>" }]);
    assert.deepEqual(parseMessageMarkdown('```TS\nconst x = "**bold** <@1>";\n```'), [
      { type: "codeBlock", language: "ts", value: 'const x = "**bold** <@1>";' },
    ]);
  });

  it("does not format underscores within identifiers", () => {
    assert.deepEqual(parseInline("my_var_name and __internal__name"), [
      { type: "text", value: "my_var_name and __internal__name" },
    ]);
  });

  it("handles nested formatting without losing surrounding text", () => {
    assert.deepEqual(parseInline("before **bold _emphasis_** after"), [
      { type: "text", value: "before " },
      {
        type: "bold",
        children: [
          { type: "text", value: "bold " },
          { type: "italic", children: [{ type: "text", value: "emphasis" }] },
        ],
      },
      { type: "text", value: " after" },
    ]);
  });

  it("preserves escaped and unfinished formatting", () => {
    assert.deepEqual(parseInline("\\*literal\\*"), [{ type: "text", value: "*literal*" }]);
    assert.deepEqual(parseInline("**unfinished"), [{ type: "text", value: "**unfinished" }]);
    assert.deepEqual(parseMessageMarkdown(""), []);
  });

  it("shows a block with escaped fences as typed, formatting only what is between them", () => {
    assert.deepEqual(parseMessageMarkdown("\\```js\nlet a = `x`;\n\\```"), [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "```js\nlet a = " },
          { type: "code", value: "x" },
          { type: "text", value: ";\n```" },
        ],
      },
    ]);
    // nor does an unclosed fence pair with a later backtick
    assert.deepEqual(parseInline("``` and `x`"), [
      { type: "text", value: "``` and " },
      { type: "code", value: "x" },
    ]);
  });

  it("shows a backslash that escapes nothing, so paths read as typed", () => {
    for (const typed of [
      "\\test\\test\\test\\\\test\\test",
      "C:\\Users\\name\\Documents",
      "\\\\server\\share",
      // one asterisk, or an underscore inside a word, makes no mark to escape
      "C:\\temp\\*.log",
      "..\\_build\\my_file",
      "¯\\_(ツ)_/¯",
      "2 \\> 1",
      "ends with one\\",
    ]) {
      assert.deepEqual(parseInline(typed), [{ type: "text", value: typed }], typed);
    }
  });

  it("still escapes whatever would otherwise be formatting", () => {
    for (const [typed, shown] of [
      ["\\_literal\\_", "_literal_"],
      ["\\~\\~kept\\~\\~", "~~kept~~"],
      ["\\|\\|shown\\|\\|", "||shown||"],
      ["\\`code\\`", "`code`"],
      ["\\@everyone", "@everyone"],
      ["\\<@user:12>", "<@user:12>"],
      ["\\https://example.com", "https://example.com"],
    ]) {
      assert.deepEqual(parseInline(typed), [{ type: "text", value: shown }], typed);
    }
    assert.deepEqual(parseMessageMarkdown("\\> not a quote"), [
      { type: "paragraph", children: [{ type: "text", value: "> not a quote" }] },
    ]);
    // a pair in front of a mark is one backslash, and the mark still works
    assert.deepEqual(parseInline("\\\\*slanted*"), [
      { type: "text", value: "\\" },
      { type: "italic", children: [{ type: "text", value: "slanted" }] },
    ]);
    assert.deepEqual(parseInline("**C:\\dir\\\\**"), [
      { type: "bold", children: [{ type: "text", value: "C:\\dir\\" }] },
    ]);
  });
});

describe("message links", () => {
  const link = (text: string, href = new URL(text).href) => ({ type: "link", href, text });

  it("links bare http and https urls among the words around them", () => {
    assert.deepEqual(parseInline("see https://example.com/a?b=1#c and http://x.org"), [
      { type: "text", value: "see " },
      link("https://example.com/a?b=1#c"),
      { type: "text", value: " and " },
      link("http://x.org"),
    ]);
  });

  it("leaves sentence punctuation and unopened brackets outside the link", () => {
    assert.deepEqual(parseInline("go to https://example.com."), [
      { type: "text", value: "go to " },
      link("https://example.com"),
      { type: "text", value: "." },
    ]);
    assert.deepEqual(parseInline("(https://en.wikipedia.org/wiki/Foo_(bar))"), [
      { type: "text", value: "(" },
      link("https://en.wikipedia.org/wiki/Foo_(bar)"),
      { type: "text", value: ")" },
    ]);
  });

  it("does not let formatting markers inside a url open or close marks", () => {
    assert.deepEqual(parseInline("https://example.com/my_var_name/*x*/y"), [
      link("https://example.com/my_var_name/*x*/y"),
    ]);
    assert.deepEqual(parseInline("_read https://example.com/a_b first_"), [
      {
        type: "italic",
        children: [
          { type: "text", value: "read " },
          link("https://example.com/a_b"),
          { type: "text", value: " first" },
        ],
      },
    ]);
    assert.deepEqual(parseInline("**https://example.com**"), [
      { type: "bold", children: [link("https://example.com")] },
    ]);
    assert.deepEqual(parseInline("||https://example.com||"), [
      { type: "spoiler", children: [link("https://example.com")] },
    ]);
  });

  it("never links other schemes, html, code or escaped urls", () => {
    for (const input of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "ftp://example.com",
      "https://",
      "nothttps://example.com",
      "\\https://example.com",
    ]) {
      assert.ok(!parseInline(input).some((node) => node.type === "link"), input);
    }
    assert.deepEqual(parseInline("`https://example.com`"), [{ type: "code", value: "https://example.com" }]);
    assert.deepEqual(parseMessageMarkdown("```\nhttps://example.com\n```"), [
      { type: "codeBlock", language: null, value: "https://example.com" },
    ]);
    assert.deepEqual(parseInline('<a href="https://example.com">x</a>'), [
      { type: "text", value: '<a href="' },
      link("https://example.com"),
      { type: "text", value: '">x</a>' },
    ]);
  });

  it("hands the renderer a normalised href, keeping the text as typed", () => {
    assert.deepEqual(parseInline("HTTPS://Example.COM/Path"), [
      link("HTTPS://Example.COM/Path", "https://example.com/Path"),
    ]);
  });
});

describe("composer command interpretation", () => {
  it("only treats leading, complete command names as commands", () => {
    for (const input of ["use /buzz", "/buzzing", "//buzz", " /buzz", "/unknown", ""]) {
      assert.deepEqual(parseComposerInput(input), { kind: "message" }, input);
    }
  });

  it("resolves aliases and trims arguments", () => {
    const parsed = parseComposerInput("/nudge  hello  ");
    assert.equal(parsed.kind, "command");
    if (parsed.kind !== "command") assert.fail("Expected command");
    assert.equal(parsed.command.name, "buzz");
    assert.equal(parsed.args, "hello");
  });

  it("supports the punctuation urgent command with or without a space", () => {
    for (const input of ["/!hurry", "/! hurry"]) {
      const parsed = parseComposerInput(input);
      assert.equal(parsed.kind, "command");
      if (parsed.kind !== "command") assert.fail("Expected urgent command");
      assert.equal(parsed.command.name, "urgent");
      assert.equal(parsed.args, "hurry");
    }
  });

  it("reads a command in any case, as the suggestion list offers it", () => {
    for (const [input, name, args] of [
      ["/Spoiler hi", "spoiler", "hi"],
      ["/BUZZ", "buzz", ""],
      ["/Nudge", "buzz", ""],
    ] as const) {
      const parsed = parseComposerInput(input);
      assert.equal(parsed.kind, "command", input);
      if (parsed.kind !== "command") assert.fail("Expected command");
      assert.equal(parsed.command.name, name);
      assert.equal(parsed.args, args);
    }
    assert.deepEqual(parseComposerInput("/Buzzing"), { kind: "message" });
    assert.equal(expandFormattingCommand("/SPOILER x"), "||x||");
  });

  it("stops suggesting a command after the caret reaches its arguments", () => {
    assert.deepEqual(findSlashCommandQuery("/bu later", 3), { term: "bu", start: 0, end: 3 });
    assert.equal(findSlashCommandQuery("/buzz later", 6), null);
    assert.equal(findSlashCommandQuery("//buzz", 3), null);
    assert.equal(findSlashCommandQuery("use /buzz", 9), null);
  });

  it("does not read a caret before the slash as typing a command", () => {
    assert.equal(findSlashCommandQuery("/spo", 0), null);
    assert.deepEqual(findSlashCommandQuery("/spo", 1), { term: "", start: 0, end: 1 });
  });

  it("only suggests buzz where both channel and instance policy allow it", () => {
    assert.deepEqual(rankSlashCommands("bu", { isPrivateChannel: false }), []);
    assert.deepEqual(
      rankSlashCommands("bu", { isPrivateChannel: true, buzz: { enabled: false, cooldownSeconds: 60 } }),
      [],
    );
    assert.equal(rankSlashCommands("NUD", { isPrivateChannel: true })[0]?.name, "buzz");
    assert.equal(rankSlashCommands("!", { isPrivateChannel: false })[0]?.name, "urgent");
  });

  it("does not leak one instance's cooldown description into another", () => {
    const short = rankSlashCommands("bu", { isPrivateChannel: true, buzz: { enabled: true, cooldownSeconds: 30 } });
    const long = rankSlashCommands("bu", { isPrivateChannel: true, buzz: { enabled: true, cooldownSeconds: 120 } });
    const unspecified = rankSlashCommands("bu", { isPrivateChannel: true });
    assert.match(short[0].description, /every 30 seconds$/);
    assert.match(long[0].description, /every 2 minutes$/);
    assert.doesNotMatch(unspecified[0].description, /every/);
  });
});

const globals = globalThis as any;

function page(href: string, options: { electron?: boolean; serverUrl?: string } = {}) {
  const url = new URL(href);
  const store = new Map<string, string>();
  if (options.serverUrl) store.set("server_url", options.serverUrl);
  globals.window = {
    location: { origin: url.origin, hostname: url.hostname, protocol: url.protocol, href },
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
    electronAPI: options.electron ? { isElectron: true } : undefined,
  };
}

describe("shareable invite links", () => {
  afterEach(() => {
    delete globals.window;
  });

  it("use the page's own address in a browser", () => {
    page("https://chat.example.test/channels/4");
    assert.equal(resolvePublicAppUrl(), "https://chat.example.test");
    assert.equal(inviteLinkUrl("Ab3dE5gH7j"), "https://chat.example.test/invite/Ab3dE5gH7j");
  });

  it("use the server the desktop app talks to, never its file:// address", () => {
    page("file:///C:/Program%20Files/Refract/resources/app.asar/frontend/dist/index.html#/", {
      electron: true,
      serverUrl: "https://chat.example.test/",
    });
    assert.equal(resolvePublicAppUrl(), "https://chat.example.test");
    assert.equal(inviteLinkUrl("5WerpVUCEm"), "https://chat.example.test/invite/5WerpVUCEm");
    assert.doesNotMatch(inviteLinkUrl("5WerpVUCEm"), /^file:/);
  });

  it("fall back to the desktop app's default server when none is set", () => {
    page("file:///C:/app/index.html", { electron: true });
    assert.equal(inviteLinkUrl("abc123"), "https://app.refract.chat/invite/abc123");
  });

  it("never double the slash or leave a code unescaped", () => {
    assert.equal(inviteLinkUrl("abc", "https://chat.example.test///"), "https://chat.example.test/invite/abc");
    assert.equal(inviteLinkUrl("a/b?c", "https://x.test"), "https://x.test/invite/a%2Fb%3Fc");
  });
});

describe("links to a message", () => {
  const guid = "message:chat.example.test:3f2b8c1e-5d4a-4b6f-9e7d-1a2b3c4d5e6f";
  const base = "https://chat.example.test";

  it("name the message by its GUID on this instance's web address", () => {
    const link = messageLinkUrl(guid, `${base}/`);
    assert.equal(link, `${base}/message/${encodeURIComponent(guid)}`);
    assert.equal(messageGuidFromLink(link, base), guid);
    // a link written out by hand, colons and all, is the same link
    assert.equal(messageGuidFromLink(`${base}/message/${guid}`, base), guid);
  });

  it("are only links to a message on this instance; anything else stays an ordinary link", () => {
    for (const href of [
      `https://evil.example/message/${guid}`,
      `http://chat.example.test/message/${guid}`,
      `https://chat.example.test.evil.example/message/${guid}`,
      `https://user:pass@chat.example.test/message/${guid}`,
      `${base}/message/${guid}?then=elsewhere`,
      `${base}/message/${guid}/more`,
      `${base}/message/`,
      `${base}/messages/${guid}`,
      `${base}/message/${guid.replace("message:", "user:")}`,
      `${base}/message/not-a-guid`,
      `${base}/message/%E0%A4%A`,
      "javascript:alert(1)",
      "not a url",
    ]) {
      assert.equal(messageGuidFromLink(href, base), null, href);
    }
  });
});

describe("pickers", () => {
  it("close after a pick unless shift is held or they are set to stay open", () => {
    assert.equal(keepsPickerOpen(true, { shiftKey: false }), false);
    assert.equal(keepsPickerOpen(true, undefined), false);
    assert.equal(keepsPickerOpen(true, { shiftKey: true }), true);
    assert.equal(keepsPickerOpen(false, { shiftKey: false }), true);
  });
});

describe("emoticons", () => {
  const backslash = String.fromCharCode(92);

  it("become emoji when they stand as their own word", () => {
    assert.equal(replaceEmoticons(":)"), "🙂");
    assert.equal(replaceEmoticons("hi :) and :O, then :P!"), "hi 🙂 and 😮, then 😛!");
    assert.equal(replaceEmoticons(":-D xD ;) :( :/ :p :o"), "😃 😆 😉 🙁 😕 😛 😮");
    assert.equal(replaceEmoticons("love <3"), `love ${String.fromCodePoint(0x2764, 0xfe0f)}`);
  });

  it("recognise common face variants and MSN shortcuts in either case", () => {
    const shortcuts: [string[], string][] = [
      [["(Y)", "(y)"], "👍🏻"],
      [[":S", ":s", ":-S", ":-s"], "😟"],
      [["(N)", "(n)"], "👎🏻"],
      [["(H)", "(h)"], "😎"],
      [["(K)", "(k)"], "💋"],
      [["(L)", "(l)"], String.fromCodePoint(0x2764, 0xfe0f)],
      [["(U)", "(u)"], "💔"],
      [["xd", "Xd", "x-D", "X-D", "x-d", "X-d"], "😆"],
      [[":')", ":'-)"], "😂"],
      [["T_T", "T-T"], "😭"],
      [[":@", ":-@"], "😡"],
      [["=p"], "😛"],
      [[":\\", ":-\\"], "😕"],
      [[":$", ":-$"], "😳"],
      [[":X", ":x", ":-X", ":-x"], "🤐"],
      [[":Z", ":z", ":-Z", ":-z"], "😴"],
      [["o:)", "o:-)"], "😇"],
      [[">:)", ">:-)"], "😈"],
      [[">_<"], "😣"],
    ];
    for (const [aliases, emoji] of shortcuts) {
      for (const shortcut of aliases) {
        assert.equal(isEmoticon(shortcut), true, shortcut);
        assert.equal(replaceEmoticons(shortcut), emoji, shortcut);
        assert.equal(replaceEmoticons(`hello ${shortcut}!`), `hello ${emoji}!`, shortcut);
      }
    }
  });

  it("leave words, urls, times, pack emoji and code alone", () => {
    const untouched = [
      ":Pepe:",
      ":D:",
      "https://x.org",
      "at 10:30",
      "x=(y)",
      "C:/path",
      "a:)",
      ":))",
      "`code :) `",
      "```\n:)\n```",
      "`still typing :) ",
      ":Server:",
      "x=(Y)",
      "(Y)es",
      "B) item",
      "8) item",
      "D:/path",
      "`(Y) :S`",
      "```\n(Y) :S\n```",
    ];
    for (const text of untouched) assert.equal(replaceEmoticons(text), text);
  });

  it("stay as text behind a backslash", () => {
    assert.equal(replaceEmoticons(`${backslash}:) :)`), `${backslash}:) 🙂`);
    assert.equal(replaceEmoticons(`${backslash}(Y) ${backslash}:S`), `${backslash}(Y) ${backslash}:S`);
  });

  it("convert up to the caret once a space follows, moving the caret past the emoji", () => {
    assert.deepEqual(replaceEmoticonsBeforeCaret("ok :P later", 6), { text: "ok 😛 later", caret: 6 });
    assert.equal(replaceEmoticonsBeforeCaret("ok :Pepe ", 9), null);
  });

  it("are recognised exactly, so the composer can hold back its emoji list for one", () => {
    assert.equal(isEmoticon(":P"), true);
    assert.equal(isEmoticon(":Pe"), false);
    assert.equal(isEmoticon("constructor"), false);
  });
});

describe("poll results and timing", () => {
  const poll = (votes: number[]) => ({
    options: votes.map((count, index) => ({ id: index + 1, text: `Answer ${index + 1}`, votes: count, me: false })),
  });

  it("rounds shares to whole percentages that still add up to 100", () => {
    const { results, totalVotes } = pollResults(poll([1, 1, 1]));
    assert.equal(totalVotes, 3);
    assert.deepEqual(
      results.map((result) => result.percent),
      [34, 33, 33],
    );
    assert.deepEqual(
      results.map((result) => result.leading),
      [true, true, true],
    );

    const lopsided = pollResults(poll([2, 0, 5])).results;
    assert.deepEqual(
      lopsided.map((result) => result.percent),
      [29, 0, 71],
    );
    assert.deepEqual(
      lopsided.map((result) => result.leading),
      [false, false, true],
    );
  });

  it("names no leader before anyone has voted", () => {
    const { results, totalVotes } = pollResults(poll([0, 0]));
    assert.equal(totalVotes, 0);
    assert.ok(results.every((result) => result.percent === 0 && result.share === 0 && !result.leading));
  });

  it("draws a wedge for each answer with votes, and a whole circle for a clean sweep", () => {
    const slices = pieSlices(
      [
        { id: 1, share: 0.25 },
        { id: 2, share: 0 },
        { id: 3, share: 0.75 },
      ],
      100,
    );
    assert.deepEqual(
      slices.map((slice) => [slice.id, slice.index]),
      [
        [1, 0],
        [3, 2],
      ],
    );
    assert.equal(slices[0].startAngle, 0);
    assert.equal(slices[0].endAngle, Math.PI / 2);
    assert.ok(slices[0].path.includes("A 50 50 0 0 1"), "a quarter takes the short way round");
    assert.ok(slices[1].path.includes("A 50 50 0 1 1"), "three quarters takes the long way round");

    const sweep = pieSlices([{ id: 1, share: 1 }], 100);
    assert.equal(sweep.length, 1);
    assert.equal(sweep[0].path.split("A ").length - 1, 2, "a full circle is two half arcs");
  });

  it("counts down in whole units and says when voting has closed", () => {
    const now = Date.parse("2026-10-01T00:00:00Z");
    const endingIn = (ms: number) => new Date(now + ms).toISOString();
    assert.equal(describeTimeLeft(endingIn(30_000), now), "Less than a minute left");
    assert.equal(describeTimeLeft(endingIn(90_000), now), "2m left");
    assert.equal(describeTimeLeft(endingIn(59 * 60_000 + 50_000), now), "1h left", "an hour's poll starts at 1h");
    assert.equal(describeTimeLeft(endingIn((3 * 60 + 20) * 60_000), now), "3h left");
    assert.equal(describeTimeLeft(endingIn(49 * 3_600_000), now), "2d left");
    assert.equal(describeTimeLeft(endingIn(0), now), "Ended");
  });

  it("turns a picked closing time into a duration a poll may run for", () => {
    const now = new Date(2026, 9, 1, 12, 0).getTime();
    assert.equal(toDateTimeLocalValue(now), "2026-10-01T12:00");
    assert.equal(secondsUntil("2026-10-01T13:00", now), 3600);
    assert.equal(secondsUntil("2026-10-01T12:00", now), null, "too soon");
    assert.equal(secondsUntil("2026-11-15T12:00", now), null, "more than 30 days away");
    assert.equal(secondsUntil("", now), null);
  });
});

describe("opening a conversation ready to type", () => {
  it("focuses a message box already on screen straight away", () => {
    let focused = 0;
    const unregister = registerComposer(101, () => focused++);
    requestComposerFocus(101);
    assert.equal(focused, 1);
    unregister();
  });

  it("waits for the conversation to open, then focuses its message box once", () => {
    let focused = 0;
    requestComposerFocus(102);
    const other = registerComposer(103, () => assert.fail("another conversation must not take the caret"));
    const unregister = registerComposer(102, () => focused++);
    assert.equal(focused, 1);
    unregister();
    // the request was used up: opening the conversation again leaves focus alone
    const again = registerComposer(102, () => focused++);
    assert.equal(focused, 1);
    again();
    other();
  });

  it("forgets a request whose conversation never opened in time", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    requestComposerFocus(104);
    t.mock.timers.tick(6000);
    const unregister = registerComposer(104, () => assert.fail("a stale request must not take the caret"));
    unregister();
  });

  it("a newer request replaces an older one, and a closed message box is not focused", () => {
    requestComposerFocus(105);
    requestComposerFocus(106);
    const stale = registerComposer(105, () => assert.fail("the older request was replaced"));
    stale();

    let focused = 0;
    const unregister = registerComposer(107, () => focused++);
    unregister();
    requestComposerFocus(107);
    assert.equal(focused, 0);
    // so the request waits for 107's next message box, and 106's no longer counts
    registerComposer(106, () => focused++)();
    assert.equal(focused, 0);
    registerComposer(107, () => focused++)();
    assert.equal(focused, 1);
  });
});

describe("spellchecking", () => {
  const words = (text: string) => findCheckableWords(text).map(({ word }) => word);
  const dictionary = (name: string) => {
    const file = (extension: string) =>
      readFileSync(new URL(`../../node_modules/${name}/index.${extension}`, import.meta.url), "utf8");
    return nspell(file("aff"), file("dic"));
  };

  it("finds English words with their offsets, without the marks and punctuation around them", () => {
    assert.deepEqual(findCheckableWords("**Helo** there, (wrold)!"), [
      { word: "Helo", start: 2, end: 6 },
      { word: "there", start: 9, end: 14 },
      { word: "wrold", start: 17, end: 22 },
    ]);
    assert.deepEqual(words("don't don’t ||secrit|| _italc_ ~~gone~~ > quoted"), [
      "don't",
      "don’t",
      "secrit",
      "italc",
      "gone",
      "quoted",
    ]);
    // each half of a hyphenated word is checked on its own
    assert.deepEqual(findCheckableWords("well-knwon"), [
      { word: "well", start: 0, end: 4 },
      { word: "knwon", start: 5, end: 10 },
    ]);
  });

  it("leaves code, links, mentions, GIFs and emoji tokens alone", () => {
    assert.deepEqual(
      words(
        "`teh` ```\nconts x\n``` https://exmaple.com/pth <@user:12> @everyone <gif:klipy/abc/dfe.gif:200x100> :smiel: ok",
      ),
      ["ok"],
    );
  });

  it("only checks words that look English: not acronyms, inner capitals, numbers, files or accents", () => {
    assert.deepEqual(words("NASA iPhone McDonald gr8 v2 file.txt e.g. snake_case naïve café привет 你好 a I x"), []);
  });

  it("uses the chosen dictionary, else the browser's first English with a region", () => {
    assert.equal(resolveSpellcheckLanguage("en-CA", ["en-AU"]), "en-CA");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en-AU", "en-US"]), "en-AU");
    assert.equal(resolveSpellcheckLanguage(undefined, ["fr-FR", "en-GB"]), "en-GB");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en", "en-CA"]), "en-CA");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en-Latn-AU"]), "en-AU");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en-NZ"]), "en-AU");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en-IE"]), "en-GB");
    assert.equal(resolveSpellcheckLanguage(undefined, ["en_us"]), "en-US");
    assert.equal(resolveSpellcheckLanguage(undefined, ["de-DE"]), "en-US");
    assert.equal(resolveSpellcheckLanguage(undefined, []), "en-US");
    assert.equal(resolveSpellcheckLanguage("fr-FR", ["en-AU"]), "en-AU");
  });

  it("writes a correction in the case of the word it replaces", () => {
    assert.equal(matchCase("the", "Teh"), "The");
    assert.equal(matchCase("the", "teh"), "the");
    assert.equal(matchCase("Monday", "monday"), "Monday");
    assert.equal(matchCase("the", "'teh"), "the");
  });

  it("checks against the real dictionaries, in their own spelling, and offers corrections", () => {
    const australian = createSpeller("en-AU", dictionary("dictionary-en-au"));
    const american = createSpeller("en-US", dictionary("dictionary-en"));

    assert.equal(australian.isMisspelt("colour"), false);
    assert.equal(australian.isMisspelt("realise"), false);
    assert.equal(american.isMisspelt("colour"), true);
    assert.equal(american.isMisspelt("color"), false);
    // straight or curly apostrophes, and common chat shorthand in any case
    assert.equal(american.isMisspelt("don't"), false);
    assert.equal(american.isMisspelt("don’t"), false);
    assert.equal(american.isMisspelt("lol"), false);
    assert.equal(american.isMisspelt("Ok"), false);

    assert.equal(american.isMisspelt("recieve"), true);
    assert.equal(american.suggest("recieve")[0], "receive");
    assert.equal(american.suggest("Recieve")[0], "Receive");
    const suggestions = american.suggest("teh");
    assert.ok(suggestions.length <= 5 && !suggestions.includes("teh"));
  });

  it("puts the likeliest correction first, where the dictionary alone would not", () => {
    const american = createSpeller("en-US", dictionary("dictionary-en"));
    const best = (typo: string) => american.suggest(typo)[0];
    // swapped letters, a dropped apostrophe or doubled letter, then single slips
    assert.equal(best("teh"), "the");
    assert.equal(best("hte"), "the");
    assert.equal(best("thier"), "their");
    assert.equal(best("wnat"), "want");
    assert.equal(best("dont"), "don't");
    assert.equal(best("realy"), "really");
    assert.equal(best("untill"), "until");
    assert.equal(best("Teh"), "The");
  });
});

describe("spoilers", () => {
  it("expands /spoiler into a spoiler holding exactly the text after it", () => {
    assert.equal(expandFormattingCommand("/spoiler the butler did it"), "||the butler did it||");
    assert.deepEqual(parseInline(expandFormattingCommand("/spoiler two\nlines")!), [
      { type: "spoiler", children: [{ type: "text", value: "two\nlines" }] },
    ]);
    // nothing to hide, and things that are not the command
    assert.equal(expandFormattingCommand("/spoiler"), "");
    assert.equal(expandFormattingCommand("/spoiler   "), "");
    assert.equal(expandFormattingCommand("/spoilers ahead"), null);
    assert.equal(expandFormattingCommand("//spoiler text"), null);
    assert.equal(expandFormattingCommand("/! urgent"), null);
    assert.equal(expandFormattingCommand("a /spoiler b"), null);
  });

  it("keeps pipes, code and a final backslash inside the spoiler", () => {
    for (const hidden of ["a || b", "x |", "|", "trailing\\", "**bold** and `a || b`"]) {
      const nodes = parseInline(wrapSpoiler(hidden));
      assert.equal(nodes.length, 1, hidden);
      assert.equal(nodes[0].type, "spoiler", hidden);
    }
    for (const hidden of ["a || b", "x |", "|", "trailing\\", "\\\\server\\share\\\\", "C:\\Users\\name"]) {
      assert.deepEqual(parseInline(wrapSpoiler(hidden)), [
        { type: "spoiler", children: [{ type: "text", value: hidden }] },
      ]);
    }
    assert.deepEqual(parseInline(wrapSpoiler("\\```a || b\\```")), [
      { type: "spoiler", children: [{ type: "text", value: "```a || b```" }] },
    ]);
    // code keeps its pipes as typed
    assert.equal(wrapSpoiler("run `a || b`"), "||run `a || b`||");
  });

  it("is offered wherever messages are written, even where commands are not allowed", () => {
    assert.deepEqual(
      rankSlashCommands("", { isPrivateChannel: true, formattingOnly: true }).map((command) => command.name),
      ["spoiler"],
    );
    assert.equal(rankSlashCommands("spo", { isPrivateChannel: false })[0]?.name, "spoiler");
    assert.deepEqual(
      rankSlashCommands("", { isPrivateChannel: true }).map((command) => command.name),
      ["urgent", "buzz", "spoiler"],
    );
  });

  it("previews never show what a spoiler hides", () => {
    assert.equal(maskSpoilers("the ending: ||he was a ghost|| wow"), "the ending: [spoiler] wow");
    assert.equal(maskSpoilers(wrapSpoiler("a || b |")), "[spoiler]");
    assert.equal(maskSpoilers("||one|| and ||two||"), "[spoiler] and [spoiler]");
    // literal pipes, code and an escaped mark are not spoilers
    assert.equal(maskSpoilers("a | b || c"), "a | b || c");
    assert.equal(maskSpoilers("`||code||` \\||not||"), "`||code||` \\||not||");
  });
});

describe("typing indicator", () => {
  it("names up to three people, then gives up on names", () => {
    assert.equal(describeTyping([]), "");
    assert.equal(describeTyping(["Maya"]), "Maya is typing...");
    assert.equal(describeTyping(["Maya", "Jules"]), "Jules and Maya are typing...");
    assert.equal(describeTyping(["Maya", "Jules", "Ari"]), "Ari, Jules and Maya are typing...");
    assert.equal(describeTyping(["Maya", "Jules", "Ari", "Sam"]), "many keyboard warriors are furiously battling...");
    assert.equal(
      describeTyping(Array.from({ length: 9 }, (_, index) => `user${index}`)),
      describeTyping(["a", "b", "c", "d"]),
    );
  });

  const typist = (userId: number) => ({ userId, userGuid: `guid-${userId}`, username: `user${userId}` });

  it("keeps each channel's typists apart, and the same list while nothing changes", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let changes = 0;
    const unsubscribe = typingStore.subscribe(() => changes++);
    typingStore.replace(10, [typist(2), typist(3)]);
    typingStore.replace(20, [typist(4)]);
    const shown = typingStore.get(10);
    assert.deepEqual(shown, [2, 3]);
    assert.deepEqual(typingStore.get(20), [4]);
    assert.equal(changes, 2);

    // the same typists again: nothing showing them needs to draw again
    typingStore.replace(10, [typist(2), typist(3)]);
    assert.equal(typingStore.get(10), shown);
    assert.equal(changes, 2);

    // a message from one of them ends theirs, and the rest time out
    typingStore.remove(10, 2);
    assert.deepEqual(typingStore.get(10), [3]);
    t.mock.timers.tick(TYPING_TIMEOUT_MS);
    assert.deepEqual(typingStore.get(10), []);
    assert.deepEqual(typingStore.get(20), []);
    unsubscribe();
    typingStore.clear();
  });

  it("leaves this user out of the typists, and takes someone off when their message arrives", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const events = typingStore.events({ userId: 1 });
    events[SocketEventType.CHANNEL_TYPING]({ channelId: 10, typing: [typist(1), typist(2), typist(3)] });
    assert.deepEqual(typingStore.get(10), [2, 3]);
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: { channelId: 10, createdBy: 2 } });
    assert.deepEqual(typingStore.get(10), [3]);
    typingStore.clear();
  });

  it("forgets everyone on sign-out, and their timers cannot bring them back", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    typingStore.replace(10, [typist(2)]);
    typingStore.clear();
    assert.deepEqual(typingStore.get(10), []);
    t.mock.timers.tick(TYPING_TIMEOUT_MS);
    assert.deepEqual(typingStore.get(10), []);
  });

  it("keeps displayed names in the same order when people stop and restart typing", () => {
    assert.equal(describeTyping(["Zoe", "alice", "Bob"]), "alice, Bob and Zoe are typing...");
    assert.equal(describeTyping(["Zoe", "alice"]), "alice and Zoe are typing...");
    assert.equal(describeTyping(["Bob", "Zoe", "alice"]), "alice, Bob and Zoe are typing...");
    assert.equal(describeTyping(["😀 Zoe", "😀 amy"]), "😀 amy and 😀 Zoe are typing...");
  });
});

describe("custom emoji", () => {
  const listEmojis = api.emoji.listEmojis;
  afterEach(() => {
    api.emoji.listEmojis = listEmojis;
  });

  it("finds every pack's emoji by name and id, and keeps them when a reload fails", async () => {
    const wave = {
      id: 7,
      guid: "wave",
      name: "Wave",
      serverId: 0,
      packId: 1,
      media: null,
      createdBy: null,
      createdAt: 0,
    };
    api.emoji.listEmojis = (async () => ({ packs: [{ slug: "hands", emojis: [wave] }] })) as any;
    await emojiStore.load();
    assert.equal(emojiStore.get().byName.wave, wave);
    assert.equal(emojiStore.byId(7), wave);

    api.emoji.listEmojis = (async () => {
      throw new Error("offline");
    }) as any;
    await emojiStore.load();
    assert.equal(emojiStore.byId(7), wave);
  });
});
