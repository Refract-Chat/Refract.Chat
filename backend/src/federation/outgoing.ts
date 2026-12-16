import {
  IMessage,
  IQueuedMessage,
  IQueuedMessageUpdate,
  SocketEventType,
  displayInstanceDomain,
} from "@refract-chat/sdk";

import database from "../../models";
const { Media } = database;

import { ApplicationError } from "../lib/applicationError";
import ConfigLibrary from "../lib/config";
import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import type { IHeldMessage } from "../redis/federation";
import { LockTimeoutError, withLock } from "../redis/locks";
import MediaService from "../services/media";
import { FederationRequestError } from "./client";

/** The most one person can have waiting for one channel; more are refused until some go. */
const HELD_PER_CHANNEL = 50;

/** One channel's held messages are sent, discarded and given up on one at a time, across every process. */
const lockOf = (channelId: number) => `federation:outgoing:${channelId}`;

/**
 * Messages our users wrote for channels another instance owns, held here
 * while that instance can't be reached.
 *
 * A message for such a channel is its owner's to store, so normally it goes
 * straight there and the answer comes back to its writer (`forwardSend`). When
 * the owner can't take it just then, a client that shows held messages has it
 * kept here instead of handed back: it is in no channel yet and only its
 * writer sees it, where they wrote it. Each channel's are sent in the order
 * written, by an outbox job that is tried again as any delivery is and run the
 * moment the instance answers (FederationAvailability). One the owner then
 * refuses fails with the owner's reason; one that waits longer than
 * `federation.holdHours` is given up on. Either way its writer is told, and
 * can send it again or discard it.
 *
 * All of it is in Redis, as the other queues are: nothing here outlives the
 * time a message may wait, and a little after for its writer to see.
 */
export default class FederationOutgoing {
  private static describe(held: IHeldMessage): IQueuedMessage {
    return {
      guid: held.guid,
      nonce: held.nonce,
      channelId: held.channelId,
      content: held.content,
      replyToMessageId: held.replyToMessageId,
      isUrgent: held.urgent,
      mediaIds: held.mediaIds,
      domain: held.domain,
      state: held.state,
      queuedAt: held.queuedAt,
      expiresAt: held.expiresAt,
      ...(held.code ? { code: held.code, message: held.message } : {}),
    };
  }

  /** Tell its writer's devices what became of it. Never why holding or sending it fails. */
  private static async tell(held: IHeldMessage, state: IQueuedMessageUpdate["state"], message?: IMessage) {
    const update: IQueuedMessageUpdate = {
      guid: held.guid,
      nonce: held.nonce,
      channelId: held.channelId,
      state,
      ...(state === "queued" || state === "failed" ? { queued: this.describe(held) } : {}),
      ...(message ? { message } : {}),
    };
    // required here: the socket service reaches most of the backend, which reaches back here
    const SocketService = require("../services/socket").default as typeof import("../services/socket").default;
    await SocketService.emitToUser(held.userId, SocketEventType.FEDERATION_QUEUED_MESSAGE_UPDATED, update).catch(
      (error: any) => appLogger.warn("[federation] could not tell of a held message", { error: error?.message }),
    );
  }

  /** The message with this name, if it waits here as this person wrote it for this channel. */
  static async waiting(guid: string, userId: number, channelId: number): Promise<IQueuedMessage | null> {
    const held = await redisStorage.federation.getHeld(guid);
    const theirs = held?.state === "queued" && held.userId === userId && held.channelId === channelId;
    return theirs ? this.describe(held) : null;
  }

  /**
   * Whether a new message for this channel is held without being tried: its
   * instance is marked unreachable or being left alone after failures, so
   * trying would only make its writer wait to be told so; or earlier ones
   * still wait, and it goes after them.
   */
  static async mustWait(channelId: number, instance: { baseUrl: string; status?: string }): Promise<boolean> {
    if (instance.status === "unavailable") return true;
    if (await redisStorage.federation.isPeerDown(instance.baseUrl)) return true;
    return (await redisStorage.federation.heldInChannel(channelId)).some((held) => held.state === "queued");
  }

