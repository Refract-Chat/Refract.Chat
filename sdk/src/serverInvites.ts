import { normalizeInstanceDomain } from "./guid.js";
import { parsePreviewLinks, type MessageLink } from "./messageLinks.js";
import { toApiErrorResponse } from "./types/errors.js";

/** How long a link lasts unless its maker chooses otherwise: 7 days. */
export const INVITE_LINK_SECONDS = 7 * 24 * 60 * 60;

/** An invite link's code, and the instance it is for when that is another one. */
export interface InviteLinkTarget {
  code: string;
  instance: string | null;
}

/** The address someone opens to join with a link, on the instance (`siteUrl`) that has the server. */
export const inviteLinkUrl = (code: string, siteUrl: string) =>
  `${siteUrl.replace(/\/+$/, "")}/invite/${encodeURIComponent(code)}`;

/**
 * An invite as someone enters it: the whole address
 * (https://chat.example/invite/Ab3dE5gH7j), just its path, or the code alone.
 * A whole link names its instance by its host; `ownUrl` is this instance's.
 */
export function parseInviteLink(input: string, ownUrl: string): InviteLinkTarget | null {
  const trimmed = input.trim();
  const code = trimmed.match(/\/invite\/([A-Za-z0-9_-]+)/)?.[1] ?? trimmed.match(/^[A-Za-z0-9_-]{4,32}$/)?.[0];
  if (!code) return null;
  const host = /^https?:\/\//i.test(trimmed) ? normalizeInstanceDomain(trimmed) : null;
  return { code, instance: host !== normalizeInstanceDomain(ownUrl) ? host : null };
}

/** A link in a message, when it is an invite and nothing else; other sites have `/invite/` pages too. */
export const parseInviteUrl = (href: string, ownUrl: string): InviteLinkTarget | null =>
  /^https?:\/\/[^/?#]+\/invite\/[A-Za-z2-9]{10}\/?$/i.test(href) && normalizeInstanceDomain(href)
    ? parseInviteLink(href, ownUrl)
    : null;

export type MessageInvite = InviteLinkTarget & MessageLink;

/** The invite links in a message that a card stands in for. */
export const parseMessageInvites = (content: string, ownUrl: string): MessageInvite[] =>
  parsePreviewLinks(content).flatMap((link) => {
    const invite = parseInviteUrl(link.href, ownUrl);
    return invite ? [{ ...link, ...invite }] : [];
  });

/** Why inviting someone to `serverName` didn't work, as both apps say it. */
export function describeServerInviteError(error: unknown, serverName: string): string {
  const { code, message } = toApiErrorResponse(error);
  if (code === "insufficient_permissions") return `You can't invite people to ${serverName}.`;
  return message || `Couldn't send an invite to ${serverName}.`;
}

/** Why an invite link can't be opened or joined with, as both apps say it. */
export function describeInviteLinkError(error: unknown): string {
  const { code, message } = toApiErrorResponse(error);
  if (code === "invite_link_not_found") return "That invite link doesn't exist, or has been revoked.";
  if (code === "user_banned")
    return "You are banned from that server. A server moderator must lift the ban before you can join.";
  return message || "Couldn't open that invite link.";
}
