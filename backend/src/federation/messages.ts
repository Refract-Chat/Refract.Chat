import { Op, UniqueConstraintError } from "sequelize";

import {
  API_ERROR_MESSAGES,
  FEDERATION_RECENT_MESSAGES,
  GUID,
  IFederatedMessage,
  IFederatedUser,
  IFederationMessageResponse,
  IFederationMessagesResponse,
  IQueuedMessage,
  MediaType,
  SocketEventType,
  fromFederatedMentions,
  guidInstance,
  hasChannelPermission,
  parseFederatedMentionGuids,
  parseMentions,
  toFederatedMentions,
} from "@refract-chat/sdk";

import database from "../../models";
const { Message, MessageMedia, Media, Channel, ServerRole, User, sequelize } = database;

import { ApplicationError } from "../lib/applicationError";
import ConfigLibrary from "../lib/config";
import { generateGuid } from "../lib/utils";
import MediaService from "../services/media";
import MessageService from "../services/message";
import MessageReactionService from "../services/messageReaction";
import MessageReferenceService from "../services/messageReference";
import ServerInviteService from "../services/serverInvite";
import MessageSearchIndexService from "../services/messageSearchIndex";
import MentionService from "../services/mention";
import ChannelMemberService from "../services/channelMember";
import ChannelService from "../services/channel";
import redisStorage from "../redis/redis";
import type { IHeldMessage } from "../redis/federation";
import SocketService from "../services/socket";
import PushService from "../services/push";
import FederationClient, { FederationRequestError } from "./client";
import FederationDelivery from "./delivery";
import { InboxRejection } from "./inbox";
import FederationMedia from "./media";
import FederationOutgoing from "./outgoing";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationShadows, { describeUser } from "./shadows";
import { fromFederatedEmojis, toFederatedEmojis } from "./emojis";
import FederationReactions from "./reactions";

const idList = (value: unknown): number[] => {
  const list = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(list) ? list.filter((id) => Number.isSafeInteger(id)) : [];
};
const iso = (value: unknown) => new Date(value as any).toISOString();
/** How long the answer to one page of history stands before it is asked for again. */
const PAGE_SECONDS = 30;
// Readers arriving while a page is being applied must await it, rather than
// interpreting the throttle as an already-populated cache.
const pendingPages = new Map<string, Promise<void>>();

export interface IAppliedMessage {
  id: number;
  channelId: number;
  created: boolean;
  changed: boolean;
}

/**
 * Messages in channels shared with other instances.
 *
 * The instance that owns a channel stores its messages and decides what may be
 * said there. Others keep copies, sent as each message is written, edited or
 * deleted, and pass their own users' messages to the owner rather than storing
 * them first.
 */
export default class FederationMessages {
  // ==================== Mentions ====================

  /** Content as another instance should get it: mentions name people and roles by GUID. */
  static async contentToWire(content: string, sourceInstance?: string): Promise<string> {
    const qualifyMedia = (text: string) =>
      toFederatedEmojis(text, !sourceInstance || FederationPolicy.isLocal(sourceInstance));
    const mentions = parseMentions(content);
    const userIds = mentions.filter((item) => item.type === "user").map((item) => item.id!);
    const roleIds = mentions.filter((item) => item.type === "role").map((item) => item.id!);
    if (!userIds.length && !roleIds.length) return qualifyMedia(content);
    const users = await FederationShadows.userGuidsById(userIds);
    const roles = roleIds.length
      ? new Map<number, string>(
          (await ServerRole.findAll({ where: { id: roleIds }, attributes: ["id", "guid"] })).map((row: any) => [
            row.id,
            row.guid,
          ]),
        )
      : new Map<number, string>();
    return qualifyMedia(toFederatedMentions(content, (type, id) => (type === "user" ? users.get(id) : roles.get(id))));
  }

  /** Content from another instance with its mentions turned back into our ids. */
  static async contentFromWire(content: string, sourceInstance?: string | null): Promise<string> {
    content = await fromFederatedEmojis(content);
    const guids = parseFederatedMentionGuids(content);
    if (!guids.length) return content;
    const users = await FederationShadows.userIdsByGuid(guids.filter((guid) => guid.startsWith("user:")));
    const roleGuids = guids.filter((guid) => guid.startsWith("role:"));
    const roles = roleGuids.length
      ? new Map<string, number>(
          (await ServerRole.findAll({ where: { guid: roleGuids }, attributes: ["id", "guid"] })).map((row: any) => [
            row.guid,
            row.id,
          ]),
        )
      : new Map<string, number>();
    return fromFederatedMentions(content, (guid) => users.get(guid) ?? roles.get(guid));
  }