  /**
   * Hold a message for its channel's instance, and have it sent as soon as
   * that instance answers. Holding one that was given up on before starts its
   * wait afresh, at the back of the line.
   */
  static async hold(
    input: Omit<IHeldMessage, "state" | "queuedAt" | "expiresAt" | "code" | "message">,
  ): Promise<IQueuedMessage> {
    const store = redisStorage.federation;
    const waiting = (await store.heldInChannel(input.channelId)).filter(
      (held) => held.userId === input.userId && held.state === "queued" && held.guid !== input.guid,
    );
    if (waiting.length >= HELD_PER_CHANNEL) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        `${displayInstanceDomain(input.domain)} can't be reached, and too many of your messages already wait for it.`,
        502,
      );
    }
    const now = Date.now();
    const held: IHeldMessage = {
      ...input,
      state: "queued",
      queuedAt: now,
      expiresAt: now + ConfigLibrary.getFederationConfig().holdHours * 60 * 60 * 1000,
    };
    // its files are in use for as long as it waits, so they aren't cleaned up meanwhile
    if (held.mediaIds.length) await MediaService.markMedia(held.mediaIds, "linked");
    await store.putHeld(held);
    await this.tell(held, "queued");

    // someone is waiting on it: its instance is asked now whether it is there, and the queue keeps trying
    const InstanceRegistry = require("./registry").default as typeof import("./registry").default;
    const FederationAvailability = require("./availability").default as typeof import("./availability").default;
    const instance = await InstanceRegistry.getByDomain(held.domain);
    await FederationAvailability.checkInBackground({ baseUrl: held.domain, status: instance?.status });
    const Outbox = require("./outbox").default as typeof import("./outbox").default;
    await Outbox.forward(held.domain, held.channelId);
    return this.describe(held);
  }

  /** What this person has waiting, or given up on, for a channel, in the order written. */
  static async list(userId: number, channelId: number): Promise<IQueuedMessage[]> {
    const held = await redisStorage.federation.heldInChannel(channelId);
    return held.filter((entry) => entry.userId === userId).map((entry) => this.describe(entry));
  }

  /** Its writer doesn't want it sent after all, or has seen that it failed. False if it isn't held (any more). */
  static async discard(userId: number, channelId: number, guid: string): Promise<boolean> {
    return withLock(
      lockOf(channelId),
      async () => {
        const held = await redisStorage.federation.getHeld(guid);
        if (!held || held.userId !== userId || held.channelId !== channelId) return false;
        await this.forget(held);
        await this.releaseFiles(held);
        await this.tell(held, "discarded");
        return true;
      },
      { waitMs: 15_000 },
    );
  }

  /**
   * It arrived some other way (its writer tried again and it went, or its
   * channel's owner told us of it): what is held of it goes, and its writer's
   * devices get the message it became. Nothing is read for one that isn't held.
   */
  static async settled(guid: string, message: IMessage | (() => Promise<IMessage>)): Promise<void> {
    const held = await redisStorage.federation.getHeld(guid);
    if (!held) return;
    await this.forget(held);
    await this.tell(held, "sent", typeof message === "function" ? await message() : message);
  }

  /**
   * Send what waits for a channel, oldest first. One its owner refuses fails
   * and the next is tried; when the owner can't take one now, that is thrown,
   * with it and the rest left waiting in their order.
   */
  static async drain(channelId: number, domain?: string): Promise<void> {
    const store = redisStorage.federation;
    await withLock(
      lockOf(channelId),
      async () => {
        for (;;) {
          const next = (await store.heldInChannel(channelId)).find((held) => held.state === "queued");
          if (!next) break;
          if (next.expiresAt <= Date.now()) await this.giveUp(next);
          else await this.send(next);
        }
      },
      { ttlMs: 60_000, waitMs: 30_000 },
    );
    if (domain) await store.releaseHeldChannel(domain, channelId);
  }

  private static async send(held: IHeldMessage): Promise<void> {
    const FederationMessages = require("./messages").default as typeof import("./messages").default;
    let message: IMessage;
    try {
      message = await FederationMessages.sendHeld(held);
    } catch (error: any) {
      // not now: it keeps its place in line
      if (error instanceof FederationRequestError && error.retryable) throw error;
      // something that isn't an answer about the message (the database away, say) isn't its fault either
      if (!(error instanceof ApplicationError)) throw error;
      await this.fail(held, error.code, error.message);
      return;
    }
    await this.forget(held);
    await this.tell(held, "sent", message);
  }

  /** It waited as long as a message may. */
  private static giveUp(held: IHeldMessage): Promise<void> {
    const hours = Math.max(1, Math.round((held.expiresAt - held.queuedAt) / (60 * 60 * 1000)));
    return this.fail(
      held,
      "federation_instance_unreachable",
      `${displayInstanceDomain(held.domain)} couldn't be reached for ${hours} ${hours === 1 ? "hour" : "hours"}, so this wasn't sent.`,
    );
  }

  /** It won't be sent as things are: kept a while for its writer, who is told why. */
  private static async fail(held: IHeldMessage, code: string, message: string): Promise<void> {
    const failed: IHeldMessage = { ...held, state: "failed", code, message: String(message).slice(0, 500) };
    await redisStorage.federation.putHeld(failed);
    await this.releaseFiles(held);
    await this.tell(failed, "failed");
  }

  private static async forget(held: IHeldMessage): Promise<void> {
    await redisStorage.federation.removeHeld(held);
  }

  /**
   * Its files are no longer in use on its account: back with their writer's
   * other uploads, to attach again or be cleaned up. Should its channel's
   * owner have stored the message after all, its event links them again, and
   * nothing still in use is ever cleaned up.
   */
  private static async releaseFiles(held: IHeldMessage): Promise<void> {
    if (!held.mediaIds.length) return;
    await Media.update({ status: "pending" }, { where: { id: held.mediaIds, status: "linked" } });
  }

  /** Its instance answered: every channel with something waiting for it is sent. */
  static async wake(domain: string): Promise<void> {
    const Outbox = require("./outbox").default as typeof import("./outbox").default;
    for (const channelId of await redisStorage.federation.heldChannels(domain)) {
      await Outbox.forward(domain, channelId);
    }
  }

  /** Give up on what has waited as long as a message may. Answers how many. */
  static async expire(now = Date.now()): Promise<number> {
    const store = redisStorage.federation;
    let expired = 0;
    for (const guid of await store.expiredHeld(now)) {
      const held = await store.getHeld(guid);
      if (held?.state !== "queued") {
        await store.forgetExpiry(guid);
        continue;
      }
      try {
        await withLock(
          lockOf(held.channelId),
          async () => {
            const current = await store.getHeld(guid);
            if (current?.state !== "queued" || current.expiresAt > now) return;
            await this.giveUp(current);
            expired++;
          },
          { waitMs: 2000 },
        );
      } catch (error) {
        // being sent this moment: looked at again next time
        if (!(error instanceof LockTimeoutError)) throw error;
      }
    }
    return expired;
  }

  /** An admin wiped an instance: what waited for it is gone with it, and its writers see so. */
  static async dropFor(domain: string): Promise<void> {
    const store = redisStorage.federation;
    for (const channelId of await store.heldChannels(domain)) {
      for (const held of await store.heldInChannel(channelId)) {
        await this.forget(held);
        await this.releaseFiles(held);
        await this.tell(held, "discarded");
      }
      await store.releaseHeldChannel(domain, channelId);
    }
  }
}
