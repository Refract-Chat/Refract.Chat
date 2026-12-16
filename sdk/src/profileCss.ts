/**
 * Custom profile CSS: validation and scoping.
 *
 * People can style their own profile with CSS, which every viewer's client
 * then applies. That makes this the boundary between one user's text and
 * everyone else's page, so it runs in two places: the server refuses to save
 * CSS that fails it, and every client compiles stored CSS through it again
 * before inserting anything. Stored CSS from an older server, or a bug on one
 * side, still has to get past the other.
 *
 * What it guarantees about its output:
 *
 * - Every selector is prefixed with the profile's scope attribute and a
 *   descendant combinator, so a rule can only match elements inside that
 *   profile. Selectors that could reach outside anyway - starting with a
 *   sibling combinator, CSS nesting (`&`), `:root`, `:host`, `::part()`,
 *   `::backdrop`, view transitions - are refused.
 * - Nothing can make a network request: no `url()`, no `image-set()`,
 *   `image()`, `element()`, `@import` or `@font-face`. Values may only call
 *   functions on an allowlist (colours, maths, gradients, transforms and so
 *   on), so a function added to CSS in future is refused until it is added
 *   here deliberately. Pictures come from the profile's own uploads, which the
 *   client exposes as custom properties.
 * - `@keyframes` names are renamed into the scope, and references to them
 *   rewritten, so a profile cannot redefine the app's own animations (or
 *   another profile's).
 * - Only `@media`, `@supports`, `@container`, `@keyframes` and
 *   `@starting-style` are accepted. Rules that register global names
 *   (`@property`, `@counter-style`, `@font-face`, `@layer`) are refused.
 * - CSS cannot write words. Strings in values may hold emoji and symbols but
 *   no letters or digits (font and grid-area names excepted, which are never
 *   drawn), and counters are unavailable. Otherwise `content` could put
 *   someone else's name where a profile's own handle belongs; text a profile
 *   shows has to come from its own name, bio and badges.
 * - The output is rebuilt from tokens rather than copied from the input, so
 *   what the browser parses is exactly what was checked here, whatever tricks
 *   the input used with escapes, comments or unbalanced brackets.
 *
 * Painting outside the profile's box is the client's job: the scope element
 * uses `contain: layout paint style` and `isolation: isolate`, which also
 * keeps `position: fixed` inside it.
 *
 * The tokenizer follows CSS Syntax Level 3 (https://www.w3.org/TR/css-syntax-3/),
 * including escapes, so `u\72l(` is recognised as `url(`.
 */

/** A problem with a piece of profile CSS, with a 1-based position in the source. */
export interface IProfileCssIssue {
  line: number;
  column: number;
  message: string;
}

export interface IProfileCssCompileOptions {
  /**
   * Identifies the element the CSS applies to: selectors are prefixed with
   * `[data-profile-scope="<scope>"]`. Lowercase letters, digits and hyphens.
   */
  scope: string;
  /** Drop animations, transitions and keyframes, for viewers who asked for less motion. */
  allowAnimations?: boolean;
  /** Refuse CSS longer than this many UTF-8 bytes. */
  maxBytes?: number;
  /**
   * Drop invalid rules and declarations and keep the rest, as browsers do.
   * Without it, any problem fails the whole stylesheet, which is what someone
   * editing their CSS wants to hear about.
   */
  lenient?: boolean;
}

export interface IProfileCssResult {
  /** scoped CSS ready to insert, or null when nothing survived or strict mode found a problem */
  css: string | null;
  issues: IProfileCssIssue[];
}

/** Largest custom CSS any instance may allow, well inside the fixed JSON request limit. */
export const PROFILE_CSS_HARD_MAX_BYTES = 64 * 1024;

/** A stylesheet with more rules than this is refused, bounding the work of applying it. */
export const PROFILE_CSS_MAX_RULES = 1000;

/** How deeply `@media`, `@supports` and friends may nest inside each other. */
export const PROFILE_CSS_MAX_NESTING = 3;

/** How many selectors one rule may list. */
export const PROFILE_CSS_MAX_SELECTORS_PER_RULE = 64;

/** Brackets and functions nested deeper than this are refused, bounding recursion. */
export const PROFILE_CSS_MAX_BRACKET_DEPTH = 32;

/** Longest string a value may hold. */
export const PROFILE_CSS_MAX_STRING_LENGTH = 64;

const MAX_REPORTED_ISSUES = 25;

/** strings with any of these would be text on the page rather than decoration */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** properties whose strings name things rather than being drawn */
const NAMING_STRING_PROPERTIES = new Set([
  "font",
  "font-family",
  "font-feature-settings",
  "font-variation-settings",
  "font-language-override",
  "grid",
  "grid-template",
  "grid-template-areas",
]);

const SCOPE_PATTERN = /^[a-z0-9-]{1,48}$/;

/** the attribute selector every rule is prefixed with */
export function profileCssScopeSelector(scope: string): string {
  if (!SCOPE_PATTERN.test(scope)) throw new Error("Invalid profile CSS scope");
  return `[data-profile-scope="${scope}"]`;
}

/** the prefix given to keyframes names defined by a profile */
export function profileCssKeyframesPrefix(scope: string): string {
  if (!SCOPE_PATTERN.test(scope)) throw new Error("Invalid profile CSS scope");
  return `pf-${scope}-`;
}

export function profileCssByteLength(source: string): number {
  return new TextEncoder().encode(source).length;
}

// ==================== Allowlists ====================

/** functions a declaration value may call; anything else is refused */
const VALUE_FUNCTIONS = new Set([
  // custom properties and environment
  "var",
  "env",
  // maths
  "calc",
  "min",
  "max",
  "clamp",
  "round",
  "mod",
  "rem",
  "abs",
  "sign",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "pow",
  "sqrt",
  "hypot",
  "log",
  "exp",
  // colours
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "light-dark",
  // gradients
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
  // transforms
  "translate",
  "translatex",
  "translatey",
  "translatez",
  "translate3d",
  "rotate",
  "rotatex",
  "rotatey",
  "rotatez",
  "rotate3d",
  "scale",
  "scalex",
  "scaley",
  "scalez",
  "scale3d",
  "skew",
  "skewx",
  "skewy",
  "matrix",
  "matrix3d",
  "perspective",
  // easing
  "cubic-bezier",
  "steps",
  "linear",
  // filters
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "opacity",
  "saturate",
  "sepia",
  // shapes, for clip-path and friends
  "polygon",
  "circle",
  "ellipse",
  "inset",
  "rect",
  "xywh",
  "path",
  // layout
  "minmax",
  "repeat",
  "fit-content",
  // counter() and counters() are left out on purpose: counter styles such as
  // lower-alpha would let CSS spell words. See the note on strings above.
  // scroll-driven animations
  "scroll",
  "view",
]);

