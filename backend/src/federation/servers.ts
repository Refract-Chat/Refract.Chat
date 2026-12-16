import { Op } from "sequelize";

import {
  API_ERROR_MESSAGES,
  FEDERATION_RECENT_MESSAGES,
  GUID,
  IFederatedMediaRef,
  IFederatedServerSnapshot,
  IFederationInvitePreview,
  IFederationServerResponse,
  IInviteLinkPreview,
  SocketEventType,
  guidInstance,
  getServerAfkTimeout,
  getServerCalendarsEnabled,
  getServerWelcomeChannelId,
  isServerAfkTimeout,
  DEFAULT_SERVER_AFK_TIMEOUT_SECONDS,
} from "@refract-chat/sdk";

import database from "../../models";
const {
  Server,
  ServerInvite,
  ServerRole,
  ServerMember,
  ServerMemberRole,
  ChannelCategory,
  CategoryServerRole,
  Channel,
  ChannelServerRole,
  Message,
  Media,
  User,
  sequelize,
} = database;

import { ApplicationError } from "../lib/applicationError";
import redisStorage from "../redis/redis";
import ServerService from "../services/server";
import ChannelService from "../services/channel";
import AccessAnnounceService from "../services/accessAnnounce";
import PermissionService from "../services/permission";
import ServerDeletionService from "../services/serverDeletion";
import SocketService from "../services/socket";
import UserService from "../services/user";
import MediaService from "../services/media";
import { transformMediaObject } from "../lib/media";
import FederationClient from "./client";
import { withCopyLock } from "./locks";
import FederationMedia from "./media";
import { InboxRejection } from "./inbox";
import FederationMessages from "./messages";
import FederationPolicy from "./policy";
import FederationQueues from "./queues";
import InstanceRegistry from "./registry";
import FederationShadows, { describeUsers } from "./shadows";
import FederationSoundboard from "./soundboard";

const iso = (value: unknown) => (value ? new Date(value as any).toISOString() : null);
const overrides = (rows: any[], roleGuids: Map<number, string>) =>
  rows
    .filter((row) => roleGuids.has(row.roleId))
    .map((row) => ({
      roleGuid: roleGuids.get(row.roleId)!,
      allowPermissionMask: String(row.allowPermissionMask ?? "0"),
      denyPermissionMask: String(row.denyPermissionMask ?? "0"),
    }));

/**
 * Servers shared with other instances.
 *
 * The instance that owns a server sends the whole of it - channels, roles,
 * overrides and members - to every instance with members in it, whenever any
 * of that changes. Those instances keep it as an ordinary server row marked
 * with its owner, so permissions, lists and sockets work on it unchanged, and
 * refuse local changes to it (see the replica guard in middleware/permission).
 */
const isoOrNull = (value: unknown) => (value ? new Date(value as string | Date).toISOString() : null);

/** What a copy of a server held before a snapshot: each member's nickname and timeout, and its channels. */
interface IHeldServer {
  members: Map<number, { nickname: string | null; timeoutUntil: string | null }>;
  channelIds: Set<number>;
}

/**
 * What a server we own looks like to every instance: its snapshot with every
 * channel, and what is needed to cut that down to the channels one instance sees.
 */
interface ISharedServerState {
  snapshot: IFederatedServerSnapshot;
  /** the local id of each of `snapshot.channels`, in the same order */
  channelIds: number[];
  welcomeChannel: { id: number; guid: string } | null;
  users: { id: number; guid: string; instanceId: number | null }[];
}

/** How long one build of a server's shared state may serve its deliveries, at most. */
const SHARED_STATE_TTL_MS = 60_000;
const sharedStates = new Map<string, { state: Promise<ISharedServerState | null>; expiresAt: number }>();

/** What applying a snapshot changed, so our users are only told about that. */
interface ISnapshotChanges {
  /** name, description, colour, pictures, settings or owner */
  details: boolean;
  /** channels or categories added, removed, renamed or moved */
  layout: boolean;
  /** roles, overrides, member roles, or what decides who sees a channel */
  permissions: boolean;
  /** members added or removed */
  members: boolean;
}

/**
 * Set these fields on a held row, and write it only if one differs. Returns the
 * fields that changed, none for a snapshot that repeats what is held.
 */
async function saveChanged(row: any, fields: Record<string, unknown>, transaction: any): Promise<string[]> {
  row.set(fields);
  const changed = (row.changed() || []) as string[];
  if (changed.length) await row.save({ transaction });
  return changed;
}

/** These channel and category fields decide who can see what. */
const VISIBILITY_FIELDS = new Set(["isPrivate", "categoryId", "syncedWithCategory", "type", "serverId"]);
const overrideKey = (row: any, target: "categoryId" | "channelId") =>
  `${row[target]}:${row.roleId}:${String(row.allowPermissionMask ?? "0")}:${String(row.denyPermissionMask ?? "0")}`;

export default class FederationServers {
  // ==================== Owner ====================