  // ==================== Owner: describing messages ====================

  /** Messages as another instance should get them. */
  static async toWire(messages: any[]): Promise<IFederatedMessage[]> {
    if (!messages.length) return [];
    const userIds = new Set<number>();
    for (const message of messages) {
      if (message.createdBy != null) userIds.add(message.createdBy);
      for (const field of ["mentionUserIds", "mentionDirectUserIds", "mentionRoleUserIds"]) {
        for (const id of idList(message[field])) userIds.add(id);
      }
    }
    const replyIds = messages.map((message) => message.replyToMessageId).filter(Boolean);
    const [users, channels, replies, attachments] = await Promise.all([
      FederationShadows.userGuidsById(userIds),
      Channel.findAll({
        where: { id: [...new Set(messages.map((message) => message.channelId))] },
        attributes: ["id", "guid"],
      }),
      replyIds.length ? Message.findAll({ where: { id: replyIds }, attributes: ["id", "guid"] }) : [],
      FederationMedia.attachmentsOf(messages.map((message) => message.id)),
    ]);
    const channelGuids = new Map<number, string>(channels.map((row: any) => [row.id, row.guid]));
    const replyGuids = new Map<number, string>(replies.map((row: any) => [row.id, row.guid]));
    const guids = (value: unknown) =>
      idList(value)
        .map((id) => users.get(id))
        .filter((guid): guid is GUID => !!guid);

    return Promise.all(
      messages.map(async (message) => ({
        guid: message.guid,
        channelGuid: channelGuids.get(message.channelId)!,
        // null for a server event, and for a message whose author has since deleted their account:
        // said outright, since a missing field made the receiver refuse every message sent with it
        authorGuid: message.systemType ? null : (users.get(message.createdBy) ?? null),
        systemType: message.systemType ?? null,
        content: await this.contentToWire(
          message.content ?? "",
          guidInstance(users.get(message.createdBy)) ?? undefined,
        ),
        replyToGuid: message.replyToMessageId ? (replyGuids.get(message.replyToMessageId) ?? null) : null,
        isEdited: !!message.isEdited,
        isUrgent: !!message.isUrgent,
        mentionEveryone: !!message.mentionEveryone,
        mentionUserGuids: guids(message.mentionUserIds),
        mentionDirectUserGuids: guids(message.mentionDirectUserIds),
        mentionRoleUserGuids: guids(message.mentionRoleUserIds),
        hiddenReason: message.hiddenReason ?? null,
        attachments: attachments.get(message.id) ?? [],
        reactions: await FederationReactions.snapshot(message),
        invite: await ServerInviteService.wireForMessage(message),
        createdAt: iso(message.createdAt),
        updatedAt: iso(message.updatedAt),
      })),
    );
  }

  /** One message by id, as another instance should get it, with its author. */
  static async describe(
    messageId: number,
  ): Promise<{ message: IFederatedMessage; author: IFederatedUser | null } | null> {
    const row = await Message.findByPk(messageId);
    if (!row) return null;
    const [message] = await this.toWire([row]);
    if ((row.systemType === "member_joined" || row.systemType === "calendar_event_reminder") && message?.channelGuid)
      return { message, author: null };
    const author = await User.findByPk(row.createdBy);
    if (!message?.authorGuid || !message.channelGuid || !author) return null;
    return { message, author: await describeUser(author) };
  }

  // ==================== Copies: storing what owners send ====================