/** functions allowed in the prelude of `@media`, `@supports` and `@container`, besides VALUE_FUNCTIONS */
const PRELUDE_FUNCTIONS = new Set(["selector", "style", "scroll-state", "not"]);

/** functional pseudo-classes a selector may use */
const SELECTOR_FUNCTIONS = new Set([
  "not",
  "is",
  "where",
  "has",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "lang",
  "dir",
]);

/**
 * Pseudo-classes and pseudo-elements a selector may not use: ones that name
 * something outside the profile, or that draw in the page's top layer.
 */
const BLOCKED_PSEUDOS = new Set([
  "root",
  "scope",
  "host",
  "host-context",
  "part",
  "slotted",
  "backdrop",
  "view-transition",
  "view-transition-group",
  "view-transition-image-pair",
  "view-transition-old",
  "view-transition-new",
  "state",
  "highlight",
  "picker",
]);

/**
 * Properties a declaration may not set: ones that reach outside the profile,
 * register a name the rest of the page shares, or change how the window or
 * text editing behaves.
 */
const BLOCKED_PROPERTIES = new Set([
  "behavior",
  "-moz-binding",
  "-webkit-user-modify",
  "user-modify",
  // electron: turns part of the page into a window drag handle
  "-webkit-app-region",
  "app-region",
  "view-transition-name",
  "view-transition-class",
  "anchor-name",
  "position-anchor",
  "anchor-scope",
  "position-try",
  "position-try-fallbacks",
  // with list-item counters these would let a marker spell chosen letters
  "counter-reset",
  "counter-set",
  "counter-increment",
]);

/** grouping at-rules whose block holds ordinary rules */
const GROUPING_AT_RULES = new Set(["media", "supports", "container", "starting-style"]);

/** names a keyframes rule may not take, because they mean something else in `animation` */
const RESERVED_KEYFRAMES_NAMES = new Set([
  "none",
  "initial",
  "inherit",
  "unset",
  "revert",
  "revert-layer",
  "default",
  "auto",
  "infinite",
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
  "forwards",
  "backwards",
  "both",
  "running",
  "paused",
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
]);

const ANIMATION_PROPERTY_PATTERN = /^(?:-webkit-)?(?:animation|transition)(?:-|$)/;

class ProfileCssError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly column: number,
  ) {
    super(message);
  }
}

// ==================== Tokenizer ====================

type TokenType =
  | "ws"
  | "ident"
  | "function"
  | "at"
  | "hash"
  | "string"
  | "bad-string"
  | "url"
  | "bad-url"
  | "delim"
  | "number"
  | "percentage"
  | "dimension"
  | "cdo"
  | "cdc"
  | ":"
  | ";"
  | ","
  | "["
  | "]"
  | "("
  | ")"
  | "{"
  | "}";

interface Token {
  type: TokenType;
  /** decoded name or value for idents, functions, at-keywords, hashes, strings, urls and delims */
  value: string;
  /** hash: a valid identifier, so usable as an id selector */
  isId?: boolean;
  /** numbers, percentages and dimensions: the number as written, sign and exponent included */
  repr?: string;
  /** dimensions: the unit */
  unit?: string;
  line: number;
  column: number;
}

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isHexDigit = (c: number) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const isLetter = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isNameStart = (c: number) => isLetter(c) || c >= 0x80 || c === 0x5f;
const isName = (c: number) => isNameStart(c) || isDigit(c) || c === 0x2d;
const isNewline = (c: number) => c === 0x0a;
const isWhitespace = (c: number) => c === 0x0a || c === 0x09 || c === 0x20;
const isNonPrintable = (c: number) => (c >= 0 && c <= 0x08) || c === 0x0b || (c >= 0x0e && c <= 0x1f) || c === 0x7f;
const EOF = -1;

class Tokenizer {
  private readonly input: string;
  private pos = 0;
  private line = 1;
  private column = 1;
  readonly issues: IProfileCssIssue[] = [];

  constructor(source: string) {
    // preprocessing: newlines normalised, NULL replaced
    this.input = source.replace(/\r\n|\r|\f/g, "\n").replace(/\0/g, "\uFFFD");
  }

  private code(offset = 0): number {
    const index = this.pos + offset;
    return index < this.input.length ? this.input.charCodeAt(index) : EOF;
  }

  private advance(count = 1) {
    for (let i = 0; i < count && this.pos < this.input.length; i++) {
      if (this.input.charCodeAt(this.pos) === 0x0a) {
        this.line++;
        this.column = 1;
      } else {
        this.column++;
      }
      this.pos++;
    }
  }

  private issue(message: string, line = this.line, column = this.column) {
    this.issues.push({ line, column, message });
  }

  private validEscape(offset = 0): boolean {
    return this.code(offset) === 0x5c && !isNewline(this.code(offset + 1)) && this.code(offset + 1) !== EOF;
  }

  private startsIdent(offset = 0): boolean {
    const first = this.code(offset);
    if (first === 0x2d) {
      const second = this.code(offset + 1);
      return isNameStart(second) || second === 0x2d || this.validEscape(offset + 1);
    }
    if (isNameStart(first)) return true;
    return first === 0x5c && this.validEscape(offset);
  }

  private startsNumber(offset = 0): boolean {
    const first = this.code(offset);
    if (first === 0x2b || first === 0x2d) {
      const second = this.code(offset + 1);
      return isDigit(second) || (second === 0x2e && isDigit(this.code(offset + 2)));
    }
    if (first === 0x2e) return isDigit(this.code(offset + 1));
    return isDigit(first);
  }

  /** after the backslash */
  private consumeEscape(): string {
    const c = this.code();
    if (c === EOF) {
      this.issue("A backslash at the end of the CSS escapes nothing.");
      return "\uFFFD";
    }
    if (isHexDigit(c)) {
      let hex = "";
      while (hex.length < 6 && isHexDigit(this.code())) {
        hex += String.fromCharCode(this.code());
        this.advance();
      }
      if (isWhitespace(this.code())) this.advance();
      const value = parseInt(hex, 16);
      if (value === 0 || (value >= 0xd800 && value <= 0xdfff) || value > 0x10ffff) return "\uFFFD";
      return String.fromCodePoint(value);
    }
    this.advance();
    return String.fromCharCode(c);
  }

