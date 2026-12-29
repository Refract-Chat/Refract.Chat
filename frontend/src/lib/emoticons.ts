/**
 * Emoticons typed as text, and the standard emoji each becomes.
 *
 * Kept to the ones that read unambiguously among ordinary words: `B)` and `8)`
 * number lists and `D:` is a drive letter, so those stay as typed.
 */
const EMOTICONS: Record<string, string> = {
  ":)": "🙂",
  ":-)": "🙂",
  "=)": "🙂",
  ":D": "😃",
  ":-D": "😃",
  "=D": "😃",
  xD: "😆",
  XD: "😆",
  xd: "😆",
  Xd: "😆",
  "x-D": "😆",
  "X-D": "😆",
  "x-d": "😆",
  "X-d": "😆",
  ";)": "😉",
  ";-)": "😉",
  ":(": "🙁",
  ":-(": "🙁",
  "=(": "🙁",
  ":'(": "😢",
  ":'-(": "😢",
  ":')": "😂",
  ":'-)": "😂",
  T_T: "😭",
  "T-T": "😭",
  ">:(": "😠",
  ">:-(": "😠",
  ":@": "😡",
  ":-@": "😡",
  ":P": "😛",
  ":-P": "😛",
  ":p": "😛",
  ":-p": "😛",
  "=P": "😛",
  "=p": "😛",
  ";P": "😜",
  ";-P": "😜",
  ";p": "😜",
  ";-p": "😜",
  ":O": "😮",
  ":-O": "😮",
  ":o": "😮",
  ":-o": "😮",
  ":|": "😐",
  ":-|": "😐",
  ":/": "😕",
  ":-/": "😕",
  ":\\": "😕",
  ":-\\": "😕",
  ":S": "😟",
  ":-S": "😟",
  ":s": "😟",
  ":-s": "😟",
  ":$": "😳",
  ":-$": "😳",
  ":X": "🤐",
  ":-X": "🤐",
  ":x": "🤐",
  ":-x": "🤐",
  ":Z": "😴",
  ":-Z": "😴",
  ":z": "😴",
  ":-z": "😴",
  ":*": "😘",
  ":-*": "😘",
  "O:)": "😇",
  "O:-)": "😇",
  "o:)": "😇",
  "o:-)": "😇",
  ">:)": "😈",
  ">:-)": "😈",
  ">_<": "😣",
  "(Y)": "👍🏻",
  "(y)": "👍🏻",
  "(N)": "👎🏻",
  "(n)": "👎🏻",
  "(H)": "😎",
  "(h)": "😎",
  "(K)": "💋",
  "(k)": "💋",
  // the heart's emoji presentation selector is invisible, so it is spelled out
  "<3": String.fromCodePoint(0x2764, 0xfe0f),
  "(L)": String.fromCodePoint(0x2764, 0xfe0f),
  "(l)": String.fromCodePoint(0x2764, 0xfe0f),
  "</3": "💔",
  "(U)": "💔",
  "(u)": "💔",
  "^_^": "😊",
  "-_-": "😑",
};

// longest first, so `:-)` is never read as `:-` followed by something else
const EMOTICON_TEXTS = Object.keys(EMOTICONS).sort((a, b) => b.length - a.length);

// punctuation that can close a sentence straight after an emoticon
const TRAILING_PUNCTUATION = ".,!?";
const BACKSLASH = 92;

const isSpace = (character: string) => character.trim() === "";

/** Whether `text` is exactly one emoticon, such as `:P`. */
export function isEmoticon(text: string): boolean {
  return Object.hasOwn(EMOTICONS, text);
}

/**
 * Locate each emoticon and its original spelling in `text`.
 *
 * An emoticon has to stand as its own word: whitespace or the start before
 * it, and whitespace, the end, or sentence punctuation after. So `:Pepe:`,
 * `http://`, `10:30` and `x=(y)` are all left alone. Code stays literal, and
 * a backslash keeps one as text (`\:)` reads as `:)` once sent). An unclosed
 * backtick counts as code to the end of its line, so code still being typed
 * is never rewritten.
 */
export function findEmoticons(text: string): { start: number; end: number; text: string; emoji: string }[] {
  const matches: { start: number; end: number; text: string; emoji: string }[] = [];
  let index = 0;

  while (index < text.length) {
    if (text.startsWith("```", index)) {
      const close = text.indexOf("```", index + 3);
      const end = close === -1 ? text.length : close + 3;
      index = end;
      continue;
    }

    if (text[index] === "`") {
      let end = index + 1;
      while (end < text.length && text[end] !== "`" && text[end] !== "\n") end += 1;
      if (text[end] === "`") end += 1;
      index = end;
      continue;
    }

    if (text.charCodeAt(index) === BACKSLASH) {
      index += text.startsWith("```", index + 1) ? 4 : 2;
      continue;
    }

    if (index === 0 || isSpace(text[index - 1])) {
      const emoticon = EMOTICON_TEXTS.find((candidate) => {
        if (!text.startsWith(candidate, index)) return false;
        const after = text[index + candidate.length];
        return after === undefined || isSpace(after) || TRAILING_PUNCTUATION.includes(after);
      });

      if (emoticon) {
        matches.push({ start: index, end: index + emoticon.length, text: emoticon, emoji: EMOTICONS[emoticon] });
        index += emoticon.length;
        continue;
      }
    }

    index += 1;
  }

  return matches;
}

/** Turn every emoticon outside code and escaped text into its emoji. */
export function replaceEmoticons(text: string): string {
  let out = "";
  let cursor = 0;
  for (const match of findEmoticons(text)) {
    out += text.slice(cursor, match.start) + match.emoji;
    cursor = match.end;
  }
  return out + text.slice(cursor);
}

/**
 * Convert the emoticons before the caret, once a space has been typed after
 * one, and say where the caret moves to. Null when nothing changes.
 *
 * Only the text up to the caret is touched, so a word still being typed
 * further along is never rewritten under the caret.
 */
export function replaceEmoticonsBeforeCaret(text: string, caret: number): { text: string; caret: number } | null {
  const head = text.slice(0, caret);
  const converted = replaceEmoticons(head);
  if (converted === head) return null;

  return { text: converted + text.slice(caret), caret: converted.length };
}
