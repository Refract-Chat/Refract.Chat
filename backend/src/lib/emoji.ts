import { ApplicationError } from "./applicationError";
import { cleanProfileText } from "./profileText";

const MAX_LABEL_EMOJI_LENGTH = 16;
const PICTOGRAPHIC = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
const LETTERS = /\p{L}/u;

/** Optional pictorial labels used by badges and soundboard entries. */
export function cleanLabelEmoji(value: unknown, kind: "badge" | "sound"): string | null {
  const emoji = value === null || value === "" ? null : cleanProfileText(value, "Emoji", MAX_LABEL_EMOJI_LENGTH);
  if (emoji !== null && (!PICTOGRAPHIC.test(emoji) || LETTERS.test(emoji))) {
    throw new ApplicationError("invalid_parameters", `Choose an emoji for the ${kind}, or leave it empty.`);
  }
  return emoji;
}