  private consumeName(): string {
    let result = "";
    for (;;) {
      const c = this.code();
      if (isName(c)) {
        result += String.fromCharCode(c);
        this.advance();
      } else if (this.validEscape()) {
        this.advance();
        result += this.consumeEscape();
      } else {
        return result;
      }
    }
  }

  private consumeNumber(): string {
    let repr = "";
    const take = () => {
      repr += String.fromCharCode(this.code());
      this.advance();
    };
    if (this.code() === 0x2b || this.code() === 0x2d) take();
    while (isDigit(this.code())) take();
    if (this.code() === 0x2e && isDigit(this.code(1))) {
      take();
      while (isDigit(this.code())) take();
    }
    const e = this.code();
    if (e === 0x45 || e === 0x65) {
      const next = this.code(1);
      if (isDigit(next) || ((next === 0x2b || next === 0x2d) && isDigit(this.code(2)))) {
        take();
        if (!isDigit(this.code())) take();
        while (isDigit(this.code())) take();
      }
    }
    return repr;
  }

  private consumeNumeric(line: number, column: number): Token {
    const repr = this.consumeNumber();
    if (this.startsIdent()) {
      const unit = this.consumeName();
      return { type: "dimension", value: repr + unit, repr, unit, line, column };
    }
    if (this.code() === 0x25) {
      this.advance();
      return { type: "percentage", value: repr + "%", repr, line, column };
    }
    return { type: "number", value: repr, repr, line, column };
  }

  private consumeString(quote: number, line: number, column: number): Token {
    this.advance();
    let value = "";
    for (;;) {
      const c = this.code();
      if (c === quote) {
        this.advance();
        return { type: "string", value, line, column };
      }
      if (c === EOF) {
        this.issue("A string is missing its closing quote.", line, column);
        return { type: "string", value, line, column };
      }
      if (isNewline(c)) {
        this.issue("A string runs onto a new line; close it on the line it starts.", line, column);
        return { type: "bad-string", value, line, column };
      }
      if (c === 0x5c) {
        const next = this.code(1);
        if (next === EOF) {
          this.advance();
        } else if (isNewline(next)) {
          this.advance(2);
        } else {
          this.advance();
          value += this.consumeEscape();
        }
        continue;
      }
      value += String.fromCharCode(c);
      this.advance();
    }
  }

  private consumeBadUrlRemnants() {
    for (;;) {
      const c = this.code();
      if (c === EOF) return;
      if (c === 0x29) {
        this.advance();
        return;
      }
      if (this.validEscape()) {
        this.advance();
        this.consumeEscape();
      } else {
        this.advance();
      }
    }
  }

  private consumeUrl(line: number, column: number): Token {
    let value = "";
    while (isWhitespace(this.code())) this.advance();
    for (;;) {
      const c = this.code();
      if (c === 0x29) {
        this.advance();
        return { type: "url", value, line, column };
      }
      if (c === EOF) return { type: "url", value, line, column };
      if (isWhitespace(c)) {
        while (isWhitespace(this.code())) this.advance();
        if (this.code() === 0x29 || this.code() === EOF) {
          if (this.code() === 0x29) this.advance();
          return { type: "url", value, line, column };
        }
        this.consumeBadUrlRemnants();
        return { type: "bad-url", value, line, column };
      }
      if (c === 0x22 || c === 0x27 || c === 0x28 || isNonPrintable(c)) {
        this.consumeBadUrlRemnants();
        return { type: "bad-url", value, line, column };
      }
      if (c === 0x5c) {
        if (this.validEscape()) {
          this.advance();
          value += this.consumeEscape();
        } else {
          this.consumeBadUrlRemnants();
          return { type: "bad-url", value, line, column };
        }
        continue;
      }
      value += String.fromCharCode(c);
      this.advance();
    }
  }

  private consumeIdentLike(line: number, column: number): Token {
    const name = this.consumeName();
    if (name.toLowerCase() === "url" && this.code() === 0x28) {
      this.advance();
      while (isWhitespace(this.code()) && isWhitespace(this.code(1))) this.advance();
      const next = isWhitespace(this.code()) ? this.code(1) : this.code();
      if (next === 0x22 || next === 0x27) return { type: "function", value: name, line, column };
      return this.consumeUrl(line, column);
    }
    if (this.code() === 0x28) {
      this.advance();
      return { type: "function", value: name, line, column };
    }
    return { type: "ident", value: name, line, column };
  }

  tokenize(): Token[] {
    const tokens: Token[] = [];
    for (;;) {
      // comments
      while (this.code() === 0x2f && this.code(1) === 0x2a) {
        const line = this.line;
        const column = this.column;
        this.advance(2);
        for (;;) {
          if (this.code() === EOF) {
            this.issue("A comment is missing its closing */.", line, column);
            break;
          }
          if (this.code() === 0x2a && this.code(1) === 0x2f) {
            this.advance(2);
            break;
          }
          this.advance();
        }
      }

      const c = this.code();
      const line = this.line;
      const column = this.column;
      if (c === EOF) return tokens;

      if (isWhitespace(c)) {
        while (isWhitespace(this.code())) this.advance();
        tokens.push({ type: "ws", value: " ", line, column });
        continue;
      }
      if (c === 0x22 || c === 0x27) {
        tokens.push(this.consumeString(c, line, column));
        continue;
      }
      if (c === 0x23) {
        if (isName(this.code(1)) || this.validEscape(1)) {
          this.advance();
          const isId = this.startsIdent();
          tokens.push({ type: "hash", value: this.consumeName(), isId, line, column });
        } else {
          this.advance();
          tokens.push({ type: "delim", value: "#", line, column });
        }
        continue;
      }
      const single: Record<number, TokenType> = {
        0x28: "(",
        0x29: ")",
        0x2c: ",",
        0x3a: ":",
        0x3b: ";",
        0x5b: "[",
        0x5d: "]",
        0x7b: "{",
        0x7d: "}",
      };
      if (single[c]) {
        this.advance();
        tokens.push({ type: single[c], value: String.fromCharCode(c), line, column });
        continue;
      }
      if (c === 0x2b || c === 0x2e) {
        if (this.startsNumber()) {
          tokens.push(this.consumeNumeric(line, column));
        } else {
          this.advance();
          tokens.push({ type: "delim", value: String.fromCharCode(c), line, column });
        }
        continue;
      }
      if (c === 0x2d) {
        if (this.startsNumber()) {
          tokens.push(this.consumeNumeric(line, column));
        } else if (this.code(1) === 0x2d && this.code(2) === 0x3e) {
          this.advance(3);
          tokens.push({ type: "cdc", value: "-->", line, column });
        } else if (this.startsIdent()) {
          tokens.push(this.consumeIdentLike(line, column));
        } else {
          this.advance();
          tokens.push({ type: "delim", value: "-", line, column });
        }
        continue;
      }
      if (c === 0x3c) {
        if (this.code(1) === 0x21 && this.code(2) === 0x2d && this.code(3) === 0x2d) {
          this.advance(4);
          tokens.push({ type: "cdo", value: "<!--", line, column });
        } else {
          this.advance();
          tokens.push({ type: "delim", value: "<", line, column });
        }
        continue;
      }
      if (c === 0x40) {
        if (this.startsIdent(1)) {
          this.advance();
          tokens.push({ type: "at", value: this.consumeName(), line, column });
        } else {
          this.advance();
          tokens.push({ type: "delim", value: "@", line, column });
        }
        continue;
      }
      if (c === 0x5c) {
        if (this.validEscape()) {
          tokens.push(this.consumeIdentLike(line, column));
        } else {
          this.advance();
          tokens.push({ type: "delim", value: "\\", line, column });
        }
        continue;
      }
      if (isDigit(c)) {
        tokens.push(this.consumeNumeric(line, column));
        continue;
      }
      if (isNameStart(c)) {
        tokens.push(this.consumeIdentLike(line, column));
        continue;
      }
      // anything else, including surrogate halves of astral characters that
      // are not part of a name, is a delim of one UTF-16 unit; astral
      // characters only matter inside names and strings
      this.advance();
      tokens.push({ type: "delim", value: String.fromCharCode(c), line, column });
    }
  }
}

