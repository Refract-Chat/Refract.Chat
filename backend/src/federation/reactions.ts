import { createHash } from "node:crypto";
import { UniqueConstraintError } from "sequelize";
import {
  API_ERROR_MESSAGES,
  IFederatedReactionEmoji,
  IFederatedReactionSnapshot,
  SocketEventType,
  MediaType,
  buildCustomEmojiKey,
  guidInstance,
  hasChannelPermission,
} from "@refract-chat/sdk";

import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { transformCustomEmoji } from "../lib/customEmoji";
import ConfigLibrary from "../lib/config";
import { withLock } from "../redis/locks";
import redisStorage from "../redis/redis";
import { runTransaction } from "../lib/transaction";
import ChannelService from "../services/channel";
import MessageService from "../services/message";
import MessageReactionService, { isPlausibleUnicodeEmoji } from "../services/messageReaction";
import PermissionService from "../services/permission";
import SocketService from "../services/socket";
import FederationClient from "./client";
import FederationMedia from "./media";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationShadows, { describeUsers } from "./shadows";

const { Message, MessageReaction, CustomEmoji, Media, Channel, User } = database;
const emojiInclude = [{ model: Media, as: "mediaObject", required: true }];
const missing = () => new ApplicationError("not_found", "That custom emoji is no longer available.", 404);

/** Reaction identities cross the wire by GUID; numeric keys remain local to each instance. */
export default class FederationReactions {
  static async describeEmoji(guid: string): Promise<IFederatedReactionEmoji | null> {
    const row = await CustomEmoji.findOne({ where: { guid }, include: emojiInclude });
    if (!row || row.mediaObject.mediaType !== MediaType.CUSTOM_EMOJI || row.mediaObject.status !== "linked")
      return null;
    return { guid: row.guid, name: row.name, media: FederationMedia.toRef(row.mediaObject) };
  }

  /** The source confirms both emoji identity and public media before a shadow is created. */
  private static async resolveEmoji(guid: string): Promise<any> {
    const existing = await CustomEmoji.findOne({ where: { guid }, include: emojiInclude });
    if (existing) return existing;
    const domain = guidInstance(guid);
    if (!domain || FederationPolicy.isLocal(domain)) throw missing();
    FederationPolicy.assertAllowed(domain);
    const { emoji } = await FederationClient.request(domain, "GET", `/emoji/${encodeURIComponent(guid)}`, {
      expect: "reactionEmoji",
    });
    if (emoji.guid !== guid) throw missing();
    const media = await FederationMedia.upsertRef(emoji.media);
    if (!media || media.mediaType !== MediaType.CUSTOM_EMOJI || media.status !== "linked") throw missing();
    return withLock("reaction-emoji-shadows", async () => {
      const same = await CustomEmoji.findOne({ where: { guid }, include: emojiInclude });
      if (same) return same;
      // Each immutable identity has its own hidden scope. A source can reuse a
      // name after deletion without changing old reactions or colliding here.
      const minimum = Number(await CustomEmoji.min("serverId")) || 0;
      const scope = Math.min(0, minimum) - 1;
      if (scope < -2_147_483_648) throw missing();
      try {
        const row = await CustomEmoji.create({
          guid,
          name: emoji.name,
          mediaId: media.id,
          serverId: scope,
          packId: null,
          createdBy: null,
        });
        return CustomEmoji.findByPk(row.id, { include: emojiInclude });
      } catch (error) {
        if (!(error instanceof UniqueConstraintError)) throw error;
        const raced = await CustomEmoji.findOne({ where: { guid }, include: emojiInclude });
        if (!raced) throw missing();
        return raced;
      }
    });
  }

  /** Read state and its sequence under the same lock used for mutations. */
  static async snapshot(message: any): Promise<IFederatedReactionSnapshot> {
    return withLock(`message-reactions:${message.guid}`, async () => {
      // Every reaction writer takes this lock, so one read sees a settled state:
      // no transaction or row lock needed.
      const rows: any[] = await MessageReaction.findAll({
        where: { messageId: message.id },
        include: [
          { model: User, as: "author", required: true },
          { model: CustomEmoji, as: "customEmoji", include: emojiInclude },
        ],
        order: [["id", "ASC"]],
      });
      const users = new Map<number, any>();
      const entries = new Map<string, IFederatedReactionSnapshot["entries"][number]>();
      for (const row of rows) {
        const custom = row.customEmoji;
        if (row.customEmojiId && !custom) continue;
        const key = custom?.guid ?? row.emoji;
        let entry = entries.get(key);
        if (!entry) {
          entry = {
            emoji: custom ? null : row.emoji,
            customEmoji: custom
              ? { guid: custom.guid, name: custom.name, media: FederationMedia.toRef(custom.mediaObject) }
              : null,
            userGuids: [],
          };
          entries.set(key, entry);
        }
        entry.userGuids.push(row.author.guid);
        users.set(row.author.id, row.author);
      }
      const fingerprint = createHash("sha256")
        .update(JSON.stringify([...entries.values()]))
        .digest("hex");
      return {
        version: await redisStorage.federation.reactionSnapshotVersion(message.guid, fingerprint),
        entries: [...entries.values()],
        users: await describeUsers([...users.values()]),
      };
    });
  }

