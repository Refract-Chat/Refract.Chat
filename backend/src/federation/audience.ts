import { Op, col, fn } from "sequelize";

import database from "../../models";
const { User, ServerMember, ChannelMember, Friendship, Server, Channel, Instance } = database;

/** How long the live lane's audiences are reused: typing and presence change often, membership seldom. */
const LIVE_AUDIENCE_TTL_MS = 10_000;
const liveAudiences = new Map<string, { domains: Promise<string[]>; expiresAt: number }>();

function remembered(key: string, find: () => Promise<string[]>): Promise<string[]> {
  const now = Date.now();
  const held = liveAudiences.get(key);
  if (held && held.expiresAt > now) return held.domains;
  if (liveAudiences.size > 10_000) {
    for (const [entry, value] of liveAudiences) if (value.expiresAt <= now) liveAudiences.delete(entry);
  }
  const domains = find();
  liveAudiences.set(key, { domains, expiresAt: now + LIVE_AUDIENCE_TTL_MS });
  // a failure isn't remembered
  domains.catch(() => liveAudiences.delete(key));
  return domains;
}

/**
 * Which other instances need to hear about a change: those with people in a
 * server or conversation, or holding a copy of a user.
 */
export default class FederationAudience {
  private static async domainsOf(instanceIds: Iterable<number | null | undefined>): Promise<string[]> {
    const ids = [...new Set([...instanceIds].filter((id): id is number => !!id))];
    if (!ids.length) return [];
    const rows = await Instance.findAll({ where: { id: ids }, attributes: ["baseUrl"] });
    return rows.map((row: any) => row.baseUrl);
  }

  private static async remoteInstanceIdsOf(userIds: number[]): Promise<number[]> {
    if (!userIds.length) return [];
    const rows = await User.findAll({
      where: { id: userIds, instanceId: { [Op.ne]: null } },
      attributes: ["instanceId"],
    });
    return rows.map((row: any) => row.instanceId);
  }

  /** Members of a server or conversation who are from other instances. One query, run on every message. */
  static async remoteMembers(
    where: { serverId: number } | { channelId: number },
  ): Promise<{ id: number; instanceId: number }[]> {
    const Model = "serverId" in where ? ServerMember : ChannelMember;
    const rows = await Model.findAll({
      where,
      attributes: ["userId"],
      include: [
        { model: User, as: "user", attributes: ["id", "instanceId"], where: { instanceId: { [Op.ne]: null } } },
      ],
    });
    return rows.map((row: any) => ({ id: row.user.id, instanceId: row.user.instanceId }));
  }

  /** Instances with members in a server, other than us. */
  static async forServer(serverId: number): Promise<string[]> {
    return this.domainsOf((await this.remoteMembers({ serverId })).map((member) => member.instanceId));
  }

  /** Instances with people in a DM or group chat, other than us. */
  static async forPrivateChannel(channelId: number): Promise<string[]> {
    return this.domainsOf((await this.remoteMembers({ channelId })).map((member) => member.instanceId));
  }

  /**
   * Instances with someone who can see a channel: everyone in a conversation,
   * and in a server only those whose roles let them view it. Messages go to
   * these and no further.
   */
  static async forChannelViewers(channel: { id: number; serverId: number | null; type?: string; isPrivate?: boolean }) {
    if (!channel.serverId) return this.forPrivateChannel(channel.id);
    const remote = await this.remoteMembers({ serverId: channel.serverId });
    if (!remote.length) return [];
    const PermissionService = require("../services/permission")
      .default as typeof import("../services/permission").default;
    const viewers = new Set(
      await PermissionService.filterUsersWhoCanView(
        channel as any,
        remote.map((member) => member.id),
      ),
    );
    return this.domainsOf(remote.filter((member) => viewers.has(member.id)).map((member) => member.instanceId));
  }

  /**
   * The same as {@link forChannelViewers} and {@link knowingUser}, reused for a
   * few seconds, for what happens too often to look up each time: typing,
   * presence and calls. Someone who just gained or lost sight of the channel
   * may hear of it a moment early or late.
   */
  static liveForChannelViewers(channel: { id: number; serverId: number | null; type?: string; isPrivate?: boolean }) {
    return remembered(`channel:${channel.id}`, () => this.forChannelViewers(channel));
  }

  static liveKnowingUser(userId: number): Promise<string[]> {
    return remembered(`user:${userId}`, () => this.knowingUser(userId));
  }

  /** Forget the reused audiences; tests change membership between steps. */
  static forgetLive(): void {
    liveAudiences.clear();
  }

  /** Instances that hear about a channel: its server's, or the conversation's. */
  static async forChannel(channel: { id: number; serverId: number | null }): Promise<string[]> {
    return channel.serverId ? this.forServer(channel.serverId) : this.forPrivateChannel(channel.id);
  }

  /** The domains of these users' home instances, for the ones from elsewhere. */
  static async homesOf(userIds: number[]): Promise<string[]> {
    return this.domainsOf(await this.remoteInstanceIdsOf(userIds));
  }

  /**
   * Instances that hold a copy of one of our users: their friends' instances,
   * those with people in the servers and conversations they share, and the
   * owners of servers and conversations elsewhere that they are in.
   */
  static async knowingUser(userId: number): Promise<string[]> {
    const friendships = await Friendship.findAll({
      where: { [Op.or]: [{ initiatorId: userId }, { recipientId: userId }] },
      attributes: ["initiatorId", "recipientId"],
    });
    const peers = friendships.map((row: any) => (row.initiatorId === userId ? row.recipientId : row.initiatorId));

    const serverIds = (await ServerMember.findAll({ where: { userId }, attributes: ["serverId"] })).map(
      (row: any) => row.serverId,
    );
    const channelIds = (await ChannelMember.findAll({ where: { userId }, attributes: ["channelId"] })).map(
      (row: any) => row.channelId,
    );
    // Only which instances people elsewhere come from, each once: a large
    // server's members are counted by the database, not brought back here.
    const coMemberInstances = async (Model: any, where: object): Promise<number[]> =>
      (
        await Model.findAll({
          where,
          attributes: [[fn("DISTINCT", col("user.instanceId")), "instanceId"]],
          include: [{ model: User, as: "user", attributes: [], where: { instanceId: { [Op.ne]: null } } }],
          raw: true,
        })
      ).map((row: any) => Number(row.instanceId));
    const coMembers = [
      ...(serverIds.length ? await coMemberInstances(ServerMember, { serverId: serverIds }) : []),
      ...(channelIds.length ? await coMemberInstances(ChannelMember, { channelId: channelIds }) : []),
    ];

    const owners = [
      ...(serverIds.length
        ? await Server.findAll({ where: { id: serverIds, instanceId: { [Op.ne]: null } }, attributes: ["instanceId"] })
        : []),
      ...(channelIds.length
        ? await Channel.findAll({
            where: { id: channelIds, instanceId: { [Op.ne]: null } },
            attributes: ["instanceId"],
          })
        : []),
    ].map((row: any) => row.instanceId);

    return this.domainsOf([...(await this.remoteInstanceIdsOf(peers)), ...coMembers, ...owners]);
  }
}
