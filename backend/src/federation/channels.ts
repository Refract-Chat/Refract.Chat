import { Op } from "sequelize";

import {
  API_ERROR_MESSAGES,
  ChannelType,
  FEDERATION_RECENT_MESSAGES,
  GUID,
  IFederatedPrivateChannelSnapshot,
  IFederationPrivateChannelResponse,
  SocketEventType,
  guidInstance,
} from "@refract-chat/sdk";

import database from "../../models";
const { Channel, ChannelMember, User, sequelize } = database;

import { ApplicationError } from "../lib/applicationError";
import redisStorage from "../redis/redis";
import ChannelService from "../services/channel";
import ChannelMemberService from "../services/channelMember";
import UserService from "../services/user";
import SocketService from "../services/socket";
import { withLock } from "../redis/locks";
import FederationAudience from "./audience";
import FederationClient from "./client";
import { withCopyLock } from "./locks";
import { InboxRejection } from "./inbox";
import FederationMessages from "./messages";
import Outbox, { createActivity } from "./outbox";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationShadows, { describeUsers } from "./shadows";

/**
 * DMs and group chats with people on other instances.
 *
 * Whoever starts a conversation, their instance owns it: it stores the
 * messages and keeps the member list. The other members' instances hold
 * copies, sent whenever the members change, and pass their users' messages,
 * invitations and departures to the owner.
 */
export default class FederationChannels {
  // ==================== Owner ====================

  /** One of our conversations with everyone in it, or null for anything else. */
  static async buildSnapshot(channelId: number): Promise<IFederatedPrivateChannelSnapshot | null> {
    const channel = await Channel.findByPk(channelId);
    if (!channel || channel.instanceId || channel.serverId || channel.type !== ChannelType.PRIVATE) return null;
    const members = await ChannelMember.findAll({ where: { channelId } });
    const users = await User.findAll({ where: { id: members.map((member: any) => member.userId) } });
    const guids = new Map<number, string>(users.map((user: any) => [user.id, user.guid]));
    return {
      version: Date.now(),
      channel: {
        guid: channel.guid,
        serverGuid: null,
        categoryGuid: null,
        type: channel.type,
        name: channel.name ?? null,
        description: channel.description ?? null,
        position: 0,
        isPrivate: false,
        slowModeSeconds: 0,
        userLimit: 0,
        syncedWithCategory: false,
        createdByGuid: guids.get(channel.createdBy) ?? null,
        overrides: [],
        createdAt: new Date(channel.createdAt).toISOString(),
      },
      members: members
        .filter((member: any) => guids.has(member.userId))
        .map((member: any) => ({ userGuid: guids.get(member.userId)!, role: member.role ?? "MEMBER" })),
      users: await describeUsers(users),
    };
  }

  /** What the owner answers a member's instance with: the conversation and its latest messages. */
  static async describe(channelId: number): Promise<IFederationPrivateChannelResponse | null> {
    const snapshot = await this.buildSnapshot(channelId);
    if (!snapshot) return null;
    const rows = await database.Message.findAll({
      where: { channelId },
      order: [["createdAt", "DESC"]],
      limit: FEDERATION_RECENT_MESSAGES,
    });
    return { snapshot, messages: await FederationMessages.toWire(rows) };
  }

  // ==================== Copies ====================

  /**
   * Bring our copy of a conversation in line with its owner's. Returns the
   * local channel id, or null when older than ours or none of ours are in it.
   */
  static async applySnapshot(
    instance: any,
    snapshot: IFederatedPrivateChannelSnapshot,
    options: { admit?: number[] } = {},
  ): Promise<number | null> {
    return withCopyLock(`channel:${snapshot.channel.guid}`, () => this.applySnapshotNow(instance, snapshot, options));
  }

