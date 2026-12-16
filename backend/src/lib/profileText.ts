import { ApplicationError } from "./applicationError";

/** control characters, other than the newlines a bio may have */
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;
/**
 * Characters that change the direction text is drawn in. In a name they can
 * make one string read as another ("evil\u202Egnp.exe"), so they are refused
 * outright rather than stripped.
 */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/** something visible: not whitespace, and not an invisible formatting character */
const VISIBLE = /[^\s\p{Cf}]/u;

const invalid = (message: string) => new ApplicationError("invalid_parameters", message);

/**
 * Tidy a piece of profile text, refusing what it cannot fix.
 * Returns null for text with nothing visible in it, which clears the field.
 */
export function cleanProfileText(value: unknown, label: string, maxLength: number, multiline = false): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${label} must be text.`);

  let text = value.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  if (multiline) {
    text = text
      .replace(/[ ]+$/gm, "")
      // a blank line is enough to separate paragraphs
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } else {
    if (text.includes("\n")) throw invalid(`${label} has to fit on one line.`);
    text = text.trim();
  }

  if (!VISIBLE.test(text)) return null;
  if (CONTROL_CHARACTERS.test(text)) throw invalid(`${label} can't contain control characters.`);
  if (DIRECTION_CONTROLS.test(text)) throw invalid(`${label} can't contain characters that reverse text direction.`);
  const length = [...text].length;
  if (length > maxLength) throw invalid(`${label} can be at most ${maxLength} characters; this is ${length}.`);
  return text;
}