  /**
   * Store a message the owner of its channel sent. Returns its id here, and
   * whether it is new or changed, or null for a channel we hold no copy of.
   *
   * `live` is for events from the inbox. Those never bring words of one of our
   * own users we didn't send: our users' messages reach the owner through us,
   * so an event claiming otherwise is someone speaking for them. One we did
   * send but never heard back about is taken, in the words we sent. The owner
   * may still hide or delete them. Nor do events bring back a message deleted
   * since they were sent.
   */
  static async apply(
    instance: any,
    wire: IFederatedMessage,
    author?: IFederatedUser | null,
    options: { live?: boolean } = {},
  ): Promise<IAppliedMessage | null> {
    if (options.live && (await redisStorage.federation.isTombstoned(this.tombstoneKey(wire.channelGuid, wire.guid)))) {
      return null;
    }
    const channel = await Channel.findOne({ where: { guid: wire.channelGuid, instanceId: instance.id } });
    if (!channel) return null;

    const system = wire.systemType === "member_joined" || wire.systemType === "calendar_event_reminder";
    if (
      system &&
      (!channel.serverId ||
        channel.type !== "SERVER_TEXT" ||
        wire.authorGuid !== null ||
        guidInstance(wire.guid) !== guidInstance(channel.guid))
    ) {
      throw new InboxRejection("server events belong only to their server channel's owner");
    }
    // an ordinary message without an author is one whose author deleted their account; only
    // the channel's owner sends those (the schema checks), and it is kept as by a deleted user
    let authorId: number | null = null;
    if (wire.authorGuid) {
      authorId = (await FederationShadows.userIdsByGuid([wire.authorGuid])).get(wire.authorGuid) ?? null;
      if (!authorId && author?.guid === wire.authorGuid)
        authorId = await FederationShadows.upsertUser(instance, author);
      if (!authorId) authorId = (await FederationShadows.resolveUser(instance, wire.authorGuid))?.id ?? null;
      if (!authorId) return null;
    }

    let existing = await Message.findOne({ where: { guid: wire.guid } });
    // a new message in a one-to-one conversation from someone ours wouldn't take one from: the
    // owner asked us before storing it, so this one skipped that, and it isn't kept here
    if (
      options.live &&
      !existing &&
      authorId &&
      !channel.serverId &&
      (await ChannelService.messagingRefusal(channel.id, authorId))
    ) {
      throw new InboxRejection("the recipient does not take messages from its author");
    }
    const heldInvite = existing?.inviteData ? JSON.parse(existing.inviteData) : null;
    if (heldInvite && wire.invite && heldInvite.guid !== wire.invite.guid)
      throw new InboxRejection("a message cannot change the invitation it carries");
    // A previously verified terminal card remains readable after its server is
    // deleted or goes offline. Incoming metadata cannot reopen or replace it.
    const answered = heldInvite && heldInvite.status !== "pending";
    const invitation =
      !answered && wire.invite && authorId !== null
        ? await ServerInviteService.forMessage(instance, channel, authorId, wire.invite)
        : null;
    if (invitation?.invite.messageId && invitation.invite.messageId !== existing?.id) {
      // Owner verification can make an HTTP request. While it was pending, the
      // inbox or forwardSend reply may have stored and bound this same message.
      const bound = await Message.findByPk(invitation.invite.messageId);
      if (bound?.guid !== wire.guid || bound.channelId !== channel.id)
        throw new InboxRejection("invitation already belongs to another message");
      existing = bound;
    }
    const ours = !!wire.authorGuid && options.live && FederationPolicy.isLocal(guidInstance(wire.authorGuid));
    let content: string;
    if (ours && existing) {
      content = existing.content;
    } else if (ours) {
      const minted = await redisStorage.federation.mintedMessage(wire.guid);
      if (!minted || minted.userId !== authorId || minted.channelGuid !== wire.channelGuid) {
        throw new InboxRejection("our users' messages only reach the owner through us");
      }
      content = minted.content;
    } else {
      content = await this.contentFromWire(wire.content, guidInstance(wire.authorGuid) ?? instance.baseUrl);
    }
    // who it pings is worked out here, from our copy of the roles and members
    const mentions = MentionService.toColumns(
      wire.systemType === "calendar_event_reminder"
        ? { userIds: [], directUserIds: [], roleUserIds: [], everyone: false }
        : await MentionService.resolveAudience(channel.id, content, authorId ?? undefined),
    );
    const reply = wire.replyToGuid
      ? await Message.findOne({ where: { guid: wire.replyToGuid, channelId: channel.id }, attributes: ["id"] })
      : null;
    const values = {
      content,
      systemType: wire.systemType ?? null,
      ...mentions,
      isEdited: wire.isEdited,
      isUrgent: wire.isUrgent,
      hiddenReason: wire.hiddenReason,
      replyToMessageId: reply?.id ?? null,
      ...(invitation ? invitation.columns : {}),
    };
    const version = new Date(wire.updatedAt);

    if (ours && existing) {
      Object.assign(values, {
        content: existing.content,
        isEdited: !!existing.isEdited,
        mentionUserIds: existing.mentionUserIds,
        mentionDirectUserIds: existing.mentionDirectUserIds,
        mentionRoleUserIds: existing.mentionRoleUserIds,
        mentionEveryone: existing.mentionEveryone,
      });
    }
    if (existing) {
      const applied = await this.applyChanges(existing, channel.id, values, version);
      await FederationReactions.apply(instance, existing, wire.reactions);
      if (invitation) await ServerInviteService.bindMessage(invitation.invite, existing.id);
      return applied;
    }

    const media = (await Promise.all(wire.attachments.map((ref) => FederationMedia.upsertRef(ref)))).filter(Boolean);
    try {
      const created = await sequelize.transaction(async (transaction: any) => {
        const row = await Message.create(
          {
            guid: wire.guid,
            channelId: channel.id,
            createdBy: authorId,
            ...values,
            remoteVersion: version,
            createdAt: new Date(wire.createdAt),
            updatedAt: version,
          },
          { transaction },
        );
        if (media.length) {
          const ids = media.map((file: any) => file.id);
          await MessageMedia.bulkCreate(
            ids.map((mediaId: number) => ({ messageId: row.id, mediaId })),
            { transaction },
          );
          // our own files, sent with one of our users' messages, are linked again as it lands
          await MediaService.markMedia(ids, "linked", transaction);
        }
        // a direct message someone hid comes back to their list with it
        await ChannelMemberService.showToAll(channel.id, transaction);
        return row;
      });
      MessageSearchIndexService.indexMessages([created.id]);
      await FederationReactions.apply(instance, created, wire.reactions);
      if (invitation) await ServerInviteService.bindMessage(invitation.invite, created.id);
      return { id: created.id, channelId: channel.id, created: true, changed: true };
    } catch (error) {
      // the same message arrived twice at once: the owner's reply and its event
      if (!(error instanceof UniqueConstraintError)) throw error;
      const row = await Message.findOne({ where: { guid: wire.guid } });
      if (!row) throw error;
      const applied = await this.applyChanges(row, channel.id, values, version);
      await FederationReactions.apply(instance, row, wire.reactions);
      if (invitation) await ServerInviteService.bindMessage(invitation.invite, row.id);
      return applied;
    }
  }