  private static async applySnapshotNow(
    instance: any,
    snapshot: IFederatedPrivateChannelSnapshot,
    options: { admit?: number[] },
  ): Promise<number | null> {
    const wire = snapshot.channel;
    const existing = await Channel.findOne({ where: { guid: wire.guid } });
    if (existing && existing.instanceId !== instance.id)
      throw new InboxRejection("conversation is held as someone else's");
    if (existing?.remoteVersion && existing.remoteVersion.getTime() >= snapshot.version) return null;

    const userIds = await FederationShadows.upsertUsers(instance, snapshot.users);
    const listed = snapshot.members
      .map((member) => ({ userId: userIds.get(member.userGuid), role: member.role }))
      .filter((member): member is { userId: number; role: string } => !!member.userId);
    const listedLocals = new Set<number>(
      (
        await User.findAll({
          where: { id: listed.map((member) => member.userId), instanceId: null },
          attributes: ["id"],
        })
      ).map((row: any) => row.id),
    );

    const before = new Set<number>(
      existing
        ? (await ChannelMember.findAll({ where: { channelId: existing.id }, attributes: ["userId"] })).map(
            (row: any) => row.userId,
          )
        : [],
    );

    // our people join a conversation elsewhere only as they would one here
    const remoteIds = listed.map((member) => member.userId).filter((id) => !listedLocals.has(id));
    const admitted = new Set<number>();
    for (const userId of listedLocals) {
      if (before.has(userId) || options.admit?.includes(userId) || (await this.mayJoin(userId, remoteIds))) {
        admitted.add(userId);
      }
    }
    const members = listed.filter((member) => !listedLocals.has(member.userId) || admitted.has(member.userId));
    const locals = admitted;

    // ours it wouldn't put in it: the owner is told, and takes them out again
    const declined = [...listedLocals].filter((userId) => !admitted.has(userId));
    if (declined.length) {
      const guids = [...(await FederationShadows.userGuidsById(declined)).values()];
      await Outbox.publish(createActivity("channel.members.declined", { channelGuid: wire.guid, userGuids: guids }), [
        instance.baseUrl,
      ]);
    }

    // An active call stays on its selected host after its last local member
    // leaves. Keep the owner's current membership copy until that call ends.
    if (!locals.size) {
      if (
        existing &&
        members.length &&
        (await this.hostsActiveCall(
          existing,
          members.map((member) => member.userId),
        ))
      )
        return this.store(instance, snapshot, userIds, members, before, existing);
      if (existing) await this.dropCopy(existing.id, before);
      return null;
    }

    if (existing) return this.store(instance, snapshot, userIds, members, before, existing);
    // new to us: we may have started the same conversation ourselves at the same time
    const everyone = listed.map((member) => member.userId);
    return withLock(ChannelService.privateChannelLock(everyone), async () => {
      if (!(await this.olderThanOurs(instance, snapshot, everyone))) return null;
      return this.store(instance, snapshot, userIds, members, before, null);
    });
  }

  /**
   * A conversation another instance started that is new to us, compared with
   * one we started among the same people, which happens when both are started
   * at once. Both instances keep the older; at the very same moment, neither,
   * and the people start again. False when theirs is the one to go: its owner
   * is then sent ours, so that it lets go of its own.
   */
  private static async olderThanOurs(
    instance: any,
    snapshot: IFederatedPrivateChannelSnapshot,
    memberIds: number[],
  ): Promise<boolean> {
    const ours = await ChannelService.findPrivateChannelByMembers(memberIds, { ours: true });
    if (!ours) return true;
    const oursAt = new Date(ours.createdAt).getTime();
    const theirsAt = Date.parse(snapshot.channel.createdAt);
    if (oursAt < theirsAt) {
      await Outbox.publishSnapshot("channel", ours.id, [instance.baseUrl]);
      return false;
    }
    await this.dropOurs(ours);
    return oursAt !== theirsAt;
  }

  /** Delete a conversation we own that gave way to another, telling everyone in it. */
  private static async dropOurs(channel: any) {
    const domains = await FederationAudience.forPrivateChannel(channel.id);
    const members = (await ChannelMember.findAll({ where: { channelId: channel.id }, attributes: ["userId"] })).map(
      (row: any) => row.userId,
    );
    await this.dropCopy(channel.id, members);
    if (domains.length) {
      await Outbox.publish(createActivity("channel.removed", { channelGuid: channel.guid, userGuids: null }), domains);
    }
  }

