import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  compileProfileCss,
  validateProfileCss,
  profileCssScopeSelector,
  PROFILE_CSS_HARD_MAX_BYTES,
  PROFILE_CSS_MAX_RULES,
} from "../src/profileCss";
import {
  BADGE_RULE_FIELDS,
  BADGE_RULE_OPERATORS,
  badgeRuleActions,
  defaultBadgeRuleValue,
  describeBadgeRule,
  evaluateBadgeRule,
  newBadgeCondition,
  normalizeBadgeRule,
} from "../src/badgeRules";
import type { IBadgeFacts, IBadgeRule } from "../src/types/api.base";

const SCOPE = '[data-profile-scope="u1"]';
const compile = (source: string, options: { allowAnimations?: boolean; lenient?: boolean; maxBytes?: number } = {}) =>
  compileProfileCss(source, { scope: "u1", ...options });

/** compiles cleanly, returning the css */
function ok(source: string, options?: Parameters<typeof compile>[1]): string {
  const result = compile(source, options);
  assert.deepEqual(result.issues, [], `expected no issues for: ${source}`);
  assert.ok(result.css !== null);
  return result.css!;
}

/** refused in strict mode, returning the first message */
function refused(source: string, pattern?: RegExp): string {
  const result = compile(source);
  assert.equal(result.css, null, `expected to be refused: ${source}`);
  assert.ok(result.issues.length > 0);
  if (pattern) {
    assert.ok(
      result.issues.some((issue) => pattern.test(issue.message)),
      `expected an issue matching ${pattern} for ${source}, got ${JSON.stringify(result.issues)}`,
    );
  }
  return result.issues[0].message;
}