  /**
   * The server as one instance should see it: every role, category and member,
   * and the channels at least one of that instance's members can view. Null if
   * that instance has no members left in it.
   *
   * Everything but which channels it sees is the same for every instance, so a
   * change sent to several builds that once (see {@link sharedState}). `fresh`
   * builds it again, for answers someone is waiting on, such as a join, which
   * must include what was just done.
   */
  static async buildSnapshot(
    serverId: number,
    domain: string,
    { fresh = false }: { fresh?: boolean } = {},
  ): Promise<IFederatedServerSnapshot | null> {
    const shared = await (fresh ? this.loadSharedState(serverId) : this.sharedState(serverId));
    if (!shared) return null;
    const theirs = shared.users.filter((user) => user.instanceId && guidInstance(user.guid) === domain);
    if (!theirs.length) return null;

    // a channel none of their people can open isn't theirs to know about
    const viewable = await PermissionService.getViewableChannelIds(
      serverId,
      theirs.map((user) => user.id),
    );
    const visible = new Set<number>([...viewable.values()].flatMap((ids) => [...ids]));
    const { snapshot, channelIds, welcomeChannel } = shared;
    return {
      ...snapshot,
      server: {
        ...snapshot.server,
        welcomeChannelGuid: welcomeChannel && visible.has(welcomeChannel.id) ? welcomeChannel.guid : null,
      },
      channels: snapshot.channels
        .filter((_channel, index) => visible.has(channelIds[index]))
        // A channel made by one of their people, through their instance, isn't named as theirs to
        // them: an instance takes no word from another about what its own users made.
        .map((channel) =>
          channel.createdByGuid && guidInstance(channel.createdByGuid) === domain
            ? { ...channel, createdByGuid: null }
            : channel,
        ),
    };
  }

  /**
   * A server's shared state, built once for each change counted by the
   * revision and reused by every delivery of it. Nothing may change what this
   * returns. A change that is not counted is picked up within a minute, and
   * the hourly refresh of held copies catches anything missed after that.
   */
  private static async sharedState(serverId: number): Promise<ISharedServerState | null> {
    // tests do their work inline, and change rows between steps without counting it
    if (FederationQueues.inline) return this.loadSharedState(serverId);
    const server = await Server.findByPk(serverId, { attributes: ["guid"] });
    if (!server) return null;
    // by GUID: an id can be used again by a server made after this one is gone
    const key = `${server.guid}:${await redisStorage.federation.serverRevision(serverId)}`;
    const now = Date.now();
    const held = sharedStates.get(key);
    if (held && held.expiresAt > now) return held.state;
    for (const [entry, value] of sharedStates) if (value.expiresAt <= now) sharedStates.delete(entry);
    const state = this.loadSharedState(serverId);
    sharedStates.set(key, { state, expiresAt: now + SHARED_STATE_TTL_MS });
    // a failure isn't remembered
    state.catch(() => sharedStates.delete(key));
    return state;
  }

