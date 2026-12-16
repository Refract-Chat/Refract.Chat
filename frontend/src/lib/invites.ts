import { instanceWebUrl } from "./federationInstances.ts";
import { resolvePublicAppUrl } from "./storage.ts";

/** the address someone opens to join with a link; the instance's web address, never the desktop app's file:// one */
export const inviteLinkUrl = (code: string, base: string = resolvePublicAppUrl()) =>
  `${base.replace(/\/+$/, "")}/invite/${encodeURIComponent(code)}`;

/**
 * The link to a server's invite. One for a server another instance owns opens
 * there, where its code is known: pasted into "Join a server" anywhere, that
 * address is what says which instance to ask.
 */
export const serverInviteLinkUrl = (code: string, instance?: string | null) =>
  inviteLinkUrl(code, instance ? instanceWebUrl(instance) : undefined);