// ==================== Parser ====================

interface FunctionNode {
  type: "func";
  name: string;
  items: Node[];
  line: number;
  column: number;
}

interface BlockNode {
  type: "block";
  open: "{" | "[" | "(";
  items: Node[];
  line: number;
  column: number;
}

type Node = Token | FunctionNode | BlockNode;

interface AtRule {
  kind: "at";
  name: string;
  prelude: Node[];
  block: Node[] | null;
  line: number;
  column: number;
}

interface QualifiedRule {
  kind: "qualified";
  prelude: Node[];
  block: Node[];
  line: number;
  column: number;
}

type Rule = AtRule | QualifiedRule;

const CLOSER: Record<string, TokenType> = { "{": "}", "[": "]", "(": ")" };

class Parser {
  private index = 0;
  readonly issues: IProfileCssIssue[] = [];

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private next(): Token | undefined {
    return this.tokens[this.index++];
  }

  private consumeComponentValue(depth: number): Node {
    const token = this.next()!;
    if (token.type === "{" || token.type === "[" || token.type === "(") return this.consumeBlock(token, depth + 1);
    if (token.type === "function") return this.consumeFunction(token, depth + 1);
    return token;
  }

  private checkDepth(open: Token, depth: number) {
    if (depth > PROFILE_CSS_MAX_BRACKET_DEPTH) {
      throw new ProfileCssError(
        `Brackets can only nest ${PROFILE_CSS_MAX_BRACKET_DEPTH} deep.`,
        open.line,
        open.column,
      );
    }
  }

  private consumeBlock(open: Token, depth: number): BlockNode {
    this.checkDepth(open, depth);
    const items: Node[] = [];
    const closer = CLOSER[open.type];
    for (;;) {
      const token = this.peek();
      if (!token) {
        this.issues.push({ line: open.line, column: open.column, message: `"${open.type}" is never closed.` });
        break;
      }
      if (token.type === closer) {
        this.next();
        break;
      }
      items.push(this.consumeComponentValue(depth));
    }
    return { type: "block", open: open.type as BlockNode["open"], items, line: open.line, column: open.column };
  }

  private consumeFunction(open: Token, depth: number): FunctionNode {
    this.checkDepth(open, depth);
    const items: Node[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) {
        this.issues.push({ line: open.line, column: open.column, message: `${open.value}( is never closed.` });
        break;
      }
      if (token.type === ")") {
        this.next();
        break;
      }
      items.push(this.consumeComponentValue(depth));
    }
    return { type: "func", name: open.value, items, line: open.line, column: open.column };
  }

  private consumeAtRule(): AtRule {
    const at = this.next()!;
    const prelude: Node[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) {
        return { kind: "at", name: at.value, prelude, block: null, line: at.line, column: at.column };
      }
      if (token.type === ";") {
        this.next();
        return { kind: "at", name: at.value, prelude, block: null, line: at.line, column: at.column };
      }
      if (token.type === "{") {
        this.next();
        const block = this.consumeBlock(token, 1);
        return { kind: "at", name: at.value, prelude, block: block.items, line: at.line, column: at.column };
      }
      prelude.push(this.consumeComponentValue(0));
    }
  }

  private consumeQualifiedRule(): QualifiedRule | null {
    const first = this.peek()!;
    const prelude: Node[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) {
        this.issues.push({
          line: first.line,
          column: first.column,
          message: "This rule has no { … } block.",
        });
        return null;
      }
      if (token.type === "{") {
        this.next();
        const block = this.consumeBlock(token, 1);
        return { kind: "qualified", prelude, block: block.items, line: first.line, column: first.column };
      }
      prelude.push(this.consumeComponentValue(0));
    }
  }

  /** a stylesheet's top-level rules */
  parseRules(): Rule[] {
    const rules: Rule[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) return rules;
      if (token.type === "ws" || token.type === "cdo" || token.type === "cdc") {
        this.next();
        continue;
      }
      // browsers would take a stray semicolon as the start of the next rule's
      // selector and drop that rule, which is rarely what anyone meant
      if (token.type === ";") {
        this.issues.push({ line: token.line, column: token.column, message: "Unexpected semicolon between rules." });
        this.next();
        continue;
      }
      if (token.type === "at") {
        rules.push(this.consumeAtRule());
        continue;
      }
      const rule = this.consumeQualifiedRule();
      if (rule) rules.push(rule);
    }
  }
}

