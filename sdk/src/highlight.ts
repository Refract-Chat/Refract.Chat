import hljs from "highlight.js/lib/core";
import type { Emitter, LanguageFn } from "highlight.js";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import elixir from "highlight.js/lib/languages/elixir";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import haskell from "highlight.js/lib/languages/haskell";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import objectivec from "highlight.js/lib/languages/objectivec";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import protobuf from "highlight.js/lib/languages/protobuf";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scala from "highlight.js/lib/languages/scala";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

import { findCodeLanguage } from "./codeLanguages.js";

/**
 * Syntax highlighting for fenced code blocks, as plain tokens rather than HTML,
 * so the web app renders them as React text and the phone as nested Text: no
 * markup from a message is ever parsed by either. Each client gives every kind
 * its colour.
 *
 * Its own entry point (`@refract-chat/sdk/highlight`), so the grammars load only
 * where code is shown; the web app imports it on demand.
 */

/** what a run of code is, by the colour it gets */
export type CodeTokenKind =
  | "keyword"
  | "builtin"
  | "type"
  | "function"
  | "variable"
  | "constant"
  | "number"
  | "string"
  | "regexp"
  | "comment"
  | "meta"
  | "tag"
  | "attribute"
  | "operator"
  | "punctuation"
  | "heading"
  | "emphasis"
  | "strong"
  | "link"
  | "addition"
  | "deletion";

/** a run of the code's text; `kind` is null for text that takes the block's ordinary colour */
export interface CodeToken {
  text: string;
  kind: CodeTokenKind | null;
}

/**
 * Past this length a block is shown uncoloured: highlighting is a regular
 * expression pass over all of it, and a message can't be that long anyway
 * unless it is pasted code nobody reads in a chat bubble.
 */
export const MAX_HIGHLIGHTED_CODE_LENGTH = 20_000;

const GRAMMARS: Record<string, LanguageFn> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  dart,
  diff,
  dockerfile,
  elixir,
  go,
  graphql,
  haskell,
  ini,
  java,
  javascript,
  json,
  kotlin,
  less,
  lua,
  makefile,
  markdown,
  nginx,
  objectivec,
  perl,
  php,
  powershell,
  protobuf,
  python,
  r,
  ruby,
  rust,
  scala,
  scss,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};

/**
 * highlight.js's scope names, by the kind they are shown as. A scope that only
 * groups others (a whole class or function declaration, its parameters) is
 * null, so its plain text keeps the ordinary colour. A name not listed falls
 * back to its first part ("title.function.invoke" to "title.function" to "title").
 */
const SCOPE_KINDS = new Map<string, CodeTokenKind | null>(
  Object.entries({
    keyword: "keyword",
    "template-tag": "keyword",
    "variable.language": "keyword",
    doctag: "keyword",
    built_in: "builtin",
    type: "type",
    class: null,
    "title.class": "type",
    "title.class.inherited": "type",
    title: "function",
    function: null,
    params: null,
    variable: "variable",
    "template-variable": "variable",
    subst: "variable",
    "variable.constant": "constant",
    literal: "constant",
    symbol: "constant",
    bullet: "constant",
    "char.escape": "constant",
    formula: "constant",
    number: "number",
    string: "string",
    code: "string",
    regexp: "regexp",
    comment: "comment",
    quote: "comment",
    meta: "meta",
    tag: "tag",
    name: "tag",
    "selector-tag": "tag",
    attr: "attribute",
    attribute: "attribute",
    property: "attribute",
    "selector-id": "attribute",
    "selector-class": "attribute",
    "selector-attr": "attribute",
    "selector-pseudo": "attribute",
    operator: "operator",
    punctuation: "punctuation",
    section: "heading",
    emphasis: "emphasis",
    strong: "strong",
    link: "link",
    addition: "addition",
    deletion: "deletion",
  } satisfies Record<string, CodeTokenKind | null>),
);

/** a scope's kind; undefined for one this app doesn't know, which leaves the surrounding colour */
function scopeKind(scope: string): CodeTokenKind | null | undefined {
  for (let name = scope; ; name = name.slice(0, name.lastIndexOf("."))) {
    if (SCOPE_KINDS.has(name)) return SCOPE_KINDS.get(name);
    if (!name.includes(".")) return undefined;
  }
}

/** Collects highlight.js's output as tokens, coloured by the innermost scope that has a colour. */
class TokenEmitter implements Emitter {
  readonly tokens: CodeToken[] = [];
  private readonly scopes: (CodeTokenKind | null | undefined)[] = [];

  // highlight.js passes its options; nothing in them is needed here
  constructor(_options?: unknown) {}

  private current(): CodeTokenKind | null {
    for (let index = this.scopes.length - 1; index >= 0; index--) {
      const kind = this.scopes[index];
      if (kind !== undefined) return kind;
    }
    return null;
  }

  private push(text: string, kind: CodeTokenKind | null) {
    if (!text) return;
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.kind === kind) last.text += text;
    else this.tokens.push({ text, kind });
  }

  addText(text: string) {
    this.push(text, this.current());
  }

  startScope(name: string) {
    this.scopes.push(scopeKind(name));
  }

  endScope() {
    this.scopes.pop();
  }

  // a mode's own scope still arrives by these older names (highlight.js 11 calls both)
  openNode(name: string) {
    this.startScope(name);
  }

  closeNode() {
    this.endScope();
  }

  /** another language inside this one (a script in HTML): its own colours, the surrounding one where it has none */
  __addSublanguage(emitter: Emitter, _name: string) {
    const outer = this.current();
    for (const token of (emitter as TokenEmitter).tokens) this.push(token.text, token.kind ?? outer);
  }

  finalize() {}

  toHTML() {
    return "";
  }
}

const engine = hljs.newInstance();
for (const [name, grammar] of Object.entries(GRAMMARS)) engine.registerLanguage(name, grammar);
engine.configure({ __emitter: TokenEmitter });

/**
 * The code's tokens, in order, their text together being exactly `code`; null
 * when its language isn't one this app colours (or none was named), or the
 * block is too long to colour.
 */
export function highlightCode(code: string, language: string | null | undefined): CodeToken[] | null {
  const known = findCodeLanguage(language);
  if (!known || !code || code.length > MAX_HIGHLIGHTED_CODE_LENGTH) return null;
  try {
    const result = engine.highlight(code, { language: known.id, ignoreIllegals: true });
    return (result._emitter as TokenEmitter).tokens;
  } catch {
    // a grammar that trips over its input leaves the block plain rather than breaking the message
    return null;
  }
}
