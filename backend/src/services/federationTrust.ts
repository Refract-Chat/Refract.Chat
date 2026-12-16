import database from "../../models";
const { Instance } = database;

import { ApplicationError } from "../lib/applicationError";
import { appLogger } from "../middleware/logging";
import Inbox from "../federation/inbox";
import Outbox from "../federation/outbox";
import InstanceRegistry, { pendingWellKnown } from "../federation/registry";

/** What to do with the events an instance sent while it waited: apply them, or throw them away. */
export type HeldDecision = "process" | "discard";

async function instanceByDomain(domain: string) {
  const instance = await Instance.findOne({ where: { baseUrl: domain } });
  if (!instance) throw new ApplicationError("not_found", "This instance has never been in touch.", 404);
  return instance;
}

/**
 * An admin's decisions about other instances: approving or refusing a new
 * one (when approval is required), and accepting or refusing a new key one
 * signs with. Until an admin decides, what such an instance sends is held and
 * what we send it is parked; the decision releases or discards both.
 */
export default class FederationTrust {
  /** Let an instance waiting for approval in. */
  static async approve(domain: string, held: HeldDecision) {
    const instance = await instanceByDomain(domain);
    await instance.update({ trust: "approved" });
    appLogger.info("[federation] instance approved", { domain, held });
    return this.released(instance, held);
  }

  /** Refuse an instance: nothing it sends is taken, and nothing is sent to it. */
  static async reject(domain: string) {
    const instance = await instanceByDomain(domain);
    await instance.update({ trust: "rejected" });
    await InstanceRegistry.refreshLivekitUrls();
    await Inbox.releaseHeld(domain, "discard");
    await Outbox.discardParked(domain);
    appLogger.info("[federation] instance rejected", { domain });
    return instance;
  }

  /** Pin the new key an instance shows, and the addresses its well-known file gave with it. */
  static async acceptKey(domain: string, held: HeldDecision) {
    const instance = await instanceByDomain(domain);
    const pending = pendingWellKnown(instance);
    if (!pending) throw new ApplicationError("invalid_parameters", "This instance has no new key waiting.");
    await instance.update({
      publicKey: pending.public_key,
      federationUrl: pending.federation_url,
      livekitServerUrl: pending.livekit_url ?? "",
      keyPinnedAt: new Date(),
      pendingWellKnown: null,
      pendingKeySeenAt: null,
      rejectedPublicKey: null,
    });
    appLogger.info("[federation] new instance key accepted", { domain, held });
    return this.released(instance, held);
  }

  /**
   * Refuse the new key an instance shows. What was signed with it is thrown
   * away, and nothing is sent to the instance until its well-known file shows
   * the pinned key again.
   */
  static async rejectKey(domain: string) {
    const instance = await instanceByDomain(domain);
    const pending = pendingWellKnown(instance);
    if (!pending) throw new ApplicationError("invalid_parameters", "This instance has no new key waiting.");
    await instance.update({ rejectedPublicKey: pending.public_key, pendingWellKnown: null, pendingKeySeenAt: null });
    await InstanceRegistry.refreshLivekitUrls();
    await Inbox.releaseHeld(domain, "discard");
    appLogger.info("[federation] new instance key refused", { domain });
    return instance;
  }

  private static async released(instance: any, held: HeldDecision) {
    await instance.reload();
    const applied = await Inbox.releaseHeld(instance.baseUrl, held);
    const sent = InstanceRegistry.isTrusted(instance) ? await Outbox.releaseParked(instance.baseUrl) : 0;
    await InstanceRegistry.refreshLivekitUrls();
    return { instance, applied, sent };
  }
}