/** parse the contents of a block as a list of rules, as for a grouping at-rule */
function parseRuleList(nodes: Node[]): { rules: Rule[]; issues: IProfileCssIssue[] } {
  // blocks are already parsed into trees, so flatten back to a token stream
  // the parser can walk; functions and blocks are re-expanded
  const tokens: Token[] = [];
  const flatten = (list: Node[]) => {
    for (const node of list) {
      if (node.type === "func") {
        tokens.push({ type: "function", value: node.name, line: node.line, column: node.column });
        flatten(node.items);
        tokens.push({ type: ")", value: ")", line: node.line, column: node.column });
      } else if (node.type === "block") {
        tokens.push({ type: node.open, value: node.open, line: node.line, column: node.column });
        flatten(node.items);
        tokens.push({ type: CLOSER[node.open], value: CLOSER[node.open], line: node.line, column: node.column });
      } else {
        tokens.push(node);
      }
    }
  };
  flatten(nodes);
  const parser = new Parser(tokens);
  return { rules: parser.parseRules(), issues: parser.issues };
}

// ==================== Serialization ====================

function escapeCodePoint(code: number): string {
  return `\\${code.toString(16)} `;
}

/** CSSOM "serialize an identifier" */
function serializeIdent(value: string): string {
  let result = "";
  const first = value.charCodeAt(0);
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 0) {
      result += "\uFFFD";
    } else if ((c >= 0x01 && c <= 0x1f) || c === 0x7f) {
      result += escapeCodePoint(c);
    } else if (i === 0 && isDigit(c)) {
      result += escapeCodePoint(c);
    } else if (i === 1 && isDigit(c) && first === 0x2d) {
      result += escapeCodePoint(c);
    } else if (i === 0 && c === 0x2d && value.length === 1) {
      result += "\\-";
    } else if (c >= 0x80 || c === 0x2d || c === 0x5f || isDigit(c) || isLetter(c)) {
      result += value[i];
    } else {
      result += "\\" + value[i];
    }
  }
  return result;
}

/** a hash token's name may start with a digit, unlike an identifier */
function serializeName(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if ((c >= 0x01 && c <= 0x1f) || c === 0x7f) result += escapeCodePoint(c);
    else if (isName(c)) result += value[i];
    else result += "\\" + value[i];
  }
  return result;
}

function serializeString(value: string): string {
  let result = '"';
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c === 0) result += "\uFFFD";
    else if ((c >= 0x01 && c <= 0x1f) || c === 0x7f) result += escapeCodePoint(c);
    else if (c === 0x22 || c === 0x5c) result += "\\" + value[i];
    // never let "</style>" appear in the output, whatever inserts it
    else if (c === 0x3c) result += escapeCodePoint(c);
    else result += value[i];
  }
  return result + '"';
}

function serializeUnit(unit: string): string {
  // a unit that reads as an exponent would merge into the number: 1e3
  if (/^[eE](?:[+-]?\d|$)/.test(unit)) return escapeCodePoint(unit.charCodeAt(0)) + serializeName(unit.slice(1));
  return serializeIdent(unit);
}

type SerializedKind =
  | "ident"
  | "function"
  | "at"
  | "hash"
  | "dimension"
  | "number"
  | "percentage"
  | "delim#"
  | "delim-"
  | "delim@"
  | "delim."
  | "delim+"
  | "delim/"
  | "delim*"
  | "delim%"
  | "("
  | "cdc"
  | "other";

function firstKind(node: Node): SerializedKind {
  if (node.type === "func") return "function";
  if (node.type === "block") return node.open === "(" ? "(" : "other";
  return tokenKind(node);
}

function lastKind(node: Node): SerializedKind {
  if (node.type === "func" || node.type === "block") return "other";
  return tokenKind(node);
}

function tokenKind(token: Token): SerializedKind {
  switch (token.type) {
    case "ident":
    case "function":
    case "at":
    case "hash":
    case "dimension":
    case "number":
    case "percentage":
    case "cdc":
      return token.type;
    case "(":
      return "(";
    case "delim":
      if (["#", "-", "@", ".", "+", "/", "*", "%"].includes(token.value))
        return `delim${token.value}` as SerializedKind;
      return "other";
    default:
      return "other";
  }
}

const IDENT_LIKE_FOLLOWERS: SerializedKind[] = [
  "ident",
  "function",
  "delim-",
  "number",
  "percentage",
  "dimension",
  "cdc",
];

/** CSS Syntax §9: pairs that would tokenize differently written next to each other */
function needsComment(a: SerializedKind, b: SerializedKind): boolean {
  switch (a) {
    case "ident":
      return IDENT_LIKE_FOLLOWERS.includes(b) || b === "(";
    case "at":
    case "hash":
    case "dimension":
      return IDENT_LIKE_FOLLOWERS.includes(b);
    case "delim#":
    case "delim-":
      return IDENT_LIKE_FOLLOWERS.includes(b) && b !== "cdc";
    case "number":
      return ["ident", "function", "number", "percentage", "dimension", "delim%"].includes(b);
    case "delim@":
      return ["ident", "function", "delim-"].includes(b);
    case "delim.":
    case "delim+":
      return ["number", "percentage", "dimension"].includes(b);
    case "delim/":
      return b === "delim*";
    default:
      return false;
  }
}

function serializeToken(token: Token): string {
  switch (token.type) {
    case "ws":
      return " ";
    case "ident":
      return serializeIdent(token.value);
    case "function":
      return serializeIdent(token.value) + "(";
    case "at":
      return "@" + serializeIdent(token.value);
    case "hash":
      return "#" + (token.isId ? serializeIdent(token.value) : serializeName(token.value));
    case "string":
      return serializeString(token.value);
    case "number":
      return token.repr!;
    case "percentage":
      return token.repr! + "%";
    case "dimension":
      return token.repr! + serializeUnit(token.unit!);
    case "delim":
      return token.value === "\\" ? "\\\n" : token.value;
    default:
      // punctuation; bad strings, urls, cdo/cdc are never emitted
      return token.value;
  }
}

function serializeNodes(nodes: Node[]): string {
  let result = "";
  let previous: Node | null = null;
  for (const node of nodes) {
    if (previous && needsComment(lastKind(previous), firstKind(node))) result += "/**/";
    if (node.type === "func") {
      result += serializeIdent(node.name) + "(" + serializeNodes(node.items) + ")";
    } else if (node.type === "block") {
      result += node.open + serializeNodes(node.items) + CLOSER[node.open];
    } else {
      result += serializeToken(node);
    }
    previous = node;
  }
  return result;
}

// ==================== Validation ====================

function positionOf(nodes: Node[], fallback: { line: number; column: number }) {
  const first = nodes.find((node) => node.type !== "ws");
  return first ? { line: first.line, column: first.column } : fallback;
}