  /** Save a conversation's copy as its owner described it, and tell our people what changed. */
  private static async store(
    instance: any,
    snapshot: IFederatedPrivateChannelSnapshot,
    userIds: Map<string, number>,
    members: { userId: number; role: string }[],
    before: Set<number>,
    existing: any,
  ): Promise<number> {
    const wire = snapshot.channel;
    const channelId: number = await sequelize.transaction(async (transaction: any) => {
      const values = {
        serverId: null,
        categoryId: null,
        type: ChannelType.PRIVATE,
        name: wire.name,
        description: wire.description,
        createdBy: (wire.createdByGuid && userIds.get(wire.createdByGuid)) || members[0].userId,
        instanceId: instance.id,
        remoteVersion: new Date(snapshot.version),
        remoteSyncedAt: new Date(),
      };
      const channel = existing
        ? await existing.update(values, { transaction })
        : await Channel.create({ guid: wire.guid, ...values }, { transaction });
      for (const member of members) {
        const row = await ChannelMember.findOne({
          where: { channelId: channel.id, userId: member.userId },
          transaction,
        });
        // hidden and cleared are each person's own, kept across updates
        if (row) await row.update({ role: member.role }, { transaction });
        else
          await ChannelMember.create(
            { channelId: channel.id, userId: member.userId, role: member.role },
            { transaction },
          );
      }
      await ChannelMember.destroy({
        where: { channelId: channel.id, userId: { [Op.notIn]: members.map((member) => member.userId) } },
        transaction,
      });
      return channel.id;
    });

    const updated = await ChannelService.getPrivateChannel(channelId);
    await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_PRIVATE_CREATED, { channel: updated });
    for (const userId of before) {
      if (members.some((member) => member.userId === userId)) continue;
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId, userId });
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId, userId });
    }
    return channelId;
  }

  /**
   * Whether another instance may put one of our users in a conversation, as
   * the rules here would: never with anyone blocked either way, and only with
   * someone in it whom they let message them ("Who can message me"), so this
   * is never a way to reach strangers.
   */
  private static async mayJoin(userId: number, remoteIds: number[]): Promise<boolean> {
    let allowed = false;
    for (const otherId of remoteIds) {
      const refusal = await UserService.messagingRefusal(otherId, userId);
      if (refusal === "messaging_blocked") return false;
      if (!refusal) allowed = true;
    }
    return allowed;
  }

  /** Forget a copied conversation, telling whoever of ours was in it. */
  private static async dropCopy(channelId: number, memberIds: Iterable<number>) {
    await ChannelService.delete(channelId);
    for (const userId of memberIds) {
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId, userId });
    }
  }

  /** Whether this copy is still needed to host the current federated call. */
  static async hostsActiveCall(channel: any, remainingMemberIds?: number[]): Promise<boolean> {
    if (!channel.instanceId || channel.serverId) return false;
    const FederationCall = require("./call").default as typeof import("./call").default;
    const route = await FederationCall.get(channel);
    if (!route || !FederationPolicy.isLocal(route.hostDomain)) return false;
    const live = await redisStorage.channelLive.getChannelLive(channel.id);
    if (!live?.users.length) return false;
    const members =
      remainingMemberIds ??
      (
        await ChannelMember.findAll({
          where: { channelId: channel.id },
          attributes: ["userId"],
        })
      ).map((member: any) => member.userId);
    return live.users.some((user) => members.includes(user.id));
  }

  /** Release a host-only copy after its matching call route has been cleared. */
  static async releaseHostedCopy(channelGuid: string): Promise<void> {
    await withCopyLock(`channel:${channelGuid}`, async () => {
      const channel = await Channel.findOne({ where: { guid: channelGuid, instanceId: { [Op.ne]: null } } });
      if (!channel || channel.serverId || channel.type !== ChannelType.PRIVATE) return;
      const localMembers = await ChannelMember.count({
        where: { channelId: channel.id },
        include: [{ model: User, as: "user", where: { instanceId: null }, attributes: [] }],
      });
      if (localMembers) return;
      const FederationCall = require("./call").default as typeof import("./call").default;
      if (await FederationCall.get(channel)) return;
      await this.dropCopy(channel.id, []);
    });
  }

  /**
   * The instance of some people we brought into a conversation of ours won't
   * have them in it (they would never be put in it there): they are taken out.
   */
  static async declined(instance: any, channelGuid: GUID, userGuids: GUID[]) {
    const channel = await Channel.findOne({
      where: { guid: channelGuid, instanceId: null, serverId: null, type: ChannelType.PRIVATE },
    });
    if (!channel) return;
    for (const user of await User.findAll({ where: { guid: userGuids, instanceId: instance.id } })) {
      if (!(await ChannelMemberService.checkMembership(channel.id, user.id))) continue;
      // Their instance refuses the membership outright, including an empty
      // conversation if its last other member already left before this arrived.
      await ChannelService.removePrivateMember(channel.id, user.id, user.id, true);
      // the same as anyone leaving: everyone else's instances get the new member list
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_MEMBER_LEFT, {
        channelId: channel.id,
        userId: user.id,
      });
    }
  }

  /** The owner says these people left a conversation, or that it is gone (`userGuids` null). */
  static async removeMembers(instance: any, channelGuid: GUID, userGuids: GUID[] | null) {
    return withCopyLock(`channel:${channelGuid}`, () => this.removeMembersNow(instance, channelGuid, userGuids));
  }

  private static async removeMembersNow(instance: any, channelGuid: GUID, userGuids: GUID[] | null) {
    const channel = await Channel.findOne({ where: { guid: channelGuid, instanceId: instance.id } });
    if (!channel) return;
    const members = (await ChannelMember.findAll({ where: { channelId: channel.id }, attributes: ["userId"] })).map(
      (row: any) => row.userId,
    );
    if (userGuids === null) return this.dropCopy(channel.id, members);

    for (const userId of (await FederationShadows.userIdsByGuid(userGuids)).values()) {
      if (!(await ChannelMember.destroy({ where: { channelId: channel.id, userId } }))) continue;
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_MEMBER_LEFT, {
        channelId: channel.id,
        userId,
      });
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId: channel.id, userId });
    }
    const localLeft = await ChannelMember.count({
      where: { channelId: channel.id },
      include: [{ model: User, as: "user", where: { instanceId: null }, attributes: [] }],
    });
    if (!localLeft && !(await this.hostsActiveCall(channel))) await this.dropCopy(channel.id, []);
  }

  // ==================== Our users in conversations elsewhere ====================

  private static async route(channel: any, userId: number) {
    const domain = guidInstance(channel.guid)!;
    FederationPolicy.assertAllowed(domain);
    const user = await User.findByPk(userId, { attributes: ["guid", "instanceId"] });
    if (!user || user.instanceId) throw new ApplicationError("user_not_found", API_ERROR_MESSAGES.user_not_found, 404);
    return { domain, actor: user.guid as string, instance: await InstanceRegistry.resolve(domain) };
  }

  /** Bring people into a conversation another instance owns. We have checked they are the caller's friends. */
  static async addMembersRemote(userId: number, channel: any, newcomerIds: number[]) {
    const { domain, actor, instance } = await this.route(channel, userId);
    const guids = [...(await FederationShadows.userGuidsById(newcomerIds)).values()];
    const response = await FederationClient.request(
      domain,
      "POST",
      `/channels/${encodeURIComponent(channel.guid)}/members`,
      { actor, body: { userGuids: guids }, expect: "conversation" },
    );
    // the caller is in it, and the people they brought are their friends: we vouched for that
    await redisStorage.federation.clearTombstone(response.snapshot.channel.guid);
    await this.applySnapshot(instance, response.snapshot, { admit: newcomerIds });
    return ChannelService.getPrivateChannel(channel.id);
  }

  /** A fresh copy from the owner, for when we may have missed changes. */
  static async refresh(channel: any) {
    const domain = guidInstance(channel.guid)!;
    if (!FederationPolicy.isAllowed(domain)) return;
    const local = await ChannelMember.findOne({
      where: { channelId: channel.id },
      include: [{ model: User, as: "user", where: { instanceId: null }, attributes: ["guid"] }],
    });
    if (!local) return;
    const instance = await InstanceRegistry.resolve(domain);
    const response = await FederationClient.request(domain, "GET", `/channels/${encodeURIComponent(channel.guid)}`, {
      actor: (local as any).user.guid,
      expect: "conversation",
    });
    await this.applySnapshot(instance, response.snapshot);
    await FederationMessages.applyLatest(instance, [channel.guid], response.messages, response.snapshot.version, {
      announce: true,
    });
  }

  /** Leave a conversation another instance owns. */
  static async leaveRemote(userId: number, channel: any, deleteIfLast = false) {
    const { domain, actor, instance } = await this.route(channel, userId);
    await FederationClient.request(domain, "POST", `/channels/${encodeURIComponent(channel.guid)}/leave`, {
      actor,
      body: { deleteIfLast },
    });
    await this.removeMembers(instance, channel.guid, [actor]);
  }
}