  /**
   * Bring a copy up to the owner's version of it. Events can arrive out of
   * order, so one older than the version already applied is ignored rather
   * than undoing a later edit.
   */
  private static async applyChanges(row: any, channelId: number, values: any, version: Date): Promise<IAppliedMessage> {
    if (row.channelId !== channelId) throw new InboxRejection("a message can't move between channels");
    if ((row.systemType ?? null) !== (values.systemType ?? null))
      throw new InboxRejection("a message can't change its event type");
    const unchanged = { id: row.id, channelId, created: false, changed: false };
    if (row.remoteVersion && new Date(row.remoteVersion).getTime() > version.getTime()) return unchanged;
    const changed =
      row.content !== values.content ||
      !!row.isEdited !== values.isEdited ||
      (row.hiddenReason ?? null) !== values.hiddenReason ||
      (values.inviteData !== undefined && row.inviteData !== values.inviteData);
    if (changed) {
      await row.update({ ...values, remoteVersion: version });
      MessageSearchIndexService.indexMessages([row.id]);
    } else if (!row.remoteVersion || new Date(row.remoteVersion).getTime() !== version.getTime()) {
      await row.update({ remoteVersion: version });
    }
    return changed ? { ...unchanged, changed: true } : unchanged;
  }

  /** Tombstones are per channel: an instance can only ever silence messages in its own channels. */
  private static tombstoneKey(channelGuid: GUID, messageGuid: GUID): string {
    return `${channelGuid}/${messageGuid}`;
  }

  /** Tell our users about a message that arrived or changed, as for one written here. */
  static async announce(applied: IAppliedMessage | null): Promise<void> {
    if (!applied) return;
    if (applied.created) {
      const [message] = await ServerInviteService.attachToMessages([
        await MessageReferenceService.attachToMessage(await MessageService.getByIdWithAuthor(applied.id)),
      ]);
      message.reactions = await MessageReactionService.listForMessage(applied.id, 0);
      await SocketService.emitToChannel(applied.channelId, SocketEventType.CHANNEL_MESSAGE_ADDED, { message });
      // Calendar history must not bypass the attendee's personal reminder settings.
      if (message.systemType !== "calendar_event_reminder") PushService.queueMessage(applied.id);
    } else if (applied.changed) {
      const updated = await Message.findByPk(applied.id);
      if (updated) {
        await SocketService.emitToChannel(
          applied.channelId,
          SocketEventType.CHANNEL_MESSAGE_UPDATED,
          MessageService.updatedEvent(updated),
        );
        for (const card of await ServerInviteService.cardsFor([applied.id]))
          await SocketService.emitToChannel(applied.channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, card);
      }
    }
  }