function trimWhitespace(nodes: Node[]): Node[] {
  let start = 0;
  let end = nodes.length;
  while (start < end && nodes[start].type === "ws") start++;
  while (end > start && nodes[end - 1].type === "ws") end--;
  return nodes.slice(start, end);
}

/** split on top-level commas */
function splitCommas(nodes: Node[]): Node[][] {
  const parts: Node[][] = [[]];
  for (const node of nodes) {
    if (node.type === ",") parts.push([]);
    else parts[parts.length - 1].push(node);
  }
  return parts;
}

function fail(node: { line: number; column: number }, message: string): never {
  throw new ProfileCssError(message, node.line, node.column);
}

/** tokens that are never acceptable anywhere in profile CSS */
function rejectDangerousToken(token: Token) {
  switch (token.type) {
    case "url":
    case "bad-url":
      fail(token, "url() is not allowed. Use the images uploaded to your profile, through var(--profile-*-image).");
    case "bad-string":
      fail(token, "This string is broken across lines.");
    case "at":
      fail(token, `@${token.value} can't be used here.`);
    case "cdo":
    case "cdc":
      fail(token, "HTML comment markers can't be used in CSS.");
    case "{":
    case "}":
    case "[":
    case "]":
    case "(":
    case ")":
      fail(token, `"${token.type}" doesn't have a matching bracket.`);
    case ";":
      fail(token, "Unexpected semicolon.");
    case "delim":
      if (token.value === "\\") fail(token, "A backslash has to escape something.");
      return;
    default:
      return;
  }
}

function functionNameOf(name: string): string {
  return name.toLowerCase();
}

function checkFunction(node: FunctionNode, allowed: Set<string>) {
  const name = functionNameOf(node.name);
  if (name === "url" || name === "src") {
    fail(node, "url() is not allowed. Use the images uploaded to your profile, through var(--profile-*-image).");
  }
  if (!allowed.has(name)) fail(node, `${node.name}() isn't supported in profile CSS.`);
}

// "!" only belongs in a trailing !important, which is taken off before this runs
const VALUE_DELIMS = new Set(["/", "*", "+", "-"]);

/**
 * @param namingStrings the property's strings name things (fonts, grid areas)
 *   rather than being drawn, so they may hold letters
 */
function validateValue(nodes: Node[], namingStrings: boolean) {
  for (const node of nodes) {
    if (node.type === "func") {
      checkFunction(node, VALUE_FUNCTIONS);
      validateValue(node.items, namingStrings);
      continue;
    }
    if (node.type === "block") {
      if (node.open === "{") fail(node, "A { … } block can't be part of a value.");
      validateValue(node.items, namingStrings);
      continue;
    }
    if (node.type === ":") fail(node, "Unexpected colon; is a semicolon missing before this?");
    rejectDangerousToken(node);
    if (node.type === "delim" && !VALUE_DELIMS.has(node.value)) {
      fail(node, `"${node.value}" can't be used in a value.`);
    }
    if (node.type === "string") {
      if (node.value.length > PROFILE_CSS_MAX_STRING_LENGTH) {
        fail(node, `Strings can be at most ${PROFILE_CSS_MAX_STRING_LENGTH} characters.`);
      }
      if (!namingStrings && LETTER_OR_DIGIT.test(node.value)) {
        fail(
          node,
          "Strings in profile CSS can hold emoji and symbols, but not letters or numbers. Text on your profile comes from your name, bio and badges.",
        );
      }
    }
  }
}

/** the prelude of `@media`, `@supports` or `@container` */
function validatePrelude(nodes: Node[]) {
  for (const node of nodes) {
    if (node.type === "func") {
      const name = functionNameOf(node.name);
      if (name === "selector") {
        validateSelectorTokens(node.items, true);
        continue;
      }
      if (!PRELUDE_FUNCTIONS.has(name) && !VALUE_FUNCTIONS.has(name)) {
        checkFunction(node, PRELUDE_FUNCTIONS);
      }
      validatePrelude(node.items);
      continue;
    }
    if (node.type === "block") {
      if (node.open === "{") fail(node, "A { … } block can't be part of a condition.");
      validatePrelude(node.items);
      continue;
    }
    if (node.type === ":" || node.type === ",") continue;
    if (node.type === "string") fail(node, "Strings can't be used in this condition.");
    rejectDangerousToken(node);
  }
}

/** checks selector tokens without any knowledge of whether the selector itself is valid CSS */
function validateSelectorTokens(nodes: Node[], insideFunction = false) {
  let previousColons = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type === ":") {
      previousColons++;
      continue;
    }
    const afterColon = previousColons > 0;
    previousColons = 0;

    if (node.type === "func") {
      const name = functionNameOf(node.name);
      if (!afterColon) fail(node, `${node.name}() can't be used in a selector.`);
      if (BLOCKED_PSEUDOS.has(name)) fail(node, `:${node.name}() can't be used in profile CSS.`);
      if (!SELECTOR_FUNCTIONS.has(name)) fail(node, `:${node.name}() isn't supported in profile CSS.`);
      validateSelectorTokens(node.items, true);
      continue;
    }
    if (node.type === "block") {
      if (node.open !== "[") fail(node, `"${node.open}" can't be used in a selector.`);
      for (const item of node.items) {
        if (item.type === "func" || item.type === "block") fail(item, "Unexpected bracket in an attribute selector.");
        rejectDangerousToken(item);
      }
      continue;
    }
    if (node.type === "ident" && afterColon) {
      if (BLOCKED_PSEUDOS.has(node.value.toLowerCase())) {
        fail(node, `:${node.value} can't be used in profile CSS. Style .profile instead.`);
      }
      continue;
    }
    if (node.type === "delim") {
      if (node.value === "&") fail(node, "Nested CSS (&) isn't supported. Write each selector in full.");
      if (node.value === "|") fail(node, "Namespaces can't be used in profile CSS.");
      if (![".", "*", ">", "+", "~"].includes(node.value)) fail(node, `"${node.value}" can't be used in a selector.`);
      continue;
    }
    if (node.type === "string") {
      fail(node, 'Strings only belong inside attribute selectors, like [data-surface="card"].');
    }
    if (node.type === "number" || node.type === "dimension" || node.type === "percentage") {
      if (!insideFunction) fail(node, "Numbers can't be used in a selector here.");
      continue;
    }
    if (node.type === ",") {
      if (!insideFunction) fail(node, "Unexpected comma.");
      continue;
    }
    rejectDangerousToken(node);
  }
}

