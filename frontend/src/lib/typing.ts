import { sortTypingNames } from "@refract-chat/sdk";

/** What the line above the composer says about who is typing; past three, names stop helping. */
export function describeTyping(typingNames: readonly string[]): string {
  const names = sortTypingNames(typingNames);
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are typing...`;
  return "many keyboard warriors are furiously battling...";
}