  /** Remove our copy of a message the owner deleted. */
  static async removeCopy(instance: any, messageGuid: GUID, channelGuid: GUID): Promise<void> {
    // remembered even with no copy here yet: the message itself may still be on its way
    await redisStorage.federation.tombstone(this.tombstoneKey(channelGuid, messageGuid));
    const channel = await Channel.findOne({
      where: { guid: channelGuid, instanceId: instance.id },
      attributes: ["id"],
    });
    if (!channel) return;
    const message = await Message.findOne({ where: { guid: messageGuid, channelId: channel.id }, attributes: ["id"] });
    if (!message) return;
    if (!(await MessageService.delete(message.id))) return;
    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_MESSAGE_DELETED, {
      messageId: message.id,
      channelId: channel.id,
    });
  }

  // ==================== Copies: our users writing in someone else's channel ====================

  private static async owner(channel: any) {
    const domain = guidInstance(channel.guid);
    FederationPolicy.assertAllowed(domain);
    return { domain, instance: await InstanceRegistry.resolve(domain) };
  }

  /**
   * Send to a channel another instance owns. We name the message, and the
   * owner checks and stores it under that name; we keep the copy it answers
   * with, and show it as any other.
   *
   * The name stays the same across tries: a client sending again with the
   * same nonce, or a second try here after the first got no answer, is stored
   * once. Should the answer never come, the owner's event about the message
   * is taken in its place (see `apply`).
   */
  static async forwardSend(
    user: any,
    channel: any,
    body: any,
    trusted: { inviteGuid?: string; messageGuid?: string } = {},
  ) {
    return (await this.forward(user, channel, body, trusted, false)).message;
  }

  /**
   * As `forwardSend`, for a client that shows held messages: when the
   * channel's instance can't take the message now, it is held here and sent
   * as soon as that instance answers (FederationOutgoing), and this answers
   * `queued` instead of failing. A refusal still fails: only "not now" waits.
   */
  static forwardOrHold(
    user: any,
    channel: any,
    body: any,
  ): Promise<{ message: any; queued?: undefined } | { message?: undefined; queued: IQueuedMessage }> {
    return this.forward(user, channel, body, {}, true);
  }

  private static async forward(
    user: any,
    channel: any,
    body: any,
    trusted: { inviteGuid?: string; messageGuid?: string },
    mayHold: boolean,
  ): Promise<{ message: any; queued?: undefined } | { message?: undefined; queued: IQueuedMessage }> {
    if (body.content !== undefined && typeof body.content !== "string") {
      throw new ApplicationError("invalid_parameters", "content must be a string");
    }
    const refusal = await ChannelService.messagingRefusal(channel.id, user.id);
    if (refusal) throw new ApplicationError(refusal, API_ERROR_MESSAGES[refusal], 403);
    const nonce = typeof body.nonce === "string" && /^[A-Za-z0-9-]{8,64}$/.test(body.nonce) ? body.nonce : null;
    const guid =
      trusted.messageGuid ??
      (nonce
        ? await redisStorage.federation.messageGuidFor(user.id, nonce, generateGuid("message"))
        : generateGuid("message"));
    // a held message is found again by its nonce, so one sent without can only be sent now
    const holdable = mayHold && !!nonce;
    if (holdable) {
      // sent again while it waits: it waits once, as it was first written
      const waiting = await FederationOutgoing.waiting(guid, user.id, channel.id);
      if (waiting) return { queued: waiting };
    }

    let replyToGuid: string | null = null;
    let replyToMessageId: number | null = null;
    if (body.replyToMessageId !== undefined && body.replyToMessageId !== null) {
      const target = await MessageService.getVisibleInChannel(Number(body.replyToMessageId), channel.id, user.id);
      if (!target) throw new ApplicationError("message_not_found", "cannot reply to that message", 404);
      replyToGuid = target.guid;
      replyToMessageId = target.id;
    }

    // files go as references: they stay here, and the owner and everyone else fetch them from us
    const files = await this.ownAttachments(user.id, body.mediaIds);

    const { domain, instance } = await this.owner(channel);
    const sender = await User.findByPk(user.id);
    const content = typeof body.content === "string" ? body.content.trim() : "";
    await redisStorage.federation.rememberMinted(guid, { userId: user.id, channelGuid: channel.guid, content });
    const fileIds = files.map((file: any) => file.id);
    const urgent = body.urgent === true;
    const hold = () =>
      FederationOutgoing.hold({
        guid,
        nonce,
        userId: user.id,
        channelId: channel.id,
        channelGuid: channel.guid,
        domain,
        content,
        replyToMessageId,
        replyToGuid,
        urgent,
        mediaIds: fileIds,
      });
    // its instance is out of reach, or earlier messages still wait for it: this one waits here, after them
    if (holdable && (await FederationOutgoing.mustWait(channel.id, instance))) return { queued: await hold() };

    // linked before the owner sees them, so it and everyone it tells can fetch them at once
    if (fileIds.length) await MediaService.markMedia(fileIds, "linked");
    let message;
    try {
      message = await this.storeAtOwner(
        sender,
        channel,
        { guid, content, replyToGuid, urgent, files, inviteGuid: trusted.inviteGuid },
        { again: true },
      );
    } catch (error) {
      // not now, but perhaps later: kept and sent when its instance answers, rather than handed back
      if (holdable && error instanceof FederationRequestError && error.retryable) return { queued: await hold() };
      // the composer keeps them for sending again; should the owner have stored the message after
      // all, its event links them again here, and nothing still in use is ever cleaned up
      if (fileIds.length) await Media.update({ status: "pending" }, { where: { id: fileIds, status: "linked" } });
      throw error;
    }
    // it may have been given up on before, and is sent now that its writer tried again
    if (holdable) await FederationOutgoing.settled(guid, message);
    return { message };
  }

  /**
   * Send a message that was held for its channel's owner (FederationOutgoing),
   * as whoever wrote it, if it is still theirs to say there. Answers it as
   * stored. Throws the owner's refusal, or that it can't take it now.
   */
  static async sendHeld(held: IHeldMessage) {
    const [channel, sender] = await Promise.all([Channel.findByPk(held.channelId), User.findByPk(held.userId)]);
    if (!channel?.instanceId || channel.guid !== held.channelGuid || !sender) {
      throw new ApplicationError("channel_not_found", API_ERROR_MESSAGES.channel_not_found, 404);
    }
    // required here: the permission service reaches most of the backend, which reaches back here
    const PermissionService = require("../services/permission")
      .default as typeof import("../services/permission").default;
    const permissions = await PermissionService.getUserChannelPermissions(channel.id, sender.id);
    if (!hasChannelPermission(permissions, "view_channel") || !hasChannelPermission(permissions, "send_messages")) {
      throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
    }
    const refusal = await ChannelService.messagingRefusal(channel.id, sender.id);
    if (refusal) throw new ApplicationError(refusal, API_ERROR_MESSAGES[refusal], 403);
    const files = held.mediaIds.length
      ? await MediaService.getOwnedMediaByIds(held.mediaIds, sender.id, MediaType.MESSAGE_ATTACHMENT)
      : [];
    return this.storeAtOwner(
      sender,
      channel,
      { guid: held.guid, content: held.content, replyToGuid: held.replyToGuid, urgent: held.urgent, files },
      // the queue tries again by itself
      { again: false },
    );
  }

  /**
   * Ask a channel's owner to store one of our users' messages under the name
   * we gave it, keep the copy it answers with, and tell our people of it.
   * Answers the message as its writer's client gets it. `again` tries once
   * more at once when the first try gets no answer.
   */
  private static async storeAtOwner(
    sender: any,
    channel: any,
    wire: {
      guid: string;
      content: string;
      replyToGuid: string | null;
      urgent: boolean;
      files: any[];
      inviteGuid?: string;
    },
    options: { again: boolean },
  ) {
    const { domain, instance } = await this.owner(channel);
    const content = await this.contentToWire(wire.content);
    const send = () =>
      FederationClient.request(domain, "POST", `/channels/${encodeURIComponent(channel.guid)}/messages`, {
        actor: sender.guid,
        body: {
          guid: wire.guid,
          content,
          replyToGuid: wire.replyToGuid,
          urgent: wire.urgent,
          attachments: wire.files.map((file: any) => FederationMedia.toRef(file)),
          ...(wire.inviteGuid ? { inviteGuid: wire.inviteGuid } : {}),
        },
        expect: "message",
      });
    let answer;
    try {
      answer = await send();
    } catch (error) {
      // no answer, or a passing failure: once more, under the same name, which the owner stores only once
      if (!options.again || !(error instanceof FederationRequestError) || !error.retryable) throw error;
      answer = await send();
    }
    const { message } = answer;
    // the owner stores what we sent under the name we gave it, or nothing at all
    if (message.guid !== wire.guid || message.authorGuid !== sender.guid || message.channelGuid !== channel.guid) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        502,
      );
    }
    const applied = await this.apply(instance, message, await describeUser(sender));
    if (!applied) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        502,
      );
    }
    await this.announce(applied);
    const projected = await this.projected(applied.id);
    // the owner took it: the sender sees it delivered, as for a message to one of our channels
    const subject = { kind: "message" as const, id: applied.id, channelId: channel.id, userId: sender.id };
    return { ...projected, delivery: await FederationDelivery.taken(subject, domain) };
  }

  /** A message held here as its writer's client gets it: with its author, what it replies to and any invitation. */
  static async projected(messageId: number) {
    const [projected] = await ServerInviteService.attachToMessages([
      await MessageReferenceService.attachToMessage(await MessageService.getByIdWithAuthor(messageId)),
    ]);
    return projected;
  }

  /** A user's uploads for a message to another instance's channel, checked as for one here. */
  private static async ownAttachments(userId: number, value: unknown): Promise<any[]> {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new ApplicationError("invalid_parameters", "mediaIds must be an array");
    const ids = [...new Set(value.map((id) => Number.parseInt(String(id), 10)))];
    if (!ids.length) return [];
    const max = ConfigLibrary.getUploadConfig().maxAttachmentsPerMessage;
    if (ids.length > max) throw new ApplicationError("invalid_parameters", `maximum ${max} media items allowed`);
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new ApplicationError("invalid_parameters", "invalid media ids");
    }
    const files = await MediaService.getOwnedMediaByIds(ids, userId, MediaType.MESSAGE_ATTACHMENT, "pending");
    if (files.length !== ids.length) throw new ApplicationError("invalid_parameters", "invalid media ids");
    return files;
  }

  /** Edit a message in a channel another instance owns. */
  static async forwardEdit(user: any, channel: any, messageId: number, content: unknown) {
    const message = await MessageService.getVisibleInChannel(messageId, channel.id, user.id);
    if (!message) throw new ApplicationError("message_not_found", API_ERROR_MESSAGES.message_not_found, 404);
    if (typeof content !== "string" || !content.trim()) {
      throw new ApplicationError("content_required", API_ERROR_MESSAGES.content_required);
    }
    const { domain, instance } = await this.owner(channel);
    const sender = await User.findByPk(user.id);
    const { message: wire } = await FederationClient.request(
      domain,
      "PATCH",
      `/messages/${encodeURIComponent(message.guid)}`,
      { actor: sender.guid, body: { content: await this.contentToWire(content) }, expect: "message" },
    );
    const applied = await this.apply(instance, wire);
    await this.announce(applied);
    return Message.findByPk(message.id);
  }

  /**
   * A page of a channel another instance owns, asked of the owner when what is
   * held here falls short of it: history from before we subscribed, or a
   * stretch whose deliveries never arrived. `before` and `after` bound it as the
   * reader asked. What it answers is applied, and anything we hold in the
   * stretch it covers that it no longer has is removed. Each page is asked at
   * most every half minute.
   */
  static fetchPage(
    user: any,
    channel: any,
    before: Date | null,
    limit: number,
    after: Date | null = null,
  ): Promise<void> {
    const key = `page:${channel.id}:${before?.getTime() ?? "latest"}:${after?.getTime() ?? "start"}:${limit}`;
    const pending = pendingPages.get(key);
    if (pending) return pending;
    const request = this.fetchPageNow(key, user, channel, before, limit, after).finally(() => {
      if (pendingPages.get(key) === request) pendingPages.delete(key);
    });
    pendingPages.set(key, request);
    return request;
  }

  private static async fetchPageNow(
    key: string,
    user: any,
    channel: any,
    before: Date | null,
    limit: number,
    after: Date | null,
  ): Promise<void> {
    if (!(await redisStorage.federation.throttle(key, PAGE_SECONDS))) return;
    try {
      const { domain, instance } = await this.owner(channel);
      const reader = await User.findByPk(user.id, { attributes: ["guid"] });
      const query = `?limit=${limit}${before ? `&before=${encodeURIComponent(before.toISOString())}` : ""}${after ? `&after=${encodeURIComponent(after.toISOString())}` : ""}`;
      const { messages, users } = await FederationClient.request(
        domain,
        "GET",
        `/channels/${encodeURIComponent(channel.guid)}/messages${query}`,
        { actor: reader.guid, expect: "messages" },
      );
      await FederationShadows.upsertUsers(instance, users);
      // old history, there for whoever asked; nobody else is told of it as new
      for (const message of messages) await this.apply(instance, message);
      const times = messages.map((message) => Date.parse(message.createdAt));
      // a full page covers back to its oldest message; a short one, to the start of the channel
      const from = messages.length >= limit ? new Date(Math.min(...times)) : after;
      // up to `before`, or for the latest page up to its newest, by the owner's own clock
      const until = before ?? (times.length ? new Date(Math.max(...times)) : null);
      if (until)
        await this.removeMissing(instance, channel.guid, messages, from, until, {
          untilIncluded: !before,
          // A limit can split messages at the oldest timestamp; their absence
          // does not prove deletion. An explicit after bound is exclusive too.
          fromIncluded: false,
        });
    } catch (error) {
      // An owner that can't be reached keeps the claim, so readers are shown what is
      // held rather than each waiting out the timeout. Anything else asks again next time
      const unreachable = (error as any)?.code === "federation_instance_unreachable";
      if (!unreachable) await redisStorage.federation.releaseThrottle(key);
      throw error;
    }
  }

  /**
   * The latest messages of channels we hold copies of, as their owner answered
   * a join or a catch-up: each is applied, and anything we hold in the time
   * they cover that the owner no longer has is removed. `asOf` is when the
   * owner read them, by its clock; anything newer may have arrived since.
   */
  static async applyLatest(
    instance: any,
    channelGuids: GUID[],
    messages: IFederatedMessage[],
    asOf: number,
    options: { announce?: boolean } = {},
  ): Promise<void> {
    const byChannel = new Map<GUID, IFederatedMessage[]>();
    for (const message of messages) {
      byChannel.set(message.channelGuid, [...(byChannel.get(message.channelGuid) ?? []), message]);
    }
    for (const channelGuid of channelGuids) {
      const latest = byChannel.get(channelGuid) ?? [];
      for (const message of latest) {
        const applied = await this.apply(instance, message);
        if (options.announce) await this.announce(applied);
      }
      const from =
        latest.length >= FEDERATION_RECENT_MESSAGES
          ? new Date(Math.min(...latest.map((message) => Date.parse(message.createdAt))))
          : null;
      await this.removeMissing(instance, channelGuid, latest, from, new Date(asOf), { untilIncluded: true });
    }
  }

  /**
   * Remove the copies in a stretch of a channel's history its owner has just
   * answered for in full, that weren't in its answer: it deleted them while
   * we weren't told. `from` null is the start of the channel.
   */
  private static async removeMissing(
    instance: any,
    channelGuid: GUID,
    kept: IFederatedMessage[],
    from: Date | null,
    until: Date,
    options: { untilIncluded: boolean; fromIncluded?: boolean },
  ): Promise<void> {
    const channel = await Channel.findOne({
      where: { guid: channelGuid, instanceId: instance.id },
      attributes: ["id"],
    });
    if (!channel) return;
    const createdAt: Record<symbol, Date> = { [options.untilIncluded ? Op.lte : Op.lt]: until };
    if (from) createdAt[options.fromIncluded === false ? Op.gt : Op.gte] = from;
    const gone = await Message.findAll({
      where: {
        channelId: channel.id,
        createdAt,
        ...(kept.length ? { guid: { [Op.notIn]: kept.map((message) => message.guid) } } : {}),
      },
      attributes: ["guid"],
    });
    for (const row of gone) await this.removeCopy(instance, row.guid, channelGuid);
  }

  /** Delete a message in a channel another instance owns. */
  static async forwardDelete(user: any, channel: any, messageId: number) {
    const message = await MessageService.getVisibleInChannel(messageId, channel.id, user.id);
    if (!message) throw new ApplicationError("message_not_found", API_ERROR_MESSAGES.message_not_found, 404);
    const { domain, instance } = await this.owner(channel);
    const sender = await User.findByPk(user.id);
    await FederationClient.request(domain, "DELETE", `/messages/${encodeURIComponent(message.guid)}`, {
      actor: sender.guid,
    });
    await this.removeCopy(instance, message.guid, channel.guid);
  }
}