function validateSelector(nodes: Node[], fallback: { line: number; column: number }): Node[] {
  const selector = trimWhitespace(nodes);
  if (selector.length === 0) fail(fallback, "A selector is empty. Is there a stray comma?");
  const first = selector[0];
  if (first.type === "delim" && (first.value === "+" || first.value === "~")) {
    fail(first, `A selector can't start with "${first.value}"; it would reach outside your profile.`);
  }
  validateSelectorTokens(selector);
  return selector;
}

interface CompileContext {
  scopeSelector: string;
  keyframesPrefix: string;
  keyframes: Set<string>;
  allowAnimations: boolean;
  lenient: boolean;
  issues: IProfileCssIssue[];
  ruleCount: number;
}

function record(context: CompileContext, error: unknown) {
  if (error instanceof ProfileCssError) {
    context.issues.push({ line: error.line, column: error.column, message: error.message });
    return;
  }
  throw error;
}

/** rename references to this stylesheet's own keyframes, quoted or not */
function renameKeyframes(nodes: Node[], context: CompileContext): Node[] {
  return nodes.map((node): Node => {
    if ((node.type === "ident" || node.type === "string") && context.keyframes.has(node.value)) {
      return { ...node, type: "ident", value: context.keyframesPrefix + node.value };
    }
    if (node.type === "func") return { ...node, items: renameKeyframes(node.items, context) };
    return node;
  });
}

const ANIMATION_NAME_PROPERTY = /^(?:-webkit-)?animation(?:-name)?$/;

/** the declarations of a style or keyframe rule, serialized */
function compileDeclarations(nodes: Node[], context: CompileContext): string[] {
  const declarations: Node[][] = [[]];
  for (const node of nodes) {
    if (node.type === ";") declarations.push([]);
    else declarations[declarations.length - 1].push(node);
  }

  const output: string[] = [];
  for (const raw of declarations) {
    const declaration = trimWhitespace(raw);
    if (declaration.length === 0) continue;
    try {
      output.push(...compileDeclaration(declaration, context));
    } catch (error) {
      record(context, error);
    }
  }
  return output;
}

function compileDeclaration(declaration: Node[], context: CompileContext): string[] {
  const name = declaration[0];
  if (name.type === "at") fail(name, `@${name.value} can't be used inside a rule.`);
  if (declaration.some((node) => node.type === "block" && node.open === "{")) {
    fail(name, "Nested CSS rules aren't supported. Write each selector in full at the top level.");
  }
  if (name.type !== "ident") fail(name, "Expected a property name.");

  let index = 1;
  while (declaration[index]?.type === "ws") index++;
  if (declaration[index]?.type !== ":") fail(name, `"${name.value}" needs a colon and a value.`);
  let value = declaration.slice(index + 1);

  const property = name.value.toLowerCase();
  const custom = name.value.startsWith("--");

  // !important, possibly with whitespace around the !
  let important = false;
  const trimmed = trimWhitespace(value);
  const last = trimmed[trimmed.length - 1];
  if (last?.type === "ident" && last.value.toLowerCase() === "important") {
    let bang = trimmed.length - 2;
    while (bang >= 0 && trimmed[bang].type === "ws") bang--;
    if (bang >= 0 && trimmed[bang].type === "delim" && (trimmed[bang] as Token).value === "!") {
      important = true;
      value = trimmed.slice(0, bang);
    }
  }
  value = trimWhitespace(value);

  if (!custom && value.length === 0) fail(name, `"${name.value}" has no value.`);
  if (value.some((node) => node.type === "delim" && node.value === "!")) {
    fail(name, `Unexpected "!" in "${name.value}"; only !important goes at the end.`);
  }
  if (!custom && BLOCKED_PROPERTIES.has(property)) fail(name, `"${name.value}" can't be used in profile CSS.`);
  if (!custom && property.startsWith("-") && BLOCKED_PROPERTIES.has(property.replace(/^-[a-z]+-/, ""))) {
    fail(name, `"${name.value}" can't be used in profile CSS.`);
  }
  // renamed first: a quoted keyframes name becomes a scoped identifier rather
  // than a string the text rule below would refuse
  if (custom || ANIMATION_NAME_PROPERTY.test(property)) {
    value = renameKeyframes(value, context);
  }
  // a custom property's strings can be substituted anywhere, content included
  validateValue(value, !custom && NAMING_STRING_PROPERTIES.has(property));

  if (!context.allowAnimations && !custom && ANIMATION_PROPERTY_PATTERN.test(property)) return [];

  const serializedName = custom ? "--" + serializeName(name.value.slice(2)) : serializeIdent(name.value);
  return [`${serializedName}: ${serializeNodes(value)}${important ? " !important" : ""}`];
}

function compileStyleRule(rule: QualifiedRule, context: CompileContext): string | null {
  const selectors = splitCommas(rule.prelude);
  if (selectors.length > PROFILE_CSS_MAX_SELECTORS_PER_RULE) {
    fail(rule, `A rule can list at most ${PROFILE_CSS_MAX_SELECTORS_PER_RULE} selectors.`);
  }
  const scoped = selectors.map((selector) => {
    const valid = validateSelector(selector, positionOf(selector, rule));
    return `${context.scopeSelector} ${serializeNodes(valid)}`;
  });
  const declarations = compileDeclarations(rule.block, context);
  if (declarations.length === 0) return null;
  return `${scoped.join(", ")} { ${declarations.join("; ")}; }`;
}

function compileKeyframes(rule: AtRule, context: CompileContext): string | null {
  const prelude = trimWhitespace(rule.prelude);
  const nameToken = prelude[0];
  if (
    prelude.length !== 1 ||
    !nameToken ||
    (nameToken.type !== "ident" && nameToken.type !== "string") ||
    !(nameToken as Token).value
  ) {
    fail(rule, "@keyframes needs a single name, like @keyframes glow { … }.");
  }
  const name = (nameToken as Token).value;
  if (RESERVED_KEYFRAMES_NAMES.has(name.toLowerCase())) fail(nameToken, `"${name}" can't be used as a keyframes name.`);
  if (!rule.block) fail(rule, "@keyframes needs a { … } block.");
  if (!context.allowAnimations) return null;

  const parsed = parseRuleList(rule.block);
  parsed.issues.forEach((issue) => context.issues.push(issue));
  const frames: string[] = [];
  for (const frame of parsed.rules) {
    try {
      if (frame.kind !== "qualified") fail(frame, `@${frame.name} can't be used inside @keyframes.`);
      const offsets = splitCommas(frame.prelude).map((offset) => {
        const trimmed = trimWhitespace(offset);
        const token = trimmed[0] as Token | undefined;
        const valid =
          trimmed.length === 1 &&
          token &&
          ((token.type === "ident" && ["from", "to"].includes(token.value.toLowerCase())) ||
            (token.type === "percentage" && Number(token.repr) >= 0 && Number(token.repr) <= 100));
        if (!valid) fail(token ?? frame, "Keyframes are named from, to, or a percentage from 0% to 100%.");
        return serializeToken(token!);
      });
      const declarations = compileDeclarations(frame.block, context);
      frames.push(`${offsets.join(", ")} { ${declarations.join("; ")}${declarations.length ? ";" : ""} }`);
    } catch (error) {
      record(context, error);
    }
  }
  return `@keyframes ${serializeIdent(context.keyframesPrefix + name)} { ${frames.join(" ")} }`;
}

