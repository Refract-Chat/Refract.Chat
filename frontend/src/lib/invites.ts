import { instanceWebUrl, inviteLinkUrl, parseInviteLink, parseInviteUrl } from "@refract-chat/sdk";

import { resolvePublicAppUrl } from "./storage.ts";

/** Where a server's invites open: the instance that owns it; for this one its web address, never the desktop app's file:// one. */
export const serverSiteUrl = (instance?: string | null) =>
  instance ? instanceWebUrl(instance) : resolvePublicAppUrl();

export const serverInviteLinkUrl = (code: string, instance?: string | null) =>
  inviteLinkUrl(code, serverSiteUrl(instance));

/** the invite someone entered: a link, its path or its code */
export const enteredInvite = (input: string) => parseInviteLink(input, resolvePublicAppUrl());

/** the invite a link in a message is, if it is one */
export const linkedInvite = (href: string) => parseInviteUrl(href, resolvePublicAppUrl());
