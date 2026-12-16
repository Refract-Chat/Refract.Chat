/**
 * Slash commands typed into the composer.
 *
 * A command is recognised only at the very start of the message, so a line that
 * merely mentions one ("use /buzz to nudge someone") still sends as text.
 */

import { wrapSpoiler } from "./messageMarkdown.ts";

export type SlashCommandName = "buzz" | "urgent" | "spoiler";

export interface SlashCommandSpec {
  name: SlashCommandName;
  /** what the user types, without the leading slash */
  token: string;
  /** other spellings that select the same command */
  aliases?: string[];
  /** shown after the token in the suggestion list */
  args?: string;
  description: string;
  /** true when the command only makes sense in a direct message */
  privateOnly?: boolean;
  /** true when the rest of the line is required */
  requiresArgs?: boolean;
  /**
   * true when the command only rewrites the message, as `/spoiler` does. The
   * composer expands it before sending, so it asks nothing of the server and is
   * offered even where slash commands are not allowed - it sends nothing that
   * could not be typed out by hand.
   */
  formatting?: boolean;
}

export const SLASH_COMMANDS: SlashCommandSpec[] = [
  {
    name: "urgent",
    token: "!",
    args: "<message>",
    description: "Send as urgent - they are reminded until they read it",
    requiresArgs: true,
  },
  {
    name: "buzz",
    token: "buzz",
    aliases: ["nudge"],
    description: "Shake their window",
    privateOnly: true,
  },
  {
    name: "spoiler",
    token: "spoiler",
    args: "<message>",
    description: "Hide the message until it is clicked",
    requiresArgs: true,
    formatting: true,
  },
];

/** "every 30 seconds", "every 2 minutes" - how the cooldown reads in the list. */
export function describeBuzzCooldown(cooldownSeconds: number): string {
  if (cooldownSeconds < 60) {
    return `every ${cooldownSeconds === 1 ? "second" : `${cooldownSeconds} seconds`}`;
  }

  const minutes = Math.round(cooldownSeconds / 60);
  if (minutes < 60) return `every ${minutes === 1 ? "minute" : `${minutes} minutes`}`;

  const hours = Math.round(minutes / 60);
  return `every ${hours === 1 ? "hour" : `${hours} hours`}`;
}

export type ParsedComposerInput = { kind: "message" } | { kind: "command"; command: SlashCommandSpec; args: string };

/**
 * Decide whether a composer value is a command or an ordinary message.
 *
 * `/!` is deliberately matched before the word-boundary rule the other
 * commands use: it is punctuation, so `/!hurry` has to read as the urgent
 * command applied to "hurry" rather than an unknown command called "!hurry".
 */
export function parseComposerInput(value: string): ParsedComposerInput {
  if (!value.startsWith("/")) return { kind: "message" };

  // "//" escapes the command, for anyone who genuinely wants a leading slash
  if (value.startsWith("//")) return { kind: "message" };

  const body = value.slice(1);
  // the suggestion list matches any case, and phone keyboards capitalise the
  // first letter, so `/Spoiler` has to mean the same as `/spoiler`
  const lowerBody = body.toLowerCase();

  for (const command of SLASH_COMMANDS) {
    for (const token of [command.token, ...(command.aliases ?? [])]) {
      if (!lowerBody.startsWith(token.toLowerCase())) continue;

      const rest = body.slice(token.length);

      // a word-shaped token must end at a word boundary, or "/buzzing" would
      // be read as "/buzz" followed by "ing"
      const isWordToken = /[a-z0-9]$/i.test(token);
      if (isWordToken && rest.length > 0 && !/^\s/.test(rest)) continue;

      return { kind: "command", command, args: rest.trim() };
    }
  }

  return { kind: "message" };
}

/**
 * The message a formatting command stands for - `/spoiler text` becomes
 * `||text||` - or null when `value` is not one. An empty string means the
 * command was given nothing to format.
 */
export function expandFormattingCommand(value: string): string | null {
  const parsed = parseComposerInput(value);
  if (parsed.kind !== "command" || !parsed.command.formatting) return null;
  if (!parsed.args) return "";

  switch (parsed.command.name) {
    case "spoiler":
      return wrapSpoiler(parsed.args);
    default:
      return null;
  }
}

/** The `/term` being typed at the caret, for the suggestion list. */
export function findSlashCommandQuery(
  value: string,
  caret: number,
): { term: string; start: number; end: number } | null {
  // only ever at the very start of the composer, which is also what
  // parseComposerInput accepts
  if (!value.startsWith("/") || value.startsWith("//")) return null;

  // a caret before the slash is not typing a command
  if (caret < 1) return null;

  const upToCaret = value.slice(0, caret);

  // once there is whitespace the user has moved on to the arguments, and the
  // command itself is settled
  if (/\s/.test(upToCaret)) return null;

  return { term: value.slice(1, caret), start: 0, end: caret };
}

export interface SlashCommandContext {
  isPrivateChannel: boolean;
  /** from the instance; `/buzz` is hidden where the operator turned it off */
  buzz?: { enabled: boolean; cooldownSeconds: number };
  /** only formatting commands, where commands themselves are not allowed */
  formattingOnly?: boolean;
}

/** Commands offered for `term`, filtered to those usable here. */
export function rankSlashCommands(term: string, context: SlashCommandContext): SlashCommandSpec[] {
  const needle = term.toLowerCase();
  const buzz = context.buzz;

  return SLASH_COMMANDS.filter((command) => {
    if (context.formattingOnly && !command.formatting) return false;
    if (command.privateOnly && !context.isPrivateChannel) return false;
    if (command.name === "buzz" && buzz && !buzz.enabled) return false;
    if (needle.length === 0) return true;

    return [command.token, ...(command.aliases ?? [])].some((token) => token.toLowerCase().startsWith(needle));
  }).map((command) =>
    // the cooldown is an instance setting, so it is named at the point of use
    // rather than baked into the command's own description
    command.name === "buzz" && buzz
      ? { ...command, description: `${command.description}, ${describeBuzzCooldown(buzz.cooldownSeconds)}` }
      : command,
  );
}