  private static async loadSharedState(serverId: number): Promise<ISharedServerState | null> {
    const server = await Server.findByPk(serverId);
    if (!server || server.instanceId) return null;

    const [roles, categories, channels, members] = await Promise.all([
      ServerRole.findAll({ where: { serverId }, order: [["position", "ASC"]] }),
      ChannelCategory.findAll({ where: { serverId } }),
      Channel.findAll({ where: { serverId } }),
      ServerMember.findAll({ where: { serverId } }),
    ]);
    const users = await User.findAll({ where: { id: members.map((member: any) => member.userId) } });

    const [categoryOverrides, channelOverrides, memberRoles] = await Promise.all([
      CategoryServerRole.findAll({ where: { serverId } }),
      ChannelServerRole.findAll({ where: { serverId } }),
      ServerMemberRole.findAll({ where: { serverId } }),
    ]);
    const pictures = new Map<number, any>(
      (await Media.findAll({ where: { id: [server.icon, server.banner].filter(Boolean) } })).map((media: any) => [
        media.id,
        media,
      ]),
    );
    const picture = (id: number | null) => (id && pictures.get(id) ? FederationMedia.toRef(pictures.get(id)) : null);
    const roleGuids = new Map<number, string>(roles.map((role: any) => [role.id, role.guid]));
    const categoryGuids = new Map<number, string>(categories.map((category: any) => [category.id, category.guid]));
    const userGuids = new Map<number, string>(users.map((user: any) => [user.id, user.guid]));
    // grouped once: a large server has a row per member role
    const groupBy = (rows: any[], field: string) => {
      const groups = new Map<number, any[]>();
      for (const row of rows) {
        const group = groups.get(row[field]);
        if (group) group.push(row);
        else groups.set(row[field], [row]);
      }
      return groups;
    };
    const categoryOverridesOf = groupBy(categoryOverrides, "categoryId");
    const channelOverridesOf = groupBy(channelOverrides, "channelId");
    const rolesOf = groupBy(memberRoles, "userId");
    const welcome = channels.find(
      (channel: any) => channel.id === getServerWelcomeChannelId(server.config) && channel.type === "SERVER_TEXT",
    );

    const snapshot: IFederatedServerSnapshot = {
      version: Date.now(),
      server: {
        guid: server.guid,
        name: server.name,
        description: server.description ?? null,
        color: server.color ?? null,
        afkTimeoutSeconds: getServerAfkTimeout(server.config),
        // set for each instance, from the channels it sees
        welcomeChannelGuid: null,
        ownerGuid: server.createdBy
          ? (userGuids.get(server.createdBy) ?? (await User.findByPk(server.createdBy))?.guid ?? null)
          : null,
        defaultRoleGuid: server.defaultRoleId ? (roleGuids.get(server.defaultRoleId) ?? null) : null,
        icon: picture(server.icon),
        banner: picture(server.banner),
        calendarsEnabled: getServerCalendarsEnabled(server.config),
      },
      roles: roles.map((role: any) => ({
        guid: role.guid,
        name: role.name,
        color: role.color ?? null,
        position: role.position,
        systemKey: role.systemKey ?? null,
        serverPermissionMask: String(role.serverPermissionMask ?? "0"),
        defaultChannelPermissionMask: String(role.defaultChannelPermissionMask ?? "0"),
      })),
      categories: categories.map((category: any) => ({
        guid: category.guid,
        name: category.name,
        position: category.position,
        isPrivate: !!category.isPrivate,
        overrides: overrides(categoryOverridesOf.get(category.id) ?? [], roleGuids),
      })),
      // every channel; each instance is sent those it sees, in this order
      channels: channels.map((channel: any) => ({
        guid: channel.guid,
        serverGuid: server.guid,
        categoryGuid: channel.categoryId ? (categoryGuids.get(channel.categoryId) ?? null) : null,
        type: channel.type,
        name: channel.name ?? null,
        description: channel.description ?? null,
        position: channel.position,
        isPrivate: !!channel.isPrivate,
        slowModeSeconds: channel.slowModeSeconds ?? 0,
        isNsfw: !!channel.isNsfw,
        userLimit: channel.userLimit ?? 0,
        syncedWithCategory: !!channel.syncedWithCategory,
        createdByGuid: userGuids.get(channel.createdBy) ?? null,
        overrides: overrides(channelOverridesOf.get(channel.id) ?? [], roleGuids),
        createdAt: new Date(channel.createdAt).toISOString(),
      })),
      members: members.map((member: any) => ({
        userGuid: userGuids.get(member.userId)!,
        nickname: member.nickname ?? null,
        timeoutUntil: iso(member.timeoutUntil),
        roleGuids: (rolesOf.get(member.userId) ?? [])
          .filter((row: any) => roleGuids.has(row.roleId))
          .map((row: any) => roleGuids.get(row.roleId)!),
      })),
      users: await describeUsers(users),
    };

    return {
      snapshot,
      channelIds: channels.map((channel: any) => channel.id),
      welcomeChannel: welcome ? { id: welcome.id, guid: welcome.guid } : null,
      users: users.map((user: any) => ({ id: user.id, guid: user.guid, instanceId: user.instanceId ?? null })),
    };
  }

  /** The latest messages in each channel of a snapshot, for a new member's instance to start from. */
  static async recentMessages(snapshot: IFederatedServerSnapshot) {
    const channels = await Channel.findAll({
      where: { guid: snapshot.channels.map((channel) => channel.guid) },
      attributes: ["id"],
    });
    const rows: any[] = [];
    for (const channel of channels) {
      rows.push(
        ...(await Message.findAll({
          where: { channelId: channel.id },
          order: [["createdAt", "DESC"]],
          limit: FEDERATION_RECENT_MESSAGES,
        })),
      );
    }
    return FederationMessages.toWire(rows);
  }

  /** What the owner answers a member's instance with: the server, and where each channel is up to. */
  static async describeFor(serverId: number, domain: string): Promise<IFederationServerResponse | null> {
    // asked for by someone waiting, often just after a change of theirs (a join): never a cached state
    const snapshot = await this.buildSnapshot(serverId, domain, { fresh: true });
    if (!snapshot) return null;
    return { snapshot, messages: await this.recentMessages(snapshot) };
  }

  // ==================== Copies ====================

  /**
   * Bring our copy of a server in line with its owner's snapshot. Returns the
   * local server id, or null when it was older than the copy we hold.
   *
   * The owner decides who is in its server, except for our own users: one of
   * ours is only ever added by joining through us (`admit`), never because a
   * snapshot says so, so no instance can put our people in its servers.
   */
  static async applySnapshot(
    instance: any,
    snapshot: IFederatedServerSnapshot,
    options: { admit?: number } = {},
  ): Promise<number | null> {
    return withCopyLock(`server:${snapshot.server.guid}`, () => this.applySnapshotNow(instance, snapshot, options));
  }

