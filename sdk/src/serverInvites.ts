import { toApiErrorResponse } from "./types/errors.js";

/**
 * Why inviting `name` to `serverName` didn't work, as both apps say it: the
 * codes a server invite can be refused with, in words, and otherwise what the
 * instance said.
 */
export function describeServerInviteError(error: unknown, name: string, serverName: string): string {
  const { code, message } = toApiErrorResponse(error);
  switch (code) {
    case "already_member":
      return `${name} is already in ${serverName}.`;
    case "user_banned":
      return `${name} is banned from ${serverName}.`;
    case "invite_already_sent":
      return `You have already invited ${name} to ${serverName}.`;
    case "can_only_invite_friends":
      return `You can only invite friends, and ${name} is not one any more.`;
    case "insufficient_permissions":
      return `You can't invite people to ${serverName}.`;
    default:
      return message || `Could not invite ${name} to ${serverName}.`;
  }
}
