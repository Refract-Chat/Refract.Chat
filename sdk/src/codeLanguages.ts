/**
 * The languages a fenced code block can be coloured as, shared by the composer's
 * picker and both clients' message views. A block names its language on its
 * opening fence (```ts); any of a language's names will do, and what the picker
 * writes is its `id`.
 *
 * Kept free of the highlighter itself, which lives behind
 * `@refract-chat/sdk/highlight` so that listing languages loads none of it.
 */
export interface ICodeLanguage {
  /** written on the fence by the composer, and the highlighter's own name for it */
  id: string;
  label: string;
  /** other names a fence may use, lowercase */
  aliases: readonly string[];
}

export const CODE_LANGUAGES: readonly ICodeLanguage[] = [
  { id: "bash", label: "Bash", aliases: ["sh", "shell", "zsh", "console"] },
  { id: "c", label: "C", aliases: ["h"] },
  { id: "cpp", label: "C++", aliases: ["c++", "cc", "cxx", "hpp", "hh"] },
  { id: "csharp", label: "C#", aliases: ["cs", "c#"] },
  { id: "css", label: "CSS", aliases: [] },
  { id: "dart", label: "Dart", aliases: [] },
  { id: "diff", label: "Diff", aliases: ["patch"] },
  { id: "dockerfile", label: "Dockerfile", aliases: ["docker"] },
  { id: "elixir", label: "Elixir", aliases: ["ex", "exs"] },
  { id: "go", label: "Go", aliases: ["golang"] },
  { id: "graphql", label: "GraphQL", aliases: ["gql"] },
  { id: "haskell", label: "Haskell", aliases: ["hs"] },
  { id: "xml", label: "HTML / XML", aliases: ["html", "xhtml", "svg", "plist", "rss"] },
  { id: "ini", label: "INI / TOML", aliases: ["toml", "conf", "cfg"] },
  { id: "java", label: "Java", aliases: [] },
  { id: "javascript", label: "JavaScript", aliases: ["js", "jsx", "mjs", "cjs"] },
  { id: "json", label: "JSON", aliases: ["jsonc", "json5"] },
  { id: "kotlin", label: "Kotlin", aliases: ["kt", "kts"] },
  { id: "less", label: "Less", aliases: [] },
  { id: "lua", label: "Lua", aliases: ["luau"] },
  { id: "makefile", label: "Makefile", aliases: ["make", "mk"] },
  { id: "markdown", label: "Markdown", aliases: ["md"] },
  { id: "nginx", label: "Nginx", aliases: ["nginxconf"] },
  { id: "objectivec", label: "Objective-C", aliases: ["objc", "mm"] },
  { id: "perl", label: "Perl", aliases: ["pl", "pm"] },
  { id: "php", label: "PHP", aliases: [] },
  { id: "powershell", label: "PowerShell", aliases: ["ps", "ps1", "pwsh"] },
  { id: "protobuf", label: "Protocol Buffers", aliases: ["proto"] },
  { id: "python", label: "Python", aliases: ["py", "gyp", "pyw"] },
  { id: "r", label: "R", aliases: [] },
  { id: "ruby", label: "Ruby", aliases: ["rb", "gemspec"] },
  { id: "rust", label: "Rust", aliases: ["rs"] },
  { id: "scala", label: "Scala", aliases: ["sc"] },
  { id: "scss", label: "SCSS", aliases: [] },
  { id: "sql", label: "SQL", aliases: ["mysql", "postgresql", "postgres", "sqlite"] },
  { id: "swift", label: "Swift", aliases: [] },
  { id: "typescript", label: "TypeScript", aliases: ["ts", "tsx", "mts", "cts"] },
  { id: "yaml", label: "YAML", aliases: ["yml"] },
];

const BY_NAME = new Map<string, ICodeLanguage>(
  CODE_LANGUAGES.flatMap((language) => [language.id, ...language.aliases].map((name) => [name, language] as const)),
);

/** the language a fence's name stands for, or null for plain text and names this app doesn't colour */
export function findCodeLanguage(name: string | null | undefined): ICodeLanguage | null {
  if (!name) return null;
  return BY_NAME.get(name.trim().toLowerCase()) ?? null;
}

const FENCE = "```";

/**
 * Regular expression source for the parts of a message that stay as typed, so
 * nothing in them is a mention, link, mark or token: an escaped fence, a fenced
 * block, inline code, and an escaped character. Put it before what is looked for.
 */
export const LITERAL_PATTERN_SOURCE = "\\\\```|```[\\s\\S]*?```|`[^`\\n]*`|\\\\[\\s\\S]";

/** Where the next fence that can open a block starts, or -1: one after a backslash is only backticks. */
export function findOpeningFence(content: string, from: number): number {
  const pattern = /\\(?:```|[\s\S])|```/g;
  pattern.lastIndex = from;
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    if (match[0] === FENCE) return match.index;
  }
  return -1;
}

/** what may follow an opening fence to name its language, as ```ts */
export const CODE_FENCE_LANGUAGE = /^[a-zA-Z0-9+#.-]{1,24}$/;

/** A fenced code block in a message, and the text it takes up there. */
export interface CodeFence {
  /** where it starts, the newline before its opening fence included */
  start: number;
  /** where it ends, the newline after its closing fence included */
  end: number;
  /** as written after the opening fence, in lower case; null for none */
  language: string | null;
  /** its code, without the newlines hugging the fences */
  code: string;
}

/**
 * The fenced code blocks in a message, as every client shows them. A fence
 * pairs with the next one; an opening fence nobody closes, or one escaped with
 * a backslash, is only backticks. Inside a block a backslash is code.
 * A name on the opening line, alone, is the block's language. The newline
 * just before a block and just after it only separate it from the text
 * around it, and go with the block.
 */
export function findCodeFences(content: string): CodeFence[] {
  const fences: CodeFence[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const open = findOpeningFence(content, cursor);
    if (open === -1) break;
    const afterOpen = open + FENCE.length;
    const close = content.indexOf(FENCE, afterOpen);
    if (close === -1) break;

    const raw = content.slice(afterOpen, close);
    const newline = raw.indexOf("\n");
    let language: string | null = null;
    let code = raw;
    if (newline !== -1) {
      const firstLine = raw.slice(0, newline).trim();
      if (CODE_FENCE_LANGUAGE.test(firstLine)) {
        language = firstLine.toLowerCase();
        code = raw.slice(newline + 1);
      }
    }

    let end = close + FENCE.length;
    if (content[end] === "\n") end += 1;
    fences.push({
      start: open > cursor && content[open - 1] === "\n" ? open - 1 : open,
      end,
      language,
      code: code.replace(/^\n/, "").replace(/\n$/, ""),
    });
    cursor = end;
  }
  return fences;
}

export type CodeFenceSegment = { kind: "text"; text: string } | { kind: "code"; language: string | null; code: string };

/** A message cut into its text and its fenced code blocks, in order (findCodeFences); no empty text. */
export function splitCodeFences(content: string): CodeFenceSegment[] {
  const segments: CodeFenceSegment[] = [];
  let cursor = 0;
  for (const fence of findCodeFences(content)) {
    if (fence.start > cursor) segments.push({ kind: "text", text: content.slice(cursor, fence.start) });
    segments.push({ kind: "code", language: fence.language, code: fence.code });
    cursor = fence.end;
  }
  if (cursor < content.length) segments.push({ kind: "text", text: content.slice(cursor) });
  return segments;
}
