import { Op } from "sequelize";

import { ChannelType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
const {
  User,
  UserToken,
  Server,
  Channel,
  ServerMember,
  ChannelMember,
  Friendship,
  Message,
  MessageReaction,
  ServerBan,
} = database;

import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import ChannelService from "../services/channel";
import ServerDeletionService from "../services/serverDeletion";
import FederationPolicy from "./policy";

/** How stale a copy of a server or conversation may get before a member opening it asks the owner again. */
const REFRESH_AFTER_MS = 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * Copies of each kind refreshed in one hourly pass; the rest wait for the next.
 * Owners that are down time out (10s each), so even a batch of those ends well within the hour.
 */
const REFRESH_BATCH = 100;
/**
 * A copy of someone from elsewhere that nothing here refers to is kept this
 * long after it was last brought up to date: long enough for whoever looked
 * them up to send a friend request or start a conversation.
 */
const UNREFERENCED_USER_COPY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const hasLocal = (Model: any, where: any) =>
  Model.count({ where, include: [{ model: User, as: "user", where: { instanceId: null }, attributes: [] }] });

/**
 * Keeping copies of other instances' things tidy: brought up to date when
 * someone here looks at them, and removed once nothing here uses them.
 */
export default class FederationMaintenance {
  /**
   * Ask the owners of copies one of our users is looking at for a fresh
   * snapshot, when it has been a while; catches anything missed while their
   * deliveries could not get through. In the background, and throttled.
   */
  static refreshStale(kind: "server" | "channel", ids: number[]) {
    if (!FederationPolicy.isEnabled() || !ids.length) return;
    void (async () => {
      const Model = kind === "server" ? Server : Channel;
      const rows = await Model.findAll({
        where: {
          id: ids,
          instanceId: { [Op.ne]: null },
          [Op.or]: [{ remoteSyncedAt: null }, { remoteSyncedAt: { [Op.lt]: new Date(Date.now() - REFRESH_AFTER_MS) } }],
        },
        attributes: ["id"],
      });
      for (const row of rows) await this.refreshOne(kind, row.id);
    })().catch((error) => appLogger.warn("[federation] could not look for stale copies", { error: error?.message }));
  }

  /**
   * The hourly catch-up, from the cron worker: copies not refreshed for longer
   * than REFRESH_AFTER_MS are asked of their owners, the longest waiting first,
   * one at a time so no owner is asked for everything at once. Deliveries are
   * what keep copies current; this only finds what went missing, including
   * copies nobody has opened since. Each refresh brings the snapshot, the
   * latest messages, and for servers the soundboard and voice rosters.
   */
  static async refreshHeld(limit = REFRESH_BATCH): Promise<number> {
    if (!FederationPolicy.isEnabled()) return 0;
    // more than one cron worker: whichever claims the hour does it
    if (!(await redisStorage.federation.throttle("refresh-held", REFRESH_AFTER_MS / 1000 - 60))) return 0;
    let refreshed = 0;
    try {
      const stale = {
        instanceId: { [Op.ne]: null },
        [Op.or]: [{ remoteSyncedAt: null }, { remoteSyncedAt: { [Op.lt]: new Date(Date.now() - REFRESH_AFTER_MS) } }],
      };
      const order: any = [["remoteSyncedAt", "ASC"]];
      const servers = await Server.findAll({ where: stale, attributes: ["id"], order, limit });
      const channels = await Channel.findAll({
        where: { ...stale, serverId: null, type: ChannelType.PRIVATE },
        attributes: ["id"],
        order,
        limit,
      });
      for (const server of servers) {
        if (!(await hasLocal(ServerMember, { serverId: server.id }))) continue;
        await this.refreshOne("server", server.id);
        refreshed++;
      }
      for (const channel of channels) {
        if (!(await hasLocal(ChannelMember, { channelId: channel.id }))) continue;
        await this.refreshOne("channel", channel.id);
        refreshed++;
      }
    } catch (error: any) {
      appLogger.error("[federation] periodic refresh failed", { error: error?.message });
    }
    return refreshed;
  }

  /** Ask one copy's owner for its current state, at most once an hour per copy. */
  private static async refreshOne(kind: "server" | "channel", id: number) {
    try {
      if (!(await redisStorage.federation.throttle(`refresh:${kind}:${id}`, REFRESH_AFTER_MS / 1000))) return;
      if (kind === "server") {
        const FederationServers = require("./servers").default as typeof import("./servers").default;
        const server = await Server.findByPk(id);
        if (server?.instanceId) await FederationServers.refresh(server);
      } else {
        const FederationChannels = require("./channels").default as typeof import("./channels").default;
        const channel = await Channel.findByPk(id);
        if (channel?.instanceId) await FederationChannels.refresh(channel);
      }
    } catch (error: any) {
      appLogger.warn("[federation] could not refresh copy", { kind, id, error: error?.message });
    }
  }

  /** A copy of someone from elsewhere, refetched from their home instance when it is a day old. */
  static refreshUser(userId: number) {
    if (!FederationPolicy.isEnabled()) return;
    void (async () => {
      const user = await User.findByPk(userId, { attributes: ["id", "guid", "instanceId", "remoteSyncedAt"] });
      if (!user?.instanceId) return;
      if (user.remoteSyncedAt && Date.now() - new Date(user.remoteSyncedAt).getTime() < 24 * 60 * 60 * 1000) return;
      if (!(await redisStorage.federation.throttle(`refresh:user:${user.id}`, 60 * 60))) return;
      const FederationShadows = require("./shadows").default as typeof import("./shadows").default;
      await FederationShadows.lookupRemoteUser(guidInstance(user.guid)!, user.guid);
    })().catch((error) =>
      appLogger.warn("[federation] could not refresh remote user", { userId, error: error?.message }),
    );
  }

  /**
   * Remove what nothing here uses any more: copies of servers and
   * conversations none of our users are in, and people from elsewhere no one
   * here knows. Leaving and being removed already drop copies; this is the
   * safety net.
   *
   * Instances are not forgotten here: the key each one signs with stays
   * pinned. Only an admin's wipe (FederationWipe) forgets one.
   */
  static async prune(now = Date.now()) {
    const cutoff = new Date(now - UNREFERENCED_USER_COPY_GRACE_MS);
    const result = { servers: 0, channels: 0, users: 0 };

    for (const server of await Server.findAll({ where: { instanceId: { [Op.ne]: null } }, attributes: ["id"] })) {
      if (await hasLocal(ServerMember, { serverId: server.id })) continue;
      // none of ours are in it, so there is no one to tell
      if (await ServerDeletionService.deleteServer(server.id)) result.servers++;
    }

    const conversations = await Channel.findAll({
      where: { instanceId: { [Op.ne]: null }, serverId: null, type: ChannelType.PRIVATE },
      attributes: ["id", "guid", "instanceId", "serverId"],
    });
    for (const channel of conversations) {
      if (await hasLocal(ChannelMember, { channelId: channel.id })) continue;
      const FederationChannels = require("./channels").default as typeof import("./channels").default;
      if (await FederationChannels.hostsActiveCall(channel)) continue;
      if (await ChannelService.delete(channel.id)) result.channels++;
    }

    const shadows = await User.findAll({
      where: {
        instanceId: { [Op.ne]: null },
        [Op.or]: [{ remoteSyncedAt: null }, { remoteSyncedAt: { [Op.lt]: cutoff } }],
      },
      attributes: ["id"],
    });
    for (const shadow of shadows) {
      const id = shadow.id;
      const used = await Promise.all([
        Friendship.count({ where: { [Op.or]: [{ initiatorId: id }, { recipientId: id }] } }),
        ServerMember.count({ where: { userId: id } }),
        ChannelMember.count({ where: { userId: id } }),
        Message.count({ where: { createdBy: id } }),
        MessageReaction.count({ where: { createdBy: id } }),
        ServerBan.count({ where: { userId: id } }),
        Server.count({ where: { createdBy: id } }),
        Channel.count({ where: { createdBy: id } }),
      ]);
      if (used.some((count) => count > 0)) continue;
      try {
        await UserToken.destroy({ where: { userId: id } });
        await User.destroy({ where: { id } });
        result.users++;
      } catch (error: any) {
        // something else still points at them; they stay until it doesn't
        appLogger.debug("[federation] kept a copy of a remote user", { id, error: error?.message });
      }
    }

    appLogger.info("[federation] pruned unused copies", result);
    return result;
  }

  /**
   * The daily prune, from the cron worker. Should more than one run, whichever
   * gets there first each day does it.
   */
  static async runDaily(): Promise<void> {
    if (!FederationPolicy.isEnabled()) return;
    try {
      if (!(await redisStorage.federation.throttle("prune", PRUNE_INTERVAL_MS / 1000 - 60))) return;
      await this.prune();
      const FederationDelivery = require("./delivery").default as typeof import("./delivery").default;
      await FederationDelivery.prune();
    } catch (error: any) {
      appLogger.error("[federation] prune failed", { error: error?.message });
    }
  }
}
