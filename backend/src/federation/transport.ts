import { FederationInboxStatus, IFederationActivity, IFederationInboxResult } from "@refract-chat/sdk";

import FederationClient from "./client";

/**
 * How queued activities reach another instance's inbox.
 *
 * HTTP over Node's pooled keep-alive connections for now. Kept behind this
 * interface so a long-lived instance-to-instance socket can replace it if
 * delivery ever needs to be faster or cheaper; tests swap in their own.
 *
 * It answers with what the other inbox did with each activity, as far as it
 * said: an older instance, or a test transport, says nothing.
 */
export interface FederationTransport {
  deliver(domain: string, activities: IFederationActivity[]): Promise<IFederationInboxResult[] | void>;
}

const STATUSES: readonly FederationInboxStatus[] = ["queued", "held", "ignored", "rejected"];

/** The inbox's answer, keeping only well-formed entries: it comes from another instance. */
function inboxResults(data: any): IFederationInboxResult[] {
  if (!Array.isArray(data?.results)) return [];
  return data.results
    .filter((entry: any) => typeof entry?.id === "string" && STATUSES.includes(entry.status))
    .map((entry: any) => ({
      id: entry.id,
      status: entry.status,
      ...(typeof entry.reason === "string" ? { reason: entry.reason.slice(0, 200) } : {}),
    }));
}

export const httpTransport: FederationTransport = {
  async deliver(domain, activities) {
    return inboxResults(await FederationClient.request(domain, "POST", "/inbox", { body: { activities } }));
  },
};

let current: FederationTransport = httpTransport;

export function getTransport(): FederationTransport {
  return current;
}

/** Tests deliver straight into a handler instead of over HTTP. */
export function setTransportForTests(transport: FederationTransport | null): void {
  current = transport ?? httpTransport;
}