  private static async applySnapshotNow(
    instance: any,
    snapshot: IFederatedServerSnapshot,
    options: { admit?: number },
  ): Promise<number | null> {
    const existing = await Server.findOne({ where: { guid: snapshot.server.guid } });
    if (existing && existing.instanceId !== instance.id) throw new InboxRejection("server is held as someone else's");
    // Invitation metadata is not consent to join. Ignore an unsolicited snapshot
    // until one of our users is already a member or explicitly accepts it.
    if (!options.admit && (!existing || !(await this.hasLocalMembers(existing.id)))) return null;
    // An equal snapshot may have arrived before the local user consented to join.
    if (
      existing?.remoteVersion &&
      (existing.remoteVersion.getTime() > snapshot.version ||
        (existing.remoteVersion.getTime() === snapshot.version && !options.admit))
    )
      return null;

    const userIds = await FederationShadows.upsertUsers(instance, snapshot.users);
    const memberUserIds = snapshot.members.map((member) => userIds.get(member.userGuid)).filter(Boolean) as number[];
    const ownerId = (snapshot.server.ownerGuid && userIds.get(snapshot.server.ownerGuid)) || memberUserIds[0];
    if (!ownerId) throw new InboxRejection("server has no one in it we can hold");

    const memberRows = existing
      ? await ServerMember.findAll({
          where: { serverId: existing.id },
          attributes: ["userId", "nickname", "timeoutUntil"],
        })
      : [];
    const before = new Set<number>(memberRows.map((row: any) => row.userId));
    // what members and channels were, so our users hear of each change as the owner's did
    const previous: IHeldServer = {
      members: new Map(
        memberRows.map((row: any) => [
          row.userId,
          { nickname: row.nickname ?? null, timeoutUntil: isoOrNull(row.timeoutUntil) },
        ]),
      ),
      channelIds: new Set<number>(
        existing
          ? (await Channel.findAll({ where: { serverId: existing.id }, attributes: ["id"] })).map((row: any) => row.id)
          : [],
      ),
    };
    const locals = new Set<number>(
      (await User.findAll({ where: { id: memberUserIds, instanceId: null }, attributes: ["id"] })).map(
        (row: any) => row.id,
      ),
    );
    const accepted = (userId: number) => !locals.has(userId) || before.has(userId) || userId === options.admit;
    const icon = snapshot.server.icon ? await FederationMedia.upsertRef(snapshot.server.icon) : null;
    const banner = snapshot.server.banner ? await FederationMedia.upsertRef(snapshot.server.banner) : null;
    const previousPictures = existing ? [existing.icon, existing.banner] : [];

    let config: Record<string, unknown> = {};
    try {
      const stored = JSON.parse(existing?.config ?? "{}");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) config = stored;
    } catch {
      // Invalid legacy configuration has no usable settings to keep.
    }