  /** Apply only the channel owner's newer snapshot, transactionally including removals. */
  static async apply(instance: any, message: any, snapshot?: IFederatedReactionSnapshot): Promise<void> {
    if (!snapshot) return;
    const channel = await Channel.findOne({ where: { id: message.channelId, instanceId: instance.id } });
    if (!channel) return;
    await withLock(`message-reactions:${message.guid}`, async () => {
      const current = await Message.findByPk(message.id);
      if (!current) return;
      const state = await redisStorage.federation.reactionSyncState(message.guid);
      if (state && (snapshot.version < state.version || (snapshot.version === state.version && !state.pending))) return;
      const userIds = await FederationShadows.upsertUsers(instance, snapshot.users);
      const next: any[] = [];
      const customById = new Map<number, any>();
      let pending = false;
      for (const entry of snapshot.entries) {
        let custom: any = null;
        if (entry.customEmoji) {
          try {
            custom = await this.resolveEmoji(entry.customEmoji.guid);
          } catch (error) {
            // The text and other reactions still arrive. A later refresh can retry
            // this same version, but older snapshots may never undo its removals.
            if (!(error instanceof ApplicationError)) throw error;
            pending = true;
            continue;
          }
        }
        if (custom) customById.set(custom.id, custom);
        const emojiKey = custom ? buildCustomEmojiKey(custom.id) : entry.emoji!;
        for (const userGuid of entry.userGuids) {
          const userId = userIds.get(userGuid);
          if (!userId) continue;
          next.push({
            messageId: current.id,
            channelId: current.channelId,
            createdBy: userId,
            emojiKey,
            emoji: custom ? null : entry.emoji,
            customEmojiId: custom?.id ?? null,
          });
        }
      }
      const before = await MessageReaction.findAll({ where: { messageId: current.id } });
      // Claim the version before committing rows so a failed cache write cannot
      // let an older queued delivery restore reactions that were removed.
      await redisStorage.federation.rememberReactionSyncState(message.guid, {
        version: snapshot.version,
        pending: true,
      });
      let committed = false;
      await runTransaction(async (transaction) => {
        for (const id of [...customById.keys()].sort((a, b) => a - b)) {
          if (await CustomEmoji.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })) continue;
          for (let index = next.length - 1; index >= 0; index--) {
            if (next[index].customEmojiId === id) next.splice(index, 1);
          }
          customById.delete(id);
          pending = true;
        }
        const stored = await Message.findByPk(current.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!stored) return;
        await MessageReaction.destroy({ where: { messageId: current.id }, transaction });
        if (next.length) await MessageReaction.bulkCreate(next, { transaction });
        committed = true;
      });
      if (!committed) return;
      await redisStorage.federation.rememberReactionSyncState(message.guid, { version: snapshot.version, pending });
      const keyOf = (row: any) => `${row.createdBy}/${row.emojiKey}`;
      const oldKeys = new Set(before.map(keyOf));
      const newKeys = new Set(next.map(keyOf));
      for (const row of before) {
        if (!newKeys.has(keyOf(row))) await this.emit(current, row, false);
      }
      for (const row of next) {
        if (!oldKeys.has(keyOf(row))) await this.emit(current, row, true, customById.get(row.customEmojiId));
      }
    });
  }

  private static async emit(message: any, row: any, added: boolean, custom?: any) {
    const data: any = {
      channelId: message.channelId,
      messageId: message.id,
      userId: row.createdBy,
      emojiKey: row.emojiKey,
    };
    if (added) {
      const user = await User.findByPk(row.createdBy);
      Object.assign(data, {
        user: { id: user.id, username: user.username },
        emoji: row.emoji,
        customEmojiId: row.customEmojiId,
        ...(custom ? { customEmoji: transformCustomEmoji(custom) } : {}),
      });
    }
    await SocketService.emitToChannel(
      message.channelId,
      added ? SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED : SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED,
      data,
    );
  }

  /** Both local and signed remote actors follow the owner's permissions and message visibility. */
  static async change(
    message: any,
    user: any,
    choice: { emoji: string | null; customEmojiGuid: string | null; remove: boolean },
  ): Promise<boolean> {
    const channel = await Channel.findByPk(message.channelId);
    const permissions = await PermissionService.getUserChannelPermissions(channel.id, user.id);
    const localAdmin = !user.instanceId && user.instanceRole === "ADMIN";
    if (
      !localAdmin &&
      (!hasChannelPermission(permissions, "view_channel") ||
        (!choice.remove && !hasChannelPermission(permissions, "add_reactions")))
    )
      throw new ApplicationError("insufficient_permissions", "You cannot react in this channel.", 403);
    if (!(await MessageService.getVisibleInChannel(message.id, channel.id, user.id)))
      throw new ApplicationError("message_not_found", "That message is not available.", 404);
    const refusal = choice.remove ? null : await ChannelService.messagingRefusal(channel.id, user.id);
    if (refusal) throw new ApplicationError(refusal, API_ERROR_MESSAGES[refusal], 403);

    if (channel.instanceId) {
      const domain = guidInstance(channel.guid)!;
      const { messageGuid, channelGuid, reactions } = await FederationClient.request(
        domain,
        "POST",
        `/messages/${encodeURIComponent(message.guid)}/reactions`,
        { actor: user.guid, body: choice, expect: "reactions" },
      );
      if (messageGuid !== message.guid || channelGuid !== channel.guid)
        throw new ApplicationError("federation_instance_unreachable", "Invalid reaction response.", 502);
      const instance = await InstanceRegistry.getByDomain(domain);
      await this.apply(instance, message, reactions);
      return false;
    }

    if (choice.customEmojiGuid === null ? !isPlausibleUnicodeEmoji(choice.emoji) : choice.emoji !== null)
      throw new ApplicationError("invalid_parameters", "Choose one valid reaction.");
    if (!choice.remove && choice.customEmojiGuid && guidInstance(choice.customEmojiGuid) !== guidInstance(user.guid)) {
      const known = await CustomEmoji.findOne({ where: { guid: choice.customEmojiGuid } });
      if (!known || !(await MessageReaction.findOne({ where: { messageId: message.id, customEmojiId: known.id } })))
        throw new ApplicationError("invalid_parameters", "Choose a local emoji or an existing message reaction.");
    }
    const custom = choice.customEmojiGuid ? await this.resolveEmoji(choice.customEmojiGuid) : null;
    const emojiKey = custom ? buildCustomEmojiKey(custom.id) : choice.emoji!;
    const values = {
      messageId: message.id,
      channelId: channel.id,
      createdBy: user.id,
      emojiKey,
      emoji: custom ? null : choice.emoji,
      customEmojiId: custom?.id ?? null,
    };
    const changed = await withLock(`message-reactions:${message.guid}`, async () => {
      await message.reload();
      const existing = await MessageReactionService.listForMessage(message.id, user.id);
      const present = existing.some((entry) => entry.emojiKey === emojiKey);
      // A foreign emoji may be reused from this message, never imported through an arbitrary numeric id.
      if (!choice.remove && custom && guidInstance(custom.guid) !== guidInstance(user.guid) && !present)
        throw new ApplicationError("invalid_parameters", "Choose a local emoji or an existing message reaction.");
      if (!choice.remove && !present && existing.length >= ConfigLibrary.getMaxDistinctReactions())
        throw new ApplicationError(
          "invalid_parameters",
          `This message already has ${ConfigLibrary.getMaxDistinctReactions()} different reactions.`,
        );
      let changed = false;
      await runTransaction(async (transaction) => {
        if (custom && !(await CustomEmoji.findByPk(custom.id, { transaction, lock: transaction.LOCK.UPDATE })))
          throw missing();
        const stored = await Message.findByPk(message.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!stored) throw new ApplicationError("message_not_found", "That message is not available.", 404);
        if (choice.remove) {
          changed =
            (await MessageReaction.destroy({
              where: { messageId: message.id, createdBy: user.id, emojiKey },
              transaction,
            })) > 0;
        } else {
          const [, created] = await MessageReaction.findOrCreate({
            where: { messageId: message.id, createdBy: user.id, emojiKey },
            defaults: values,
            transaction,
          });
          changed = created;
        }
      });
      return changed;
    });
    // Publishing describes the full state and takes its lock again.
    if (changed) await this.emit(message, values, !choice.remove, custom);
    return changed;
  }
}