function compileRules(rules: Rule[], context: CompileContext, depth: number): string[] {
  const output: string[] = [];
  for (const rule of rules) {
    if (context.issues.length >= MAX_REPORTED_ISSUES && !context.lenient) break;
    context.ruleCount++;
    try {
      if (context.ruleCount > PROFILE_CSS_MAX_RULES) {
        fail(rule, `Profile CSS can have at most ${PROFILE_CSS_MAX_RULES} rules.`);
      }
      const compiled =
        rule.kind === "qualified" ? compileStyleRule(rule, context) : compileAtRule(rule, context, depth);
      if (compiled) output.push(compiled);
    } catch (error) {
      record(context, error);
      if (context.ruleCount > PROFILE_CSS_MAX_RULES) break;
    }
  }
  return output;
}

function compileAtRule(rule: AtRule, context: CompileContext, depth: number): string | null {
  const name = rule.name.toLowerCase();
  if (name === "keyframes") {
    if (depth > 0) fail(rule, "Put @keyframes at the top level, not inside another rule.");
    return compileKeyframes(rule, context);
  }
  if (!GROUPING_AT_RULES.has(name)) {
    if (name === "import") fail(rule, "@import is not allowed; profile CSS can't load other files.");
    if (name === "font-face") fail(rule, "@font-face is not allowed; profile CSS can't load fonts.");
    fail(rule, `@${rule.name} isn't supported in profile CSS.`);
  }
  if (!rule.block) fail(rule, `@${rule.name} needs a { … } block.`);
  if (depth + 1 > PROFILE_CSS_MAX_NESTING) {
    fail(rule, `At-rules can only nest ${PROFILE_CSS_MAX_NESTING} deep.`);
  }
  if (name === "starting-style") {
    if (trimWhitespace(rule.prelude).length > 0) fail(rule, "@starting-style takes no condition.");
    if (!context.allowAnimations) return null;
  } else if (trimWhitespace(rule.prelude).length === 0) {
    fail(rule, `@${rule.name} needs a condition.`);
  }
  validatePrelude(rule.prelude);

  const parsed = parseRuleList(rule.block);
  parsed.issues.forEach((issue) => context.issues.push(issue));
  const inner = compileRules(parsed.rules, context, depth + 1);
  if (inner.length === 0) return null;
  const prelude = trimWhitespace(rule.prelude);
  return `@${name}${prelude.length ? " " + serializeNodes(prelude) : ""} { ${inner.join(" ")} }`;
}

/** collect the names of top-level keyframes first, so references before a definition are renamed too */
function collectKeyframes(rules: Rule[]): Set<string> {
  const names = new Set<string>();
  for (const rule of rules) {
    if (rule.kind !== "at" || rule.name.toLowerCase() !== "keyframes") continue;
    const prelude = trimWhitespace(rule.prelude);
    const token = prelude[0];
    if (prelude.length === 1 && token && (token.type === "ident" || token.type === "string")) {
      if (!RESERVED_KEYFRAMES_NAMES.has(token.value.toLowerCase())) names.add(token.value);
    }
  }
  return names;
}

function sortIssues(issues: IProfileCssIssue[]): IProfileCssIssue[] {
  const seen = new Set<string>();
  return issues
    .filter((issue) => {
      const key = `${issue.line}:${issue.column}:${issue.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.line - b.line || a.column - b.column)
    .slice(0, MAX_REPORTED_ISSUES);
}

/**
 * Check profile CSS and return it scoped to one profile element.
 *
 * In strict mode (the default) any problem fails the whole stylesheet and
 * `css` is null. In lenient mode the offending rules and declarations are
 * dropped and the rest kept; either way every issue found is reported.
 */
export function compileProfileCss(source: string, options: IProfileCssCompileOptions): IProfileCssResult {
  const scopeSelector = profileCssScopeSelector(options.scope);
  const keyframesPrefix = profileCssKeyframesPrefix(options.scope);
  const maxBytes = Math.min(options.maxBytes ?? PROFILE_CSS_HARD_MAX_BYTES, PROFILE_CSS_HARD_MAX_BYTES);

  if (typeof source !== "string") {
    return { css: null, issues: [{ line: 1, column: 1, message: "Profile CSS must be text." }] };
  }
  const bytes = profileCssByteLength(source);
  if (bytes > maxBytes) {
    return {
      css: null,
      issues: [
        {
          line: 1,
          column: 1,
          message: `Profile CSS can be at most ${maxBytes.toLocaleString("en")} bytes; this is ${bytes.toLocaleString("en")}.`,
        },
      ],
    };
  }

  const tokenizer = new Tokenizer(source);
  const tokens = tokenizer.tokenize();
  const parser = new Parser(tokens);
  let rules: Rule[];
  try {
    rules = parser.parseRules();
  } catch (error) {
    if (!(error instanceof ProfileCssError)) throw error;
    return { css: null, issues: [{ line: error.line, column: error.column, message: error.message }] };
  }

  const context: CompileContext = {
    scopeSelector,
    keyframesPrefix,
    keyframes: collectKeyframes(rules),
    allowAnimations: options.allowAnimations !== false,
    lenient: !!options.lenient,
    issues: [...tokenizer.issues, ...parser.issues],
    ruleCount: 0,
  };

  const output = compileRules(rules, context, 0);
  const issues = sortIssues(context.issues);
  if (!context.lenient && issues.length > 0) return { css: null, issues };
  return { css: output.length > 0 ? output.join("\n") : null, issues };
}

/** Problems that would stop this CSS being saved, or an empty list when it is fine. */
export function validateProfileCss(source: string, options: { maxBytes?: number } = {}): IProfileCssIssue[] {
  return compileProfileCss(source, { scope: "validate", maxBytes: options.maxBytes }).issues;
}