    const changes: ISnapshotChanges = { details: !existing, layout: !existing, permissions: !existing, members: false };
    const { id, goneChannels } = await sequelize.transaction(async (transaction: any) => {
      const values = {
        name: String(snapshot.server.name).slice(0, 128),
        description: snapshot.server.description ?? null,
        color: snapshot.server.color ?? null,
        icon: icon?.id ?? null,
        banner: banner?.id ?? null,
        config: JSON.stringify({
          ...config,
          afkTimeoutSeconds: isServerAfkTimeout(snapshot.server.afkTimeoutSeconds)
            ? snapshot.server.afkTimeoutSeconds
            : DEFAULT_SERVER_AFK_TIMEOUT_SECONDS,
          // its events stay with its owner; this only says whether there is a calendar to ask for
          calendarsEnabled: snapshot.server.calendarsEnabled === true,
        }),
        createdBy: ownerId,
        instanceId: instance.id,
        remoteVersion: new Date(snapshot.version),
        remoteSyncedAt: new Date(),
      };
      let server = existing;
      if (server) {
        // the sync marks are written every time; anything else only when it differs
        server.set(values);
        const changed = ((server.changed() || []) as string[]).filter(
          (field) => field !== "remoteVersion" && field !== "remoteSyncedAt",
        );
        if (changed.length) changes.details = true;
        if (changed.includes("createdBy")) changes.permissions = true;
        await server.save({ transaction });
      } else {
        server = await Server.create({ guid: snapshot.server.guid, ...values }, { transaction });
      }
      const id = server.id;

      // Everything the snapshot names, read once. GUIDs are looked up across
      // every server, so one naming another server's row is still refused.
      const byGuid = (rows: any[]) => new Map<string, any>(rows.map((row: any) => [row.guid, row]));
      const [heldRoles, heldCategories, heldChannels] = await Promise.all([
        ServerRole.findAll({ where: { guid: snapshot.roles.map((role) => role.guid) }, transaction }).then(byGuid),
        ChannelCategory.findAll({
          where: { guid: snapshot.categories.map((category) => category.guid) },
          transaction,
        }).then(byGuid),
        Channel.findAll({ where: { guid: snapshot.channels.map((channel) => channel.guid) }, transaction }).then(
          byGuid,
        ),
      ]);

      // roles: their names and colours are shown with the permissions, so any change is one
      const roleIds = new Map<string, number>();
      for (const role of snapshot.roles) {
        const fields = {
          serverId: id,
          name: role.name,
          color: role.color,
          position: role.position,
          systemKey: role.systemKey,
          serverPermissionMask: role.serverPermissionMask,
          defaultChannelPermissionMask: role.defaultChannelPermissionMask,
        };
        let row = heldRoles.get(role.guid);
        if (row && row.serverId !== id) throw new InboxRejection("role belongs to another server");
        if (row) {
          if ((await saveChanged(row, fields, transaction)).length) changes.permissions = true;
        } else {
          row = await ServerRole.create({ guid: role.guid, ...fields }, { transaction });
          changes.permissions = true;
        }
        roleIds.set(role.guid, row.id);
      }
      const keptRoles = [...roleIds.values()];
      const defaultRole = await saveChanged(
        server,
        {
          defaultRoleId: snapshot.server.defaultRoleGuid
            ? (roleIds.get(snapshot.server.defaultRoleGuid) ?? null)
            : null,
        },
        transaction,
      );
      if (defaultRole.length) changes.permissions = true;

      // categories
      const categoryIds = new Map<string, number>();
      for (const category of snapshot.categories) {
        const fields = {
          serverId: id,
          name: category.name,
          position: category.position,
          isPrivate: category.isPrivate,
        };
        let row = heldCategories.get(category.guid);
        if (row && row.serverId !== id) throw new InboxRejection("category belongs to another server");
        if (row) {
          const changed = await saveChanged(row, fields, transaction);
          if (changed.length) changes.layout = true;
          if (changed.some((field) => VISIBILITY_FIELDS.has(field))) changes.permissions = true;
        } else {
          row = await ChannelCategory.create({ guid: category.guid, ...fields }, { transaction });
          changes.layout = true;
        }
        categoryIds.set(category.guid, row.id);
      }

      // channels
      const channelIds = new Map<string, number>();
      for (const channel of snapshot.channels) {
        const fields = {
          serverId: id,
          categoryId: channel.categoryGuid ? (categoryIds.get(channel.categoryGuid) ?? null) : null,
          type: channel.type,
          name: channel.name,
          description: channel.description,
          position: channel.position,
          isPrivate: channel.isPrivate,
          slowModeSeconds: channel.slowModeSeconds,
          isNsfw: channel.isNsfw ?? false,
          userLimit: channel.userLimit,
          syncedWithCategory: channel.syncedWithCategory,
          createdBy: (channel.createdByGuid && userIds.get(channel.createdByGuid)) || ownerId,
          instanceId: instance.id,
        };
        // Nothing reads a server channel's own sync marks (the server's decide
        // when it is refreshed), so an unchanged channel isn't written at all.
        const synced = { remoteVersion: new Date(snapshot.version), remoteSyncedAt: new Date() };
        let row = heldChannels.get(channel.guid);
        if (row && (row.serverId !== id || row.instanceId !== instance.id)) {
          throw new InboxRejection("channel belongs to another server");
        }
        if (row) {
          row.set(fields);
          const changed = (row.changed() || []) as string[];
          if (changed.length) {
            // save(), not update(synced): update() only writes the keys it is given
            row.set(synced);
            await row.save({ transaction });
            changes.layout = true;
            if (changed.some((field) => VISIBILITY_FIELDS.has(field))) changes.permissions = true;
          }
        } else {
          row = await Channel.create({ guid: channel.guid, ...fields, ...synced }, { transaction });
          changes.layout = true;
        }
        channelIds.set(channel.guid, row.id);
      }

      const welcomeGuid = snapshot.server.welcomeChannelGuid;
      const welcomeChannelId =
        welcomeGuid &&
        snapshot.channels.some((channel) => channel.guid === welcomeGuid && channel.type === "SERVER_TEXT")
          ? (channelIds.get(welcomeGuid) ?? null)
          : null;
      const welcome = await saveChanged(
        server,
        { config: JSON.stringify({ ...JSON.parse(server.config), welcomeChannelId }) },
        transaction,
      );
      if (welcome.length) changes.details = true;

      // Overrides: the snapshot is the whole truth, and they are rewritten when they differ from it.
      const wantedCategoryOverrides = snapshot.categories.flatMap((category) =>
        category.overrides
          .filter((override) => roleIds.has(override.roleGuid))
          .map((override) => ({
            serverId: id,
            categoryId: categoryIds.get(category.guid),
            roleId: roleIds.get(override.roleGuid),
            allowPermissionMask: override.allowPermissionMask,
            denyPermissionMask: override.denyPermissionMask,
          })),
      );
      const wantedChannelOverrides = snapshot.channels.flatMap((channel) =>
        channel.overrides
          .filter((override) => roleIds.has(override.roleGuid))
          .map((override) => ({
            serverId: id,
            channelId: channelIds.get(channel.guid),
            roleId: roleIds.get(override.roleGuid),
            allowPermissionMask: override.allowPermissionMask,
            denyPermissionMask: override.denyPermissionMask,
          })),
      );
      const sameOverrides = (held: any[], wanted: any[], target: "categoryId" | "channelId") => {
        const keys = (rows: any[]) => rows.map((row) => overrideKey(row, target)).sort();
        return JSON.stringify(keys(held)) === JSON.stringify(keys(wanted));
      };
      for (const [Model, wanted, target] of [
        [CategoryServerRole, wantedCategoryOverrides, "categoryId"],
        [ChannelServerRole, wantedChannelOverrides, "channelId"],
      ] as const) {
        const held = await Model.findAll({ where: { serverId: id }, transaction });
        if (sameOverrides(held, wanted, target)) continue;
        await Model.destroy({ where: { serverId: id }, transaction });
        if (wanted.length) await Model.bulkCreate(wanted, { transaction });
        changes.permissions = true;
      }

      // members and their roles: each written only when it differs
      const heldMembers = new Map<number, any>(
        (await ServerMember.findAll({ where: { serverId: id }, transaction })).map((row: any) => [row.userId, row]),
      );
      const heldMemberRoles = await ServerMemberRole.findAll({ where: { serverId: id }, transaction });
      const memberRoleKey = (userId: number, roleId: number) => `${userId}:${roleId}`;
      const wantedMemberRoles = new Map<
        string,
        { serverId: number; serverMemberId: number; userId: number; roleId: number }
      >();
      const keptMembers: number[] = [];
      for (const member of snapshot.members) {
        const userId = userIds.get(member.userGuid);
        if (!userId || !accepted(userId)) continue;
        const fields = {
          nickname: member.nickname,
          timeoutUntil: member.timeoutUntil ? new Date(member.timeoutUntil) : null,
        };
        let row = heldMembers.get(userId);
        if (row) await saveChanged(row, fields, transaction);
        else {
          row = await ServerMember.create({ serverId: id, userId, ...fields }, { transaction });
          changes.members = true;
        }
        keptMembers.push(userId);
        for (const roleGuid of member.roleGuids) {
          const roleId = roleIds.get(roleGuid);
          if (!roleId) continue;
          wantedMemberRoles.set(memberRoleKey(userId, roleId), {
            serverId: id,
            serverMemberId: row.id,
            userId,
            roleId,
          });
        }
      }
      const unwantedMemberRoles = heldMemberRoles.filter(
        (row: any) => !wantedMemberRoles.delete(memberRoleKey(row.userId, row.roleId)),
      );
      if (unwantedMemberRoles.length) {
        await ServerMemberRole.destroy({ where: { id: unwantedMemberRoles.map((row: any) => row.id) }, transaction });
        changes.permissions = true;
      }
      // what is left wanted isn't held yet
      if (wantedMemberRoles.size) {
        await ServerMemberRole.bulkCreate([...wantedMemberRoles.values()], { transaction });
        changes.permissions = true;
      }
      const kept = new Set(keptMembers);
      if ([...heldMembers.keys()].some((userId) => !kept.has(userId))) {
        const removed = await ServerMember.destroy({
          where: { serverId: id, userId: { [Op.notIn]: keptMembers } },
          transaction,
        });
        if (removed) changes.members = true;
      }

      // what the owner no longer has, or no longer shows us
      const removedChannels = await Channel.findAll({
        where: { serverId: id, id: { [Op.notIn]: [...channelIds.values()] } },
        attributes: ["id"],
        transaction,
      });
      const removedCategories = await ChannelCategory.destroy({
        where: { serverId: id, id: { [Op.notIn]: [...categoryIds.values()] } },
        transaction,
      });
      const removedRoles = await ServerRole.destroy({
        where: { serverId: id, id: { [Op.notIn]: keptRoles } },
        transaction,
      });
      if (removedChannels.length || removedCategories) changes.layout = true;
      if (removedChannels.length || removedRoles) changes.permissions = true;
      return { id, goneChannels: removedChannels.map((row: any) => row.id) as number[] };
    });