describe("profile CSS", () => {
  describe("scoping", () => {
    it("prefixes every selector with the scope and a descendant combinator", () => {
      assert.equal(ok(".profile { color: red }"), `${SCOPE} .profile { color: red; }`);
      assert.equal(
        ok(".profile-banner, .profile-avatar:hover { opacity: .5 }"),
        `${SCOPE} .profile-banner, ${SCOPE} .profile-avatar:hover { opacity: .5; }`,
      );
    });

    it("allows a leading child combinator but not sibling combinators", () => {
      assert.equal(ok("> .profile { color: red }"), `${SCOPE} > .profile { color: red; }`);
      refused("+ div { color: red }", /can't start with "\+"/);
      refused("~ div { color: red }", /can't start with "~"/);
      refused(".a, ~ div { color: red }", /can't start with/);
    });

    it("refuses selectors that could match outside the profile", () => {
      refused(":root { --x: 1 }", /:root/);
      refused("html:root .x { color: red }", /:root/);
      refused(":is(:root) .x { color: red }", /:root/);
      refused(":host { color: red }", /:host/);
      refused(":host(.x) { color: red }", /host/);
      refused("::part(foo) { color: red }", /part/);
      refused("::slotted(*) { color: red }", /slotted/);
      refused(".x::backdrop { background: red }", /backdrop/);
      refused("::view-transition-old(root) { opacity: 0 }", /view-transition/);
      refused(":scope { color: red }", /scope/);
      refused("*|div { color: red }", /Namespace/);
    });

    it("refuses CSS nesting", () => {
      refused(".a { & .b { color: red } }", /Nested/);
      refused(".a { .b { color: red } }", /Nested/);
      refused(".a { color: red; &:hover { color: blue } }", /Nested/);
      refused(".a { @media (width > 1px) { color: red } }", /@media can't be used inside a rule/);
      refused("& .a { color: red }", /Nested/);
    });

    it("keeps :has, :not, :is and :nth-child inside the scope", () => {
      assert.equal(
        ok(".profile:has(.profile-bio) > :not(.x):nth-child(2n + 1) { color: red }"),
        `${SCOPE} .profile:has(.profile-bio) > :not(.x):nth-child(2n + 1) { color: red; }`,
      );
    });

    it("scopes rules inside @media, @supports and @container", () => {
      const css = ok(
        "@media (prefers-color-scheme: dark) { .a { color: red } } @supports (display: grid) { .b { display: grid } } @container card (min-width: 300px) { .c { gap: 1rem } }",
      );
      assert.equal(
        css,
        [
          `@media (prefers-color-scheme: dark) { ${SCOPE} .a { color: red; } }`,
          `@supports (display: grid) { ${SCOPE} .b { display: grid; } }`,
          `@container card (min-width: 300px) { ${SCOPE} .c { gap: 1rem; } }`,
        ].join("\n"),
      );
    });

    it("allows attribute selectors for the surfaces", () => {
      assert.equal(
        ok('.profile[data-surface="card"] .profile-banner { height: 80px }'),
        `${SCOPE} .profile[data-surface="card"] .profile-banner { height: 80px; }`,
      );
    });

    it("refuses an invalid scope", () => {
      assert.throws(() => profileCssScopeSelector('x"] body'));
      assert.throws(() => compileProfileCss(".a{}", { scope: "A B" }));
    });
  });

  describe("network access", () => {
    for (const value of [
      "url(https://evil.test/x.png)",
      'url("https://evil.test/x.png")',
      "URL(x.png)",
      "u\\72l(x.png)",
      "\\75 rl(x.png)",
      "url( 'x.png' )",
      'image-set("x.png" 1x)',
      "-webkit-image-set(url(x.png) 1x)",
      'image("x.png")',
      'src("x.png")',
      "element(#chat)",
      "-moz-element(#chat)",
      "cross-fade(url(a.png), url(b.png), 50%)",
      "paint(worklet)",
      "attr(data-x)",
      "expression(alert(1))",
    ]) {
      it(`refuses ${value}`, () => {
        refused(`.a { background: ${value} }`);
      });
    }

    it("refuses url() hidden in custom properties, @supports and selectors", () => {
      refused(".a { --bg: url(x.png) }", /url/);
      refused("@supports (background: url(x.png)) { .a { color: red } }", /url/);
      refused(".a[href=url(x)] { color: red }");
    });

    for (const rule of [
      '@import "https://evil.test/a.css";',
      "@import url(a.css);",
      "@font-face { font-family: x; src: url(x.woff) }",
      "@property --x { syntax: '<length>'; inherits: true; initial-value: 0px }",
      "@layer base { .a { color: red } }",
      "@namespace svg url(http://www.w3.org/2000/svg);",
      "@counter-style x { system: cyclic; symbols: a }",
      '@charset "utf-8";',
      "@page { margin: 0 }",
      "@scope (.a) { .b { color: red } }",
      "@-moz-document url-prefix() { .a { color: red } }",
      "@-webkit-keyframes x { from { opacity: 0 } }",
    ]) {
      it(`refuses ${rule.slice(0, 40)}`, () => {
        refused(rule);
      });
    }
  });

  describe("values", () => {
    it("keeps ordinary declarations, custom properties and !important", () => {
      assert.equal(
        ok(
          ".profile { background: linear-gradient(135deg, var(--profile-primary), color-mix(in oklab, #ff0080 40%, transparent)) !important; --glow: 0 0 12px #fff; box-shadow: var(--glow); transform: rotate(3deg) scale(1.05) }",
        ),
        `${SCOPE} .profile { background: linear-gradient(135deg, var(--profile-primary), color-mix(in oklab, #ff0080 40%, transparent)) !important; --glow: 0 0 12px #fff; box-shadow: var(--glow); transform: rotate(3deg) scale(1.05); }`,
      );
    });

    it("lets profiles use their own uploaded images through variables", () => {
      assert.equal(
        ok(".profile { background-image: var(--profile-background-image) }"),
        `${SCOPE} .profile { background-image: var(--profile-background-image); }`,
      );
    });

    it("allows position: fixed, which the scope element contains", () => {
      ok(".profile-avatar { position: fixed; inset: 0; z-index: 9999 }");
    });

    it("refuses properties that reach outside the profile", () => {
      refused(".a { -webkit-app-region: drag }", /app-region/);
      refused(".a { app-region: drag }", /app-region/);
      refused(".a { behavior: url(x.htc) }");
      refused(".a { -moz-binding: none }", /binding/);
      refused(".a { view-transition-name: root }", /view-transition-name/);
      refused(".a { anchor-name: --chat }", /anchor-name/);
      refused(".a { -webkit-user-modify: read-write }", /user-modify/);
      refused(".a { B\\45 HAVIOR: none }", /BEHAVIOR/i);
    });

    it("refuses functions that are not on the allowlist", () => {
      refused(".a { width: if(style(--x: 1): 10px; else: 20px) }");
      refused(".a { width: anchor-size(width) }", /anchor-size/);
      refused(".a { content: counter(x) }", /counter/);
      refused(".a { list-style: symbols(cyclic '*') }", /symbols/);
    });

    it("lets strings hold emoji and symbols but not words", () => {
      assert.equal(ok('.a::after { content: "✨ ★ —" }'), `${SCOPE} .a::after { content: "✨ ★ —"; }`);
      refused('.a::after { content: "@alice" }', /letters/);
      refused('.a::after { content: "\\61 lice" }', /letters/);
      refused('.a::after { content: "2" }', /numbers/);
      refused('.a { --label: "Instance admin" }', /letters/);
      refused('.a { quotes: "a" "b" }', /letters/);
      refused('.a { text-overflow: "more" }', /letters/);
    });

    it("lets fonts and grid areas be named with letters", () => {
      ok('.a { font-family: "Comic Sans MS", cursive; font-feature-settings: "liga" 1 }');
      ok('.a { grid-template-areas: "banner banner" "avatar name" }');
    });

    it("refuses counters, which could spell words with list markers", () => {
      refused(".a { counter-reset: x 2 }", /counter-reset/);
      refused(".a { counter-set: list-item 15 }", /counter-set/);
      refused(".a { counter-increment: x }", /counter-increment/);
    });

    it("never writes a literal < into the output", () => {
      const css = ok('.a::after { content: "</" }');
      assert.ok(!css.includes("<"), css);
      assert.ok(css.includes('"\\3c /"'), css);
    });

    it("refuses stray brackets and semicolons", () => {
      refused(".a { color: red; } } body { color: blue }", /matching bracket/);
      refused(".a { color: red) }", /matching bracket/);
      refused(".a { color: red }; .b { color: blue }", /semicolon/);
      refused(".a { color: red; color }", /colon/);
      refused(".a { color: }", /no value/);
      refused(".a { color: red !notimportant }", /!/);
    });

    it("rebuilds the output from tokens, so escapes and comments cannot merge tokens", () => {
      assert.equal(ok(".a\\{b { color: red }"), `${SCOPE} .a\\{b { color: red; }`);
      assert.equal(ok(".a/**/.b { color: /**/red }"), `${SCOPE} .a.b { color: red; }`);
      // two idents written with a comment between them must stay two tokens
      assert.equal(ok(".a { margin: 1px/**/2px }"), `${SCOPE} .a { margin: 1px/**/2px; }`);
      assert.equal(ok(".a { width: 1\\65 3 }"), `${SCOPE} .a { width: 1\\65 3; }`);
    });

    it("reports where the problem is", () => {
      const [issue] = compile(".a {\n  color: red;\n  background: url(x.png);\n}").issues;
      assert.equal(issue.line, 3);
      assert.equal(issue.column, 15);
    });
  });

  describe("keyframes", () => {
    it("renames keyframes into the scope and rewrites references to them", () => {
      const css = ok(
        ".a { animation: glow 2s ease-in-out infinite; } .b { animation-name: spin; --anim: glow } @keyframes glow { from { opacity: .5 } 50% { opacity: 1 } to { opacity: .5 } } @keyframes spin { to { transform: rotate(1turn) } }",
      );
      assert.ok(css.includes("animation: pf-u1-glow 2s ease-in-out infinite"), css);
      assert.ok(css.includes("animation-name: pf-u1-spin"), css);
      assert.ok(css.includes("--anim: pf-u1-glow"), css);
      assert.ok(
        css.includes("@keyframes pf-u1-glow { from { opacity: .5; } 50% { opacity: 1; } to { opacity: .5; } }"),
      );
      // the app's own spin animation cannot be redefined
      assert.ok(!/@keyframes spin\b/.test(css));
    });

    it("renames quoted keyframes names", () => {
      const css = ok('@keyframes "glow" { to { opacity: 1 } } .a { animation-name: "glow" }');
      assert.ok(css.includes("animation-name: pf-u1-glow"), css);
    });

    it("leaves references to keyframes it did not define alone", () => {
      assert.ok(ok(".a { animation: pulse 1s }").includes("animation: pulse 1s"));
    });

    it("refuses reserved names and bad keyframe selectors", () => {
      refused("@keyframes none { to { opacity: 1 } }", /none/);
      refused("@keyframes x { 150% { opacity: 1 } }", /percentage/);
      refused("@keyframes x { .a { opacity: 1 } }", /percentage/);
      refused("@media screen { @keyframes x { to { opacity: 1 } } }", /top level/);
    });

    it("drops motion for viewers who asked for less", () => {
      const css = compile(
        ".a { animation: glow 2s infinite; transition: opacity .2s; color: red } @keyframes glow { to { opacity: 1 } } @starting-style { .a { opacity: 0 } }",
        { allowAnimations: false },
      );
      assert.deepEqual(css.issues, []);
      assert.equal(css.css, `${SCOPE} .a { color: red; }`);
    });
  });

  describe("limits", () => {
    it("refuses CSS over the byte limit", () => {
      const result = compile(".a { color: red }".repeat(10), { maxBytes: 50 });
      assert.match(result.issues[0].message, /at most 50 bytes/);
      assert.equal(compile("a".repeat(PROFILE_CSS_HARD_MAX_BYTES + 1), { maxBytes: 10 ** 9 }).css, null);
    });

    it("refuses deeply nested brackets without overflowing the stack", () => {
      const deep = ".a { width: " + "calc(".repeat(5000) + "1px" + ")".repeat(5000) + " }";
      const result = compile(deep);
      assert.equal(result.css, null);
      assert.match(result.issues[0].message, /nest/);
    });

    it("limits nested at-rules and the number of rules", () => {
      refused("@media a { @media b { @media c { @media d { .a { color: red } } } } }", /nest/);
      const many = ".a { color: red }\n".repeat(PROFILE_CSS_MAX_RULES + 1);
      refused(many, /at most/);
    });
  });

  describe("lenient mode", () => {
    it("drops what is invalid and keeps the rest", () => {
      const result = compile(
        ".a { color: red; background: url(x.png); padding: 4px } :root { --x: 1 } .b { margin: 0 }",
        { lenient: true },
      );
      assert.equal(result.css, `${SCOPE} .a { color: red; padding: 4px; }\n${SCOPE} .b { margin: 0; }`);
      assert.equal(result.issues.length, 2);
    });

    it("still returns nothing when nothing survives", () => {
      assert.equal(compile(":root { color: red }", { lenient: true }).css, null);
    });
  });

  it("validateProfileCss reports issues without needing a scope", () => {
    assert.deepEqual(validateProfileCss(".a { color: red }"), []);
    assert.equal(validateProfileCss(".a { background: url(x) }").length, 1);
  });

  it("survives random input: never throws, never emits url( or an unscoped rule", () => {
    // deterministic pseudo-random fragments stitched together
    const fragments = [
      ".a",
      " ",
      "{",
      "}",
      ";",
      ":",
      "(",
      ")",
      "[",
      "]",
      ",",
      '"',
      "'",
      "\\",
      "\\75 ",
      "\\72",
      "url(",
      "u\\rl(",
      "@media",
      "@import",
      "@keyframes",
      "color",
      "red",
      "--x",
      "var(",
      "/*",
      "*/",
      "<!--",
      "-->",
      "&",
      "+",
      "~",
      ">",
      "#fff",
      "1px",
      "e3",
      "\n",
      ":root",
      "image-set(",
      "x.png",
      "!important",
      "</style>",
    ];
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let round = 0; round < 3000; round++) {
      let source = "";
      const length = 1 + Math.floor(random() * 40);
      for (let i = 0; i < length; i++) source += fragments[Math.floor(random() * fragments.length)];
      for (const lenient of [false, true]) {
        const { css } = compile(source, { lenient });
        if (css === null) continue;
        assert.ok(
          !/url\(|image-set|@import|<\/style/i.test(css),
          `unsafe output for ${JSON.stringify(source)}: ${css}`,
        );
        for (const line of css.split("\n")) {
          assert.ok(
            line.startsWith(SCOPE) || line.startsWith("@media") || line.startsWith("@keyframes pf-u1-"),
            `unscoped rule for ${JSON.stringify(source)}: ${line}`,
          );
        }
      }
    }
  });
});

// profiles and badges: the rules that give instance badges out automatically
describe("badge auto-assign rules", () => {
  const NOW = Date.UTC(2026, 8, 30, 12);
  const facts = (overrides: Partial<IBadgeFacts> = {}): IBadgeFacts => ({
    now: NOW,
    accountCreatedAt: Date.UTC(2025, 8, 30, 9),
    avatarShape: "circle",
    actions: {},
    profile: {},
    ...overrides,
  });
  const rule = (...groups: IBadgeRule["groups"][number]["conditions"][]): IBadgeRule => ({
    groups: groups.map((conditions) => ({ conditions })),
  });

  it("awards a first-time action from its first count, and counted ones at the threshold", () => {
    const buzz = rule([{ field: "action.buzz", operator: "first_time" }]);
    assert.equal(evaluateBadgeRule(buzz, facts()), false);
    assert.equal(evaluateBadgeRule(buzz, facts({ actions: { buzz: 1 } })), true);

    const chatty = rule([{ field: "action.message", operator: "at_least", value: 100 }]);
    assert.equal(evaluateBadgeRule(chatty, facts({ actions: { message: 99 } })), false);
    assert.equal(evaluateBadgeRule(chatty, facts({ actions: { message: 100 } })), true);
  });

  it("counts anniversaries by calendar year, and dates from midnight UTC", () => {
    const cake = rule([{ field: "account.created", operator: "years_at_least", value: 1 }]);
    assert.equal(evaluateBadgeRule(cake, facts()), true);
    assert.equal(evaluateBadgeRule(cake, facts({ accountCreatedAt: Date.UTC(2025, 8, 30, 13) })), false);
    // a leap-day account has its anniversary on 1 March in other years
    const leap = facts({ accountCreatedAt: Date.UTC(2024, 1, 29), now: Date.UTC(2025, 1, 28, 23) });
    assert.equal(evaluateBadgeRule(cake, leap), false);
    assert.equal(evaluateBadgeRule(cake, { ...leap, now: Date.UTC(2025, 2, 1) }), true);

    const early = rule([{ field: "account.created", operator: "before", value: "2025-10-01" }]);
    assert.equal(evaluateBadgeRule(early, facts()), true);
    assert.equal(evaluateBadgeRule(early, facts({ accountCreatedAt: Date.UTC(2025, 9, 1) })), false);
    assert.equal(evaluateBadgeRule(early, facts({ accountCreatedAt: null })), false);
  });

  it("checks picture shape and filled-in profile parts", () => {
    const bestagon = rule([{ field: "profile.avatar_shape", operator: "is", value: "hexagon" }]);
    assert.equal(evaluateBadgeRule(bestagon, facts()), false);
    assert.equal(evaluateBadgeRule(bestagon, facts({ avatarShape: "hexagon" })), true);

    const blank = rule([{ field: "profile.bio", operator: "is_empty" }]);
    assert.equal(evaluateBadgeRule(blank, facts()), true);
    assert.equal(evaluateBadgeRule(blank, facts({ profile: { bio: true } })), false);
  });

  it("needs every condition in a group, and any one group", () => {
    const both = rule([
      { field: "action.buzz", operator: "first_time" },
      { field: "profile.avatar_shape", operator: "is", value: "hexagon" },
    ]);
    assert.equal(evaluateBadgeRule(both, facts({ actions: { buzz: 3 } })), false);
    assert.equal(evaluateBadgeRule(both, facts({ actions: { buzz: 3 }, avatarShape: "hexagon" })), true);

    const either = rule(
      [{ field: "action.buzz", operator: "first_time" }],
      [{ field: "action.gif", operator: "first_time" }],
    );
    assert.equal(evaluateBadgeRule(either, facts({ actions: { gif: 1 } })), true);
    assert.deepEqual(badgeRuleActions(either), ["buzz", "gif"]);
  });

  it("tidies a rule, dropping empty groups and refusing what the server could not check", () => {
    const tidy = normalizeBadgeRule({
      groups: [{ conditions: [] }, { conditions: [{ field: "action.message", operator: "at_least", value: "5" }] }],
    });
    assert.deepEqual(tidy, { ok: true, rule: rule([{ field: "action.message", operator: "at_least", value: 5 }]) });

    const refused = [
      { groups: [] },
      { groups: [{ conditions: [{ field: "action.teleport", operator: "first_time" }] }] },
      { groups: [{ conditions: [{ field: "action.buzz", operator: "is" }] }] },
      { groups: [{ conditions: [{ field: "action.buzz", operator: "at_least", value: 0 }] }] },
      { groups: [{ conditions: [{ field: "action.buzz", operator: "at_least", value: 1.5 }] }] },
      { groups: [{ conditions: [{ field: "account.created", operator: "before", value: "2026-02-31" }] }] },
      { groups: [{ conditions: [{ field: "profile.avatar_shape", operator: "is", value: "triangle" }] }] },
      { groups: Array.from({ length: 6 }, () => ({ conditions: [{ field: "action.buzz", operator: "first_time" }] })) },
    ];
    for (const input of refused) assert.equal(normalizeBadgeRule(input).ok, false, JSON.stringify(input));

    // values an operator has no use for are not kept
    assert.deepEqual(normalizeBadgeRule(rule([{ field: "action.buzz", operator: "first_time", value: 7 }])), {
      ok: true,
      rule: rule([{ field: "action.buzz", operator: "first_time" }]),
    });
  });

  it("offers only conditions it accepts, and says them in words", () => {
    assert.equal(normalizeBadgeRule(rule([newBadgeCondition("account.created")])).ok, true);
    for (const info of BADGE_RULE_FIELDS) {
      for (const operator of BADGE_RULE_OPERATORS[info.kind]) {
        const value = defaultBadgeRuleValue(operator.value);
        const condition = { field: info.field, operator: operator.operator, ...(value === null ? {} : { value }) };
        assert.equal(normalizeBadgeRule(rule([condition])).ok, true, `${info.field} ${operator.operator}`);
      }
    }
    assert.equal(
      describeBadgeRule(
        rule(
          [{ field: "action.buzz", operator: "first_time" }],
          [{ field: "account.created", operator: "years_at_least", value: 1 }],
        ),
      ),
      "(Sent a /buzz for the first time) or (Account is at least 1 year old)",
    );
  });
});