    // channels go one at a time, with everything said in them
    for (const channelId of goneChannels) await ChannelService.delete(channelId);
    // pictures the server no longer uses, if nothing else here does
    const replaced = previousPictures.filter((id) => id && id !== icon?.id && id !== banner?.id);
    if (replaced.length)
      await MediaService.purgeRemoved(
        (await MediaService.markMedia(replaced, "removed")).map((media: any) => media.id),
      );

    // a snapshot that only repeats what is held changes nobody's access and is announced to nobody
    if (changes.permissions || changes.members || changes.layout) {
      await redisStorage.permissionCache.invalidateServer(id);
    }
    await this.announceChanges(id, before, previous, changes);
    if (!(await this.hasLocalMembers(id))) await this.dropCopy(id);
    return id;
  }

  private static async hasLocalMembers(serverId: number): Promise<boolean> {
    return (
      (await ServerMember.count({
        where: { serverId },
        include: [{ model: User, as: "user", where: { instanceId: null }, attributes: [] }],
      })) > 0
    );
  }

  /** Tell our users what a new snapshot changed, as the owner's own clients were told. */
  private static async announceChanges(
    serverId: number,
    before: Set<number>,
    previous: IHeldServer,
    changes: ISnapshotChanges,
  ) {
    const memberRows = await ServerMember.findAll({
      where: { serverId },
      attributes: ["userId", "nickname", "timeoutUntil"],
    });
    const after = new Set<number>(memberRows.map((row: any) => row.userId));
    // whoever joined or left with this snapshot follows the server, or stops
    await SocketService.syncServerRoom(serverId, [
      ...[...after].filter((userId) => !before.has(userId)),
      ...[...before].filter((userId) => !after.has(userId)),
    ]);
    const joined = [...after].filter((userId) => !before.has(userId));
    // the member list only goes to whoever joined, who has no copy of it yet
    const server = joined.length ? await ServerService.getOne(serverId) : null;
    if (joined.length && !server) return;

    for (const userId of joined) {
      const member = server?.members?.find((entry: any) => entry.userId === userId);
      const user = member?.user ? UserService.transformToStandard(member.user) : null;
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_JOINED, { serverId, member, user });
      await SocketService.emitToUser(userId, SocketEventType.SERVER_JOINED, { server });
    }
    for (const userId of before) {
      if (after.has(userId)) continue;
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_LEFT, { serverId, userId });
      await SocketService.emitToUser(userId, SocketEventType.SERVER_MEMBER_LEFT, { serverId, userId });
    }
    // nicknames and timeouts of those who stayed
    for (const row of memberRows) {
      const was = previous.members.get(row.userId);
      if (!was) continue;
      const nickname = row.nickname ?? null;
      const timeoutUntil = isoOrNull(row.timeoutUntil);
      if (was.nickname !== nickname) {
        await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_UPDATED, {
          serverId,
          userId: row.userId,
          nickname,
        });
      }
      if (was.timeoutUntil !== timeoutUntil) {
        await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED, {
          serverId,
          userId: row.userId,
          timeoutUntil,
        });
      }
    }
    // Each of these makes every connected member read something again, so
    // each goes only when the snapshot changed what it is about.
    if (changes.details) {
      const details = await ServerService.getOne(serverId, { members: false });
      if (details) await SocketService.emitToServer(serverId, SocketEventType.SERVER_UPDATED, { server: details });
    }
    if (changes.layout) {
      // a new channel is announced with the list, to those who can see it
      const created = (await Channel.findAll({ where: { serverId }, attributes: ["id"] }))
        .map((row: any) => row.id as number)
        .filter((channelId: number) => !previous.channelIds.has(channelId));
      if (!created.length) await ChannelService.emitServerChannelsUpdated(serverId);
      for (const channelId of created) await ChannelService.emitServerChannelsUpdated(serverId, channelId);
    }
    if (changes.permissions) {
      // a snapshot says what changed, not for whom, so everyone is told: the
      // roles, who holds which, each member's channels, and whether they still see it
      if (!changes.layout) await ChannelService.emitServerChannelsUpdated(serverId);
      await AccessAnnounceService.rolesChanged(serverId);
      await AccessAnnounceService.memberRolesChanged(serverId, [...after]);
      await AccessAnnounceService.accessChanged(serverId, null);
    }
  }

  /** Forget a copied server entirely, telling whoever of ours was still in it. */
  static async dropCopy(serverId: number, removed = false) {
    // Keep the local numeric server/invitation identities for DM history and
    // answer retries after leaving. They grant no membership or channel access.
    if (!removed && (await ServerInvite.count({ where: { serverId } }))) return;
    const deleted = await ServerDeletionService.deleteServer(serverId);
    if (deleted) await ServerDeletionService.announce(deleted, null);
  }

  /**
   * The owner says these people are out of a server, or that it is gone
   * (`userGuids` null). We drop the copy once none of ours are left.
   */
  static async removeMembers(instance: any, serverGuid: GUID, userGuids: GUID[] | null) {
    return withCopyLock(`server:${serverGuid}`, () => this.removeMembersNow(instance, serverGuid, userGuids));
  }

  private static async removeMembersNow(instance: any, serverGuid: GUID, userGuids: GUID[] | null) {
    const server = await Server.findOne({ where: { guid: serverGuid, instanceId: instance.id } });
    if (!server) return;
    if (userGuids === null) return this.dropCopy(server.id, true);

    const ids = [...(await FederationShadows.userIdsByGuid(userGuids)).values()];
    for (const userId of ids) {
      if (!(await ServerMember.destroy({ where: { serverId: server.id, userId } }))) continue;
      await SocketService.syncServerRoom(server.id, [userId]);
      await ServerMemberRole.destroy({ where: { serverId: server.id, userId } });
      await redisStorage.permissionCache.invalidateServer(server.id);
      await SocketService.emitToServer(server.id, SocketEventType.SERVER_MEMBER_LEFT, { serverId: server.id, userId });
      await SocketService.emitToUser(userId, SocketEventType.SERVER_MEMBER_LEFT, { serverId: server.id, userId });
    }
    if (!(await this.hasLocalMembers(server.id))) await this.dropCopy(server.id);
  }

  // ==================== Our users and servers elsewhere ====================

  private static async userGuid(userId: number): Promise<string> {
    const user = await User.findByPk(userId, { attributes: ["guid", "instanceId"] });
    if (!user || user.instanceId) throw new ApplicationError("user_not_found", API_ERROR_MESSAGES.user_not_found, 404);
    return user.guid;
  }

  /** Look at an invite to a server on another instance. */
  static async previewRemote(userId: number, domain: string, code: string): Promise<IInviteLinkPreview> {
    FederationPolicy.assertAllowed(domain);
    const actor = await this.userGuid(userId);
    const { invite } = await FederationClient.request(domain, "GET", `/invites/${encodeURIComponent(code)}`, {
      actor,
      expect: "invite",
    });
    const copy = await Server.findOne({ where: { guid: invite.server.guid }, attributes: ["id"] });
    // Pictures are shown from here, never from the other instance: each is
    // kept as a copy, as a member's would be, and its bytes are fetched from
    // its holder the first time someone opens the invite. The same copies
    // serve the server once it is joined.
    const pictureOf = async (ref: IFederatedMediaRef | null | undefined) => {
      const media = ref ? await FederationMedia.upsertRef(ref) : null;
      return media ? transformMediaObject(media) : null;
    };
    return {
      code: invite.code,
      server: {
        id: copy?.id ?? 0,
        name: invite.server.name,
        description: invite.server.description,
        icon: await pictureOf(invite.server.icon),
        banner: await pictureOf(invite.server.banner),
        memberCount: invite.server.memberCount,
      },
      inviter: invite.inviter
        ? {
            id: 0,
            guid: invite.inviter.guid,
            username: `${invite.inviter.username}@${domain}`,
            displayName: invite.inviter.displayName,
            ...(invite.inviter.isBot === true ? { isBot: true } : {}),
            avatarShape: invite.inviter.avatarShape,
            turbo: invite.inviter.turbo === true,
            icon: await pictureOf(invite.inviter.avatar),
            banner: await pictureOf(invite.inviter.banner),
            instance: domain,
            createdAt: invite.inviter.updatedAt,
            updatedAt: invite.inviter.updatedAt,
          }
        : null,
      expiresAt: invite.expiresAt,
      isMember: invite.isMember,
    };
  }

  /** Join a server on another instance with one of its invite codes, keeping a copy of it here. */
  static async joinRemote(
    userId: number,
    domain: string,
    code: string,
  ): Promise<{ serverId: number; alreadyMember: boolean }> {
    FederationPolicy.assertAllowed(domain);
    const actor = await this.userGuid(userId);
    const instance = await InstanceRegistry.resolve(domain);
    const response = await FederationClient.request(domain, "POST", `/invites/${encodeURIComponent(code)}/join`, {
      actor,
      expect: "server",
    });
    // the owner's own answer: whatever we last heard about this server, it is here now
    await redisStorage.federation.clearTombstone(response.snapshot.server.guid);
    await this.applySnapshot(instance, response.snapshot, { admit: userId });
    const server = await Server.findOne({ where: { guid: response.snapshot.server.guid, instanceId: instance.id } });
    if (!server) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        502,
      );
    }
    const channelGuids = response.snapshot.channels.map((channel) => channel.guid);
    await FederationMessages.applyLatest(instance, channelGuids, response.messages, response.snapshot.version);
    FederationSoundboard.syncInBackground(server, actor);
    return { serverId: server.id, alreadyMember: !!response.alreadyMember };
  }

  /** Leave a server another instance owns: it takes us out, then we drop our side. */
  static async leaveRemote(userId: number, server: any) {
    const domain = guidInstance(server.guid)!;
    FederationPolicy.assertAllowed(domain);
    const actor = await this.userGuid(userId);
    const instance = await InstanceRegistry.resolve(domain);
    await FederationClient.request(domain, "POST", `/servers/${encodeURIComponent(server.guid)}/leave`, { actor });
    await this.removeMembers(instance, server.guid, [actor]);
  }

  /** A fresh snapshot from the owner, for when we may have missed changes. */
  static async refresh(server: any) {
    const domain = guidInstance(server.guid)!;
    if (!FederationPolicy.isAllowed(domain)) return;
    const local = await ServerMember.findOne({
      where: { serverId: server.id },
      include: [{ model: User, as: "user", where: { instanceId: null }, attributes: ["guid"] }],
    });
    if (!local) return;
    const instance = await InstanceRegistry.resolve(domain);
    const response = await FederationClient.request(domain, "GET", `/servers/${encodeURIComponent(server.guid)}`, {
      actor: (local as any).user.guid,
      expect: "server",
    });
    await this.applySnapshot(instance, response.snapshot);
    // and whatever was said that we missed
    const channelGuids = response.snapshot.channels.map((channel) => channel.guid);
    await FederationMessages.applyLatest(instance, channelGuids, response.messages, response.snapshot.version, {
      announce: true,
    });
    // a change to its soundboard, or who is in its calls, can have been missed with the rest
    FederationSoundboard.syncInBackground(server, (local as any).user.guid);
    const FederationVoice = require("./voice").default as typeof import("./voice").default;
    void FederationVoice.refreshServerLive(server.id, (local as any).userId, { force: true });
  }
}
