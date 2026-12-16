import { NextFunction, Request, RequestHandler, Response } from "express";

import {
  API_ERROR_MESSAGES,
  IErrorCode,
  IFederatedMediaRef,
  IFederationManageRequest,
  IFederationManageResponse,
  IMediaType,
  MediaType,
  ServerPermission,
  displayInstanceDomain,
  guidInstance,
  parseCustomEmojiKey,
  parseGuid,
} from "@refract-chat/sdk";

import database from "../../models";
const { Server, Channel, ChannelCategory, ServerRole, User, Media } = database;

import { ApplicationError } from "../lib/applicationError";
import { transformMediaObject } from "../lib/media";
import { sendSuccess } from "../lib/responseHelper";
import { USER_PUBLIC_ATTRIBUTES, userMediaIncludes } from "../lib/userAttributes";
import { appLogger } from "../middleware/logging";
import CategoryService from "../services/category";
import CategoryPermissionService from "../services/categoryPermission";
import ChannelService from "../services/channel";
import MediaService from "../services/media";
import PermissionService from "../services/permission";
import ServerMemberService from "../services/serverMember";
import ServerRoleService from "../services/serverRole";
import ServerService from "../services/server";
import UserService from "../services/user";
import FederationClient, { FederationRequestError } from "./client";
import FederationMedia from "./media";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationServers from "./servers";
import FederationShadows from "./shadows";
import FederationSoundboard from "./soundboard";

/**
 * Managing a server from another instance.
 *
 * A server is changed only by the instance that owns it, and a copy refuses
 * every change. But a member from elsewhere holds roles there like anyone
 * else, and what those roles let them do, they should be able to do from
 * home: edit channels and roles, moderate, make invite links, read the audit
 * log. So their home instance passes the request on, and the owner does it.
 *
 * The owner runs it through the very handlers its own clients' requests go
 * through, the permission checks included, as the copy it holds of that
 * person. Nothing is decided on the asking side: a route named here is only
 * one the asking instance knows how to translate.
 *
 * Translating is the whole job. Clients name things by ids, which are each
 * instance's own; between instances they are named by GUID. Every managed
 * route says which of its path parameters, query values, body fields and
 * answer fields are ids, and of what. Anything a route does not list never
 * crosses: an id sent across untranslated would name something else there.
 *
 *   client -> home: PATCH /api/v1/role/12/34        (the home's ids)
 *   home -> owner:  POST /federation/v1/servers/<guid>/manage
 *                   { route: "role.update", params: { serverId: <guid>, roleId: <guid> }, body }
 *   owner:          the same route's handlers, with its own ids, as the member's copy
 *   owner -> home:  { status, body, snapshot }
 *   home:           takes the snapshot, so everyone here sees the change, and answers its client
 *                   in its own ids
 */

// ==================== What routes say about themselves ====================

/** What an id names. A channel, category or role is always one of the server being managed. */
type RefKind = "server" | "channel" | "category" | "role" | "user";

/** What we hold copies of beyond a bare id, and so can answer with in full. */
type CopyKind = "role" | "channel" | "category" | "sound" | "soundCategory";

/**
 * Sounds and their categories are held here under the owner's own ids, scoped
 * to their server (federation/soundboard.ts), so those ids cross as they are.
 * So do a calendar event's and a bot's: those are kept only by the owner.
 */
const HOST_NAMED = new Set<CopyKind>(["sound", "soundCategory"]);

/**
 * One value in a request or an answer, and how it crosses:
 *
 * - `plain`: as it is. Text, numbers, flags, times: nothing an instance reads as an id.
 * - `id`: an id here, a GUID between instances.
 * - `idBy`: an id whose kind a sibling field names (an audit entry's target).
 * - `keyed`: an object with an id of this kind for each key.
 * - `person`: a user as the API describes them. Crosses as their GUID; each
 *   instance describes people its own way (who is "from elsewhere" differs).
 * - `copy`: something the owner made or changed that the asking instance also
 *   holds. Crosses as its GUID, and is answered from the copy.
 * - `upload`: in a request, the id of a file whoever asks just uploaded to
 *   their own instance. Crosses as a reference to it; the owner fetches the
 *   file and keeps it as an upload of its own, as what it stores must be.
 * - `media`: in an answer, a file the owner holds, as the API describes one.
 *   Crosses as a reference, and is shown from the asking instance's copy.
 * - `emoji`: a standard emoji; a custom one is an instance's own, and refused.
 * - `fields`: an object of only these fields. `each`: a list.
 * - `local`: not sent at all; the asking instance answers it from its copy,
 *   once it has taken the owner's snapshot.
 */
type Node =
  | { node: "plain"; without?: readonly string[] }
  | { node: "id"; kind: RefKind }
  | { node: "idBy"; field: string }
  | { node: "keyed"; kind: RefKind; item: Node }
  | { node: "person" }
  | { node: "copy"; kind: CopyKind }
  | { node: "upload"; mediaType: IMediaType }
  | { node: "media"; mediaType: IMediaType }
  | { node: "emoji" }
  | { node: "fields"; fields: Record<string, Node> }
  | { node: "each"; item: Node }
  | { node: "local"; build: (context: ReplyContext) => Promise<unknown> };

/** What the asking instance has to hand when it puts an answer together for its client. */
interface ReplyContext {
  /** our copy of the server, as it is after the owner's snapshot */
  server: any;
  /** who asked */
  userId: number;
  /** the path parameters of their request: our own ids */
  params: Record<string, string>;
  memo: Map<string, Promise<unknown>>;
}

interface ManagedRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** under /api/v1, as its router mounts it: checked against the router by a test */
  path: string;
  /**
   * What each path parameter names. One is the server, or a channel of it.
   * `hostId` is a number the owner gave something only it keeps (a sound, a
   * calendar event), which the asking instance holds as given. `userGuid` is
   * a person, whom clients name by GUID: it crosses as it is, and the owner's
   * handlers also get their local id as `userId`, as its own router gives them.
   */
  params: Record<string, RefKind | "text" | "hostId" | "userGuid">;
  query?: Record<string, Node>;
  body?: Node;
  /** the answer beyond `success`; nothing listed, nothing answered */
  reply?: Record<string, Node>;
  /** after a change, what the owner sends back besides the server: its soundboard as it now is */
  sends?: "soundboard";
  /** a request that only reads, whatever its method: the owner sends no snapshot after it */
  readOnly?: true;
  /**
   * For a route that takes an upload: the permission its own handlers will ask
   * for. The owner fetches and stores the file before they run, so it checks
   * this first, and fetches nothing for someone they would refuse anyway.
   */
  takesUploadsWith?: ServerPermission;
}

const plain: Node = { node: "plain" };
const upload = (mediaType: IMediaType): Node => ({ node: "upload", mediaType });
const media = (mediaType: IMediaType): Node => ({ node: "media", mediaType });
const keyed = (kind: RefKind, item: Node): Node => ({ node: "keyed", kind, item });
const emoji: Node = { node: "emoji" };
const id = (kind: RefKind): Node => ({ node: "id", kind });
const each = (item: Node): Node => ({ node: "each", item });
const ids = (kind: RefKind): Node => each(id(kind));
const fields = (shape: Record<string, Node>): Node => ({ node: "fields", fields: shape });
const copy = (kind: CopyKind): Node => ({ node: "copy", kind });
const person: Node = { node: "person" };
const local = (build: (context: ReplyContext) => Promise<unknown>): Node => ({ node: "local", build });

// ==================== Answers built from our copy ====================

const COPIES: Record<CopyKind, (context: ReplyContext, id: number) => Promise<unknown>> = {
  role: async (_context, roleId) => {
    const role = await ServerRoleService.getById(roleId);
    return role ? ServerRoleService.transformToResponse(role) : null;
  },
  // as the one who asked sees it, with their own permissions in it
  channel: async (context, channelId) =>
    (await ChannelService.listByServerForUser(context.server.id, context.userId)).find(
      (channel: any) => channel.id === channelId,
    ) ??
    (await Channel.findOne({ where: { id: channelId, serverId: context.server.id } }))?.toJSON() ??
    null,
  category: async (_context, categoryId) => {
    const category = await CategoryService.getById(categoryId);
    return category ? (await CategoryPermissionService.withAccessRoleIds([category]))[0] : null;
  },
  // from the soundboard as the owner just sent it
  sound: async (context, soundId) =>
    (await FederationSoundboard.board(context.server, context.userId)).sounds.find((sound) => sound.id === soundId) ??
    null,
  soundCategory: async (context, categoryId) =>
    (await FederationSoundboard.board(context.server, context.userId)).categories.find(
      (category) => category.id === categoryId,
    ) ?? null,
};

const param = (context: ReplyContext, name: string) => Number(context.params[name]);

/** The server's channels and categories as whoever asked sees them, read once for both. */
function layout(context: ReplyContext): Promise<{ channels: unknown[]; categories: unknown[] }> {
  let read = context.memo.get("layout") as Promise<{ channels: unknown[]; categories: unknown[] }> | undefined;
  if (!read) {
    read = (async () => {
      const [channels, categories, occupied] = await Promise.all([
        ChannelService.listByServerForUser(context.server.id, context.userId),
        CategoryService.getByServerId(context.server.id),
        ChannelService.getOccupiedCategoryIds(context.server.id),
      ]);
      return { channels, categories: ChannelService.categoriesShownWith(categories, occupied, channels) };
    })();
    context.memo.set("layout", read);
  }
  return read;
}

// ==================== Shapes only the owner keeps ====================

const inviteLink = fields({
  code: plain,
  serverId: id("server"),
  createdBy: person,
  expiresAt: plain,
  maxUses: plain,
  uses: plain,
  createdAt: plain,
});

const ban = fields({
  serverId: id("server"),
  userId: id("user"),
  user: person,
  bannedBy: person,
  reason: plain,
  note: plain,
  noteUpdatedBy: person,
  noteUpdatedAt: plain,
  expiresAt: plain,
  createdAt: plain,
});

const auditEntry = fields({
  // the owner's own, and only ever handed back to it as `before`
  id: plain,
  serverId: id("server"),
  action: plain,
  actor: person,
  targetType: plain,
  targetId: { node: "idBy", field: "targetType" },
  targetName: plain,
  // names and values as they were; the few ids kept beside them are the owner's, and stay there
  details: { node: "plain", without: ["accessRoleIds", "badgeId"] },
  createdAt: plain,
});

const roleBody = fields({ name: plain, color: plain, permissions: plain, defaultChannelPermissions: plain });
const overrideBody = fields({ allow: plain, deny: plain });

/** A calendar event. They are kept only by the owner, so `id` is its own and crosses as it is. */
const calendarEvent = fields({
  id: plain,
  serverId: id("server"),
  createdBy: id("user"),
  name: plain,
  banner: media(MediaType.SERVER_BANNER),
  startsAt: plain,
  endsAt: plain,
  allDay: plain,
  description: plain,
  location: plain,
  channelId: id("channel"),
  attendeeIds: ids("user"),
  attendeeResponses: keyed("user", plain),
  createdAt: plain,
  updatedAt: plain,
});
const calendarEventBody = fields({
  name: plain,
  startsAt: plain,
  endsAt: plain,
  allDay: plain,
  banner: upload(MediaType.SERVER_BANNER),
  description: plain,
  location: plain,
  channelId: id("channel"),
  attendeeIds: ids("user"),
});
const calendarUnread = { count: plain, eventIds: plain };

/**
 * A bot. Bots are kept only by the owner, so `id` is its own and crosses as it
 * is. The account a bot acts as is a member of the server like any other, and
 * so are whoever made it and whoever stands behind it.
 */
const bot = fields({
  id: plain,
  serverId: id("server"),
  userId: id("user"),
  name: plain,
  username: plain,
  description: plain,
  roleIds: ids("role"),
  serverPermissionMask: plain,
  channelPermissionMask: plain,
  enabled: plain,
  createdBy: id("user"),
  authorizedBy: id("user"),
  authorizedByName: plain,
  status: plain,
  statusReason: plain,
  icon: media(MediaType.USER_ICON),
  createdAt: plain,
  lastUsedAt: plain,
  expiresAt: plain,
});
const botAccess = { roleIds: ids("role"), serverPermissionMask: plain, channelPermissionMask: plain };
const botBody = { name: plain, username: plain, description: plain, ...botAccess };
// a sound's category is named by the owner's id for it, as the asking instance holds it
const soundBody = { name: plain, emoji, volume: plain, categoryId: plain };

// ==================== The routes ====================

/**
 * Every route a member from elsewhere can use on a server through their own
 * instance. A route is here once its router wraps its handlers in
 * {@link managed}; what is not here stays the owner's own to do: badges
 * (which don't cross instances yet), deleting the server and handing it on.
 *
 * One request is asked for without being here: a bot's picture sent as a file
 * (`POST /server/:serverId/bots/:botId/avatar`), which its controller keeps as
 * an upload and asks for as `bots.profile`.
 */
export const MANAGED_ROUTES = {
  // ---- the server ----
  "server.update": {
    method: "PATCH",
    path: "/server/:serverId",
    params: { serverId: "server" },
    body: fields({
      name: plain,
      description: plain,
      color: plain,
      icon: upload(MediaType.SERVER_ICON),
      banner: upload(MediaType.SERVER_BANNER),
      calendarsEnabled: plain,
      afkTimeoutSeconds: plain,
      welcomeChannelId: id("channel"),
    }),
    reply: { server: local((context) => ServerService.getOne(context.server.id)) },
    takesUploadsWith: "manage_server",
  },
  "server.nickname": {
    method: "PATCH",
    path: "/server/:serverId/members/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ nickname: plain }),
    reply: { member: fields({ serverId: id("server"), userId: id("user"), nickname: plain }) },
  },
  "server.kick": {
    method: "DELETE",
    path: "/server/:serverId/members/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
  },
  "server.audit": {
    method: "GET",
    path: "/server/:serverId/audit-log",
    params: { serverId: "server" },
    query: { before: plain, limit: plain, action: plain, actorId: id("user") },
    reply: { entries: each(auditEntry), hasMore: plain },
  },

  // ---- invite links ----
  "invites.create": {
    method: "POST",
    path: "/server/:serverId/invite-links",
    params: { serverId: "server" },
    body: fields({ expiresInSeconds: plain, maxUses: plain }),
    reply: { link: inviteLink },
  },
  "invites.list": {
    method: "GET",
    path: "/server/:serverId/invite-links",
    params: { serverId: "server" },
    reply: { links: each(inviteLink) },
  },
  "invites.revoke": {
    method: "DELETE",
    path: "/server/:serverId/invite-links/:code",
    params: { serverId: "server", code: "text" },
  },

  // ---- roles ----
  "role.create": {
    method: "POST",
    path: "/role/:serverId",
    params: { serverId: "server" },
    body: roleBody,
    reply: { role: copy("role") },
  },
  "role.update": {
    method: "PATCH",
    path: "/role/:serverId/:roleId",
    params: { serverId: "server", roleId: "role" },
    body: roleBody,
    reply: { role: local((context) => COPIES.role(context, param(context, "roleId"))) },
  },
  "role.delete": {
    method: "DELETE",
    path: "/role/:serverId/:roleId",
    params: { serverId: "server", roleId: "role" },
  },
  "role.positions": {
    method: "POST",
    path: "/role/:serverId/positions",
    params: { serverId: "server" },
    body: each(fields({ roleId: id("role"), position: plain })),
    reply: { roles: each(copy("role")) },
  },
  "role.assign": {
    method: "POST",
    path: "/role/:serverId/member/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ roleId: id("role") }),
  },
  "role.unassign": {
    method: "DELETE",
    path: "/role/:serverId/member/:userGuid/:roleId",
    params: { serverId: "server", userGuid: "userGuid", roleId: "role" },
  },
  "role.memberRoles": {
    method: "PUT",
    path: "/role/:serverId/member/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ roleIds: ids("role") }),
    reply: {
      roles: local((context) => ServerMemberService.getRolesForUser(context.server.id, param(context, "userId"))),
    },
  },
  "role.members": {
    method: "PUT",
    path: "/role/:serverId/:roleId/members",
    params: { serverId: "server", roleId: "role" },
    // people cross as the GUIDs clients name them by; the owner's handler resolves them
    body: fields({ userGuids: plain }),
    reply: { added: ids("user"), removed: ids("user") },
  },
  "role.categoryOverride": {
    method: "PATCH",
    path: "/role/:serverId/category/:categoryId/role/:roleId",
    params: { serverId: "server", categoryId: "category", roleId: "role" },
    body: overrideBody,
  },
  "role.channelOverride": {
    method: "PATCH",
    path: "/role/:serverId/channel/:channelId/role/:roleId",
    params: { serverId: "server", channelId: "channel", roleId: "role" },
    body: overrideBody,
  },

  // ---- channels and categories ----
  "channel.create": {
    method: "POST",
    path: "/channel/server/:serverId",
    params: { serverId: "server" },
    body: fields({
      name: plain,
      type: plain,
      categoryId: id("category"),
      isPrivate: plain,
      isNsfw: plain,
      accessRoleIds: ids("role"),
    }),
    reply: { channel: copy("channel") },
  },
  "channel.layout": {
    method: "PUT",
    path: "/channel/server/:serverId/layout",
    params: { serverId: "server" },
    body: fields({
      channels: each(fields({ id: id("channel"), categoryId: id("category"), position: plain })),
      categories: each(fields({ id: id("category"), position: plain })),
    }),
    reply: {
      channels: local(async (context) => (await layout(context)).channels),
      categories: local(async (context) => (await layout(context)).categories),
    },
  },
  "channel.duplicate": {
    method: "POST",
    path: "/channel/server/:serverId/:channelId/duplicate",
    params: { serverId: "server", channelId: "channel" },
    body: fields({ name: plain }),
    reply: { channel: copy("channel") },
  },
  "channel.update": {
    method: "PATCH",
    path: "/channel/server/:serverId/:channelId",
    params: { serverId: "server", channelId: "channel" },
    body: fields({
      name: plain,
      description: plain,
      categoryId: id("category"),
      position: plain,
      isNsfw: plain,
      isPrivate: plain,
      accessRoleIds: ids("role"),
      slowModeSeconds: plain,
      userLimit: plain,
      syncWithCategory: plain,
    }),
    reply: { channel: local((context) => COPIES.channel(context, param(context, "channelId"))) },
  },
  "channel.delete": {
    method: "DELETE",
    path: "/channel/server/:serverId/:channelId",
    params: { serverId: "server", channelId: "channel" },
  },
  "category.create": {
    method: "POST",
    path: "/channel/server/:serverId/categories",
    params: { serverId: "server" },
    body: fields({ name: plain }),
    reply: { category: copy("category") },
  },
  "category.update": {
    method: "PATCH",
    path: "/channel/server/:serverId/categories/:categoryId",
    params: { serverId: "server", categoryId: "category" },
    body: fields({ name: plain, position: plain, isPrivate: plain, accessRoleIds: ids("role") }),
    reply: { category: local((context) => COPIES.category(context, param(context, "categoryId"))) },
  },
  "category.delete": {
    method: "DELETE",
    path: "/channel/server/:serverId/categories/:categoryId",
    params: { serverId: "server", categoryId: "category" },
  },

  // ---- moderation ----
  "moderation.timeout": {
    method: "POST",
    path: "/moderation/servers/:serverId/members/:userGuid/timeout",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ durationSeconds: plain, message: plain }),
    reply: { timeoutUntil: plain },
  },
  "moderation.untimeout": {
    method: "DELETE",
    path: "/moderation/servers/:serverId/members/:userGuid/timeout",
    params: { serverId: "server", userGuid: "userGuid" },
    reply: { timeoutUntil: plain },
  },
  "moderation.ban": {
    method: "POST",
    path: "/moderation/servers/:serverId/bans/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ message: plain, note: plain, durationSeconds: plain, hideMessagesSeconds: plain }),
  },
  "moderation.bans": {
    method: "GET",
    path: "/moderation/servers/:serverId/bans",
    params: { serverId: "server" },
    reply: { bans: each(ban) },
  },
  "moderation.unban": {
    method: "DELETE",
    path: "/moderation/servers/:serverId/bans/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    query: { unhideMessages: plain },
  },
  "moderation.banNote": {
    method: "PATCH",
    path: "/moderation/servers/:serverId/bans/:userGuid",
    params: { serverId: "server", userGuid: "userGuid" },
    body: fields({ note: plain }),
    reply: { ban },
  },
  "moderation.disconnect": {
    method: "POST",
    path: "/moderation/voice/:channelId/members/:userGuid/disconnect",
    params: { channelId: "channel", userGuid: "userGuid" },
    body: fields({ message: plain }),
  },
  "voice.move": {
    method: "POST",
    path: "/livekit/move/:channelId",
    params: { channelId: "channel" },
    body: fields({ sourceChannelId: id("channel"), userGuid: plain }),
  },

  // ---- the soundboard ----
  "soundboard.create": {
    method: "POST",
    path: "/soundboard/server/:serverId",
    params: { serverId: "server" },
    body: fields({ ...soundBody, mediaId: upload(MediaType.SOUNDBOARD_SOUND), durationMs: plain }),
    reply: { sound: copy("sound") },
    sends: "soundboard",
    takesUploadsWith: "manage_soundboard",
  },
  "soundboard.update": {
    method: "PATCH",
    path: "/soundboard/server/:serverId/:soundId",
    params: { serverId: "server", soundId: "hostId" },
    body: fields(soundBody),
    reply: { sound: copy("sound") },
    sends: "soundboard",
  },
  "soundboard.delete": {
    method: "DELETE",
    path: "/soundboard/server/:serverId/:soundId",
    params: { serverId: "server", soundId: "hostId" },
    sends: "soundboard",
  },
  "soundboard.category.create": {
    method: "POST",
    path: "/soundboard/server/:serverId/categories",
    params: { serverId: "server" },
    body: fields({ name: plain }),
    reply: { category: copy("soundCategory") },
    sends: "soundboard",
  },
  "soundboard.category.order": {
    method: "PUT",
    path: "/soundboard/server/:serverId/categories/order",
    params: { serverId: "server" },
    body: fields({ order: plain }),
    sends: "soundboard",
  },
  "soundboard.category.update": {
    method: "PATCH",
    path: "/soundboard/server/:serverId/categories/:categoryId",
    params: { serverId: "server", categoryId: "hostId" },
    body: fields({ name: plain }),
    reply: { category: copy("soundCategory") },
    sends: "soundboard",
  },
  "soundboard.category.delete": {
    method: "DELETE",
    path: "/soundboard/server/:serverId/categories/:categoryId",
    params: { serverId: "server", categoryId: "hostId" },
    sends: "soundboard",
  },

  // ---- the calendar: events are kept only by the owner, so reading them asks it too ----
  "calendar.list": {
    method: "GET",
    path: "/calendar/servers/:serverId/events",
    params: { serverId: "server" },
    query: { from: plain, to: plain },
    reply: { events: each(calendarEvent) },
  },
  "calendar.get": {
    method: "GET",
    path: "/calendar/servers/:serverId/events/:eventId",
    params: { serverId: "server", eventId: "hostId" },
    reply: { event: calendarEvent },
  },
  "calendar.create": {
    method: "POST",
    path: "/calendar/servers/:serverId/events",
    params: { serverId: "server" },
    body: calendarEventBody,
    reply: { event: calendarEvent },
    takesUploadsWith: "create_events",
  },
  "calendar.update": {
    method: "PATCH",
    path: "/calendar/servers/:serverId/events/:eventId",
    params: { serverId: "server", eventId: "hostId" },
    body: calendarEventBody,
    reply: { event: calendarEvent },
    takesUploadsWith: "update_events",
  },
  "calendar.delete": {
    method: "DELETE",
    path: "/calendar/servers/:serverId/events/:eventId",
    params: { serverId: "server", eventId: "hostId" },
  },
  "calendar.unread": {
    method: "GET",
    path: "/calendar/servers/:serverId/unread",
    params: { serverId: "server" },
    reply: calendarUnread,
  },
  "calendar.seen": {
    method: "POST",
    path: "/calendar/servers/:serverId/seen",
    params: { serverId: "server" },
    body: fields({ eventId: plain }),
    reply: calendarUnread,
  },

  // ---- bots: kept only by the owner, so reading them asks it too ----
  "bots.list": {
    method: "GET",
    path: "/server/:serverId/bots/",
    params: { serverId: "server" },
    reply: { bots: each(bot), limits: plain },
  },
  "bots.create": {
    method: "POST",
    path: "/server/:serverId/bots/",
    params: { serverId: "server" },
    body: fields(botBody),
    // The token is shown once, to whoever asked. It is the owner's to check, and
    // works only there; on its way back it is held by the asking instance no
    // longer than the answer takes, and stored by neither.
    reply: { bot, token: plain },
  },
  "bots.preview": {
    method: "POST",
    path: "/server/:serverId/bots/preview",
    params: { serverId: "server" },
    body: fields(botAccess),
    reply: {
      preview: fields({
        serverPermissionMask: plain,
        channels: each(fields({ id: id("channel"), name: plain, type: plain, permissions: plain })),
      }),
    },
    readOnly: true,
  },
  "bots.username": {
    method: "GET",
    path: "/server/:serverId/bots/username",
    params: { serverId: "server" },
    // a handle is taken or free on the owner, where the bot's account is
    query: { username: plain, botId: plain },
    reply: { username: plain, available: plain },
  },
  "bots.avatar.remove": {
    method: "DELETE",
    path: "/server/:serverId/bots/:botId/avatar",
    params: { serverId: "server", botId: "hostId" },
    reply: { bot },
  },
  "bots.update": {
    method: "PATCH",
    path: "/server/:serverId/bots/:botId",
    params: { serverId: "server", botId: "hostId" },
    body: fields({ ...botBody, enabled: plain }),
    reply: { bot },
  },
  "bots.profile": {
    method: "PATCH",
    path: "/server/:serverId/bots/:botId/profile",
    params: { serverId: "server", botId: "hostId" },
    body: fields({
      avatarShape: plain,
      pronouns: plain,
      bio: plain,
      primaryColor: plain,
      accentColor: plain,
      customCss: plain,
      icon: upload(MediaType.USER_ICON),
      banner: upload(MediaType.USER_BANNER),
      background: upload(MediaType.USER_BACKGROUND),
    }),
    reply: { bot },
    takesUploadsWith: "create_bots",
  },
  "bots.rotate": {
    method: "POST",
    path: "/server/:serverId/bots/:botId/rotate-token",
    params: { serverId: "server", botId: "hostId" },
    reply: { bot, token: plain },
  },
  "bots.delete": {
    method: "DELETE",
    path: "/server/:serverId/bots/:botId",
    params: { serverId: "server", botId: "hostId" },
  },
} as const satisfies Record<string, ManagedRoute>;

export type ManagedRouteName = keyof typeof MANAGED_ROUTES;

const routeNamed = (name: string): ManagedRoute | undefined =>
  Object.prototype.hasOwnProperty.call(MANAGED_ROUTES, name)
    ? (MANAGED_ROUTES as Record<string, ManagedRoute>)[name]
    : undefined;

// ==================== Ids and GUIDs ====================

const MISSING: Record<RefKind, IErrorCode> = {
  server: "server_not_found",
  channel: "channel_not_found",
  category: "category_not_found",
  role: "role_not_found",
  user: "user_not_found",
};
const IN_SERVER: Partial<Record<RefKind, any>> = { channel: Channel, category: ChannelCategory, role: ServerRole };
const isKind = (value: unknown): value is RefKind => typeof value === "string" && value in MISSING;

const missing = (kind: RefKind) => new ApplicationError(MISSING[kind], API_ERROR_MESSAGES[MISSING[kind]], 404);
const malformed = (what: string) => new ApplicationError("invalid_parameters", what, 400);

/**
 * A request must name things that exist, and is refused when it doesn't. An
 * answer leaves out what the reader can't name: a role its instance isn't shown.
 */
type Purpose = "request" | "reply";

/**
 * One instance's side of a managed request: the server as it holds it, and the
 * instance it is talking to. Everything named is looked up inside that server,
 * so nothing crosses that belongs to another one.
 */
class Scope {
  private readonly guids = new Map<string, Promise<string | null>>();
  private readonly localIds = new Map<string, Promise<number | null>>();
  /** uploads here that the owner was pointed at: its copy is what is kept, so ours go once it has answered */
  readonly uploads: number[] = [];

  constructor(
    readonly server: any,
    readonly peer: any,
    /** who is acting, as this instance holds them */
    readonly userId: number,
  ) {}

  /** The owner has its own copy of each file by now, or refused the request: either way ours has no more use. */
  async releaseUploads(): Promise<void> {
    if (!this.uploads.length) return;
    try {
      const released = await MediaService.markMedia(this.uploads, "removed");
      await MediaService.purgeRemoved(released.map((row: any) => row.id));
    } catch (error: any) {
      appLogger.warn("[federation] could not release an upload passed to another instance", {
        error: error?.message,
      });
    }
  }

  guidOf(kind: RefKind, localId: number): Promise<string | null> {
    const key = `${kind}:${localId}`;
    let found = this.guids.get(key);
    if (!found) {
      found = this.readGuid(kind, localId);
      this.guids.set(key, found);
    }
    return found;
  }

  private async readGuid(kind: RefKind, localId: number): Promise<string | null> {
    if (kind === "server") return localId === this.server.id ? this.server.guid : null;
    if (kind === "user") return (await User.findByPk(localId, { attributes: ["guid"] }))?.guid ?? null;
    const row = await IN_SERVER[kind].findOne({ where: { id: localId, serverId: this.server.id } });
    return row?.guid ?? null;
  }

  idOf(kind: RefKind, guid: string): Promise<number | null> {
    let found = this.localIds.get(guid);
    if (!found) {
      found = this.readId(kind, guid);
      this.localIds.set(guid, found);
    }
    return found;
  }

  private async readId(kind: RefKind, guid: string): Promise<number | null> {
    if (parseGuid(guid)?.type !== kind) return null;
    if (kind === "server") return guid === this.server.guid ? this.server.id : null;
    // ours, a copy we hold, or a copy made now from what their own instance says of them
    if (kind === "user") return (await FederationShadows.resolveUser(this.peer, guid))?.id ?? null;
    const row = await IN_SERVER[kind].findOne({ where: { guid, serverId: this.server.id }, attributes: ["id"] });
    return row?.id ?? null;
  }

  /** Someone as this instance's API describes them. */
  async describe(guid: unknown): Promise<unknown> {
    if (typeof guid !== "string") return null;
    const userId = await this.idOf("user", guid);
    if (!userId) return null;
    const row = await User.findByPk(userId, {
      attributes: [...USER_PUBLIC_ATTRIBUTES, "instanceId"],
      include: userMediaIncludes(Media),
    });
    return UserService.transformToMinimal(row);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A list whose entries name things: one that can't be named is left out, not sent as a gap. */
const namesThings = (node: Node) => node.node === "id" || node.node === "copy" || node.node === "person";

/**
 * Whether an entry of a list in an answer crossed as nothing its reader can
 * name: a bare reference that found nothing, or a description of something
 * (a channel in a bot's preview) whose own id did.
 */
const unnamed = (node: Node, crossed: unknown) =>
  namesThings(node)
    ? crossed === null
    : node.node === "fields" && node.fields.id?.node === "id" && isObject(crossed) && crossed.id === null;

/**
 * A reference to a file of this type that the other instance holds, as it
 * sent it; null for anything else. Only ever one of its own: an instance
 * can't have us fetch, or show, a file held somewhere else.
 */
function mediaRefOf(value: unknown, mediaType: IMediaType, scope: Scope): IFederatedMediaRef | null {
  if (!isObject(value) || value.mediaType !== mediaType) return null;
  const { guid, extension, fileName, size } = value;
  if (parseGuid(guid)?.type !== "media" || guidInstance(guid as string) !== scope.peer.baseUrl) return null;
  if (typeof extension !== "string" || !/^[a-z0-9]{1,16}$/.test(extension)) return null;
  if (fileName !== null && (typeof fileName !== "string" || fileName.length > 128)) return null;
  if (!Number.isSafeInteger(size) || (size as number) < 0) return null;
  return { guid: guid as string, mediaType, extension, fileName, size: size as number };
}

/** What is about to cross, with a GUID wherever it held an id. */
async function toWire(
  node: Node,
  value: unknown,
  scope: Scope,
  purpose: Purpose,
  parent?: Record<string, unknown>,
): Promise<unknown> {
  switch (node.node) {
    case "plain": {
      if (!node.without || !isObject(value)) return value;
      return Object.fromEntries(Object.entries(value).filter(([key]) => !node.without!.includes(key)));
    }
    case "id":
    case "idBy": {
      const kind = node.node === "id" ? node.kind : parent?.[node.field];
      if (value === null || value === undefined) return value;
      // "no category" arrives as an empty string from a form
      if (value === "") return null;
      const localId = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
      if (!isKind(kind) || !Number.isSafeInteger(localId)) {
        if (purpose === "request") throw malformed("That request names something by an id that isn't one.");
        return null;
      }
      const guid = await scope.guidOf(kind, localId as number);
      if (!guid && purpose === "request") throw missing(kind);
      return guid;
    }
    case "person":
      return isObject(value) && parseGuid(value.guid)?.type === "user" ? value.guid : null;
    case "copy":
      if (!isObject(value) || !Number.isSafeInteger(value.id)) return null;
      return HOST_NAMED.has(node.kind) ? value.id : scope.guidOf(node.kind as RefKind, value.id as number);
    case "keyed": {
      if (!isObject(value)) return value === undefined ? undefined : null;
      const sent: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        const guid = /^\d+$/.test(key) ? await scope.guidOf(node.kind, Number(key)) : null;
        if (guid) sent[guid] = await toWire(node.item, entry, scope, purpose);
      }
      return sent;
    }
    case "emoji":
      if (typeof value === "string" && parseCustomEmojiKey(value) !== null) {
        // a custom emoji is one instance's own, by an id that names another emoji anywhere else
        if (purpose === "request") throw malformed("Choose a standard emoji: custom ones don't cross instances.");
        return null;
      }
      return value;
    case "upload": {
      if (value === null || value === undefined) return value;
      const mediaId = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
      // only what whoever asks uploaded for this, and has not yet used
      const upload = Number.isSafeInteger(mediaId)
        ? await MediaService.getOwnedMediaById(mediaId as number, scope.userId, node.mediaType, "pending")
        : null;
      if (!upload) throw malformed("Choose a file you uploaded.");
      // the owner fetches it from here, which serves only what is in use
      await MediaService.markMedia([upload.id], "linked");
      scope.uploads.push(upload.id);
      return FederationMedia.toRef(upload);
    }
    case "media": {
      const guid = isObject(value) ? value.guid : null;
      const row =
        typeof guid === "string"
          ? await Media.findOne({ where: { guid, instanceId: null, status: "linked", mediaType: node.mediaType } })
          : null;
      return row ? FederationMedia.toRef(row) : null;
    }
    case "fields": {
      if (value === null || value === undefined) return value;
      if (!isObject(value)) {
        if (purpose === "request") throw malformed("That request isn't the shape this needs.");
        return null;
      }
      const sent: Record<string, unknown> = {};
      for (const key of Object.keys(value)) {
        const child = node.fields[key];
        if (!child) {
          // an answer drops what isn't listed. A request may not: leaving a field out would
          // look like success while that part of the change never happened
          if (purpose === "request") throw ownersOnly(scope);
          continue;
        }
        const crossed = await toWire(child, value[key], scope, purpose, value);
        if (crossed !== undefined) sent[key] = crossed;
      }
      return sent;
    }
    case "each": {
      if (value === null || value === undefined) return value;
      if (!Array.isArray(value)) {
        if (purpose === "request") throw malformed("That request needs a list.");
        return null;
      }
      const sent: unknown[] = [];
      for (const entry of value) {
        const crossed = await toWire(node.item, entry, scope, purpose);
        if (purpose === "reply" && unnamed(node.item, crossed)) continue;
        sent.push(crossed);
      }
      return sent;
    }
    case "local":
      return undefined;
  }
}

/** What crossed, with this instance's own ids wherever it held a GUID. */
async function fromWire(
  node: Node,
  value: unknown,
  scope: Scope,
  purpose: Purpose,
  context?: ReplyContext,
  parent?: Record<string, unknown>,
): Promise<unknown> {
  switch (node.node) {
    case "plain": {
      if (!node.without || !isObject(value)) return value;
      return Object.fromEntries(Object.entries(value).filter(([key]) => !node.without!.includes(key)));
    }
    case "id":
    case "idBy": {
      const kind = node.node === "id" ? node.kind : parent?.[node.field];
      if (value === null || value === undefined) return value;
      if (!isKind(kind) || typeof value !== "string") {
        if (purpose === "request") throw malformed("That request names something that isn't a GUID.");
        return null;
      }
      const localId = await scope.idOf(kind, value);
      if (!localId && purpose === "request") throw missing(kind);
      return localId;
    }
    case "person":
      return scope.describe(value);
    case "copy": {
      const localId = HOST_NAMED.has(node.kind)
        ? Number.isSafeInteger(value)
          ? (value as number)
          : null
        : typeof value === "string"
          ? await scope.idOf(node.kind as RefKind, value)
          : null;
      return localId && context ? COPIES[node.kind](context, localId) : null;
    }
    case "keyed": {
      if (!isObject(value)) return value === undefined ? undefined : null;
      const taken: Record<string, unknown> = {};
      for (const [guid, entry] of Object.entries(value)) {
        const localId = await scope.idOf(node.kind, guid);
        if (localId) taken[localId] = await fromWire(node.item, entry, scope, purpose, context);
      }
      return taken;
    }
    case "emoji":
      if (typeof value === "string" && parseCustomEmojiKey(value) !== null) {
        if (purpose === "request") throw malformed("Choose a standard emoji: custom ones don't cross instances.");
        return null;
      }
      return value;
    case "upload": {
      if (value === null || value === undefined) return value;
      // a file one of the sender's users uploaded there: fetched, checked, and kept here as theirs
      const ref = mediaRefOf(value, node.mediaType, scope);
      if (!ref) throw malformed("That request names a file its instance doesn't hold.");
      return (await FederationMedia.takeCopy(ref, scope.userId)).id;
    }
    case "media": {
      const ref = mediaRefOf(value, node.mediaType, scope);
      return ref ? transformMediaObject(await FederationMedia.upsertRef(ref)) : null;
    }
    case "fields": {
      if (value === null || value === undefined) return value;
      if (!isObject(value)) {
        if (purpose === "request") throw malformed("That request isn't the shape this needs.");
        return null;
      }
      if (purpose === "request" && Object.keys(value).some((key) => !node.fields[key])) {
        throw malformed("That request holds something this instance doesn't take from another.");
      }
      const taken: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node.fields)) {
        if (child.node === "local") {
          if (context) taken[key] = await child.build(context);
        } else if (key in value) {
          taken[key] = await fromWire(child, value[key], scope, purpose, context, value);
        }
      }
      return taken;
    }
    case "each": {
      if (value === null || value === undefined) return value;
      if (!Array.isArray(value)) {
        if (purpose === "request") throw malformed("That request needs a list.");
        return null;
      }
      const taken: unknown[] = [];
      for (const entry of value) {
        const read = await fromWire(node.item, entry, scope, purpose, context);
        if (purpose === "reply" && unnamed(node.item, read)) continue;
        taken.push(read);
      }
      return taken;
    }
    case "local":
      return context ? node.build(context) : undefined;
  }
}

/** Part of a request this server's own instance keeps to itself. */
const ownersOnly = (scope: Scope) =>
  new ApplicationError(
    "remote_object_readonly",
    `That part of this server can only be changed on ${displayInstanceDomain(guidInstance(scope.server.guid) ?? "")}.`,
    409,
  );

// ==================== Running a route's own handlers ====================

/** Each managed route's handlers, as its router gave them: what the owner runs for a member from elsewhere. */
const chains = new Map<string, RequestHandler[]>();

/**
 * Run a route's handlers outside Express, as its router would for a signed-in
 * client: each in turn until one answers. The answer is what it sent.
 */
async function runHandlers(
  handlers: RequestHandler[],
  given: { method: string; path: string; params: Record<string, string>; query: unknown; body: unknown; user: any },
): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let sent = false;
  let whenSent: () => void = () => undefined;
  const send = (value?: unknown) => {
    body = value;
    sent = true;
    whenSent();
    return response;
  };
  const response: any = {
    locals: {},
    get headersSent() {
      return sent;
    },
    status(code: number) {
      status = code;
      return response;
    },
    sendStatus(code: number) {
      status = code;
      return send();
    },
    json: send,
    send,
    end: () => send(body),
    set: () => response,
    setHeader: () => response,
    header: () => response,
    getHeader: () => undefined,
    type: () => response,
    on: () => response,
    once: () => response,
  };
  const request: any = {
    ...given,
    originalUrl: given.path,
    url: given.path,
    headers: {},
    get: () => undefined,
    header: () => undefined,
    res: response,
  };
  response.req = request;

  for (const handler of handlers) {
    const outcome = await new Promise<"next" | "sent">((resolve, reject) => {
      whenSent = () => resolve("sent");
      const next: NextFunction = (error?: unknown) => (error ? reject(error) : resolve("next"));
      Promise.resolve()
        .then(() => handler(request, response, next))
        // a handler that returns having done neither would leave its caller waiting for good
        .then(() => setImmediate(() => reject(new Error("a handler neither answered nor passed the request on"))))
        .catch(reject);
    });
    if (outcome === "sent") return { status, body };
  }
  throw new Error("no handler answered");
}

// ==================== Both instances' sides ====================

/** The server a request is about, as this instance holds it: named itself, or by one of its channels. */
async function anchor(route: ManagedRoute, params: Record<string, unknown>): Promise<any | null> {
  const named = (kind: RefKind) => {
    const name = Object.keys(route.params).find((key) => route.params[key] === kind);
    const value = name ? Number(params[name]) : NaN;
    return Number.isSafeInteger(value) ? value : null;
  };
  const serverId = named("server");
  if (serverId) return Server.findByPk(serverId);
  const channelId = named("channel");
  const channel = channelId ? await Channel.findByPk(channelId, { attributes: ["serverId"] }) : null;
  return channel?.serverId ? Server.findByPk(channel.serverId) : null;
}

/**
 * Wrap a route's handlers (everything after its rate limit) to make it one a
 * member from elsewhere can use. For a server of ours they run as they are,
 * and they are also what {@link FederationManage.perform} runs for another
 * instance's member. For a copy of someone else's server, the request is
 * passed to its owner instead.
 */
export function managed(name: ManagedRouteName, ...handlers: RequestHandler[]): RequestHandler[] {
  const route = routeNamed(name)!;
  chains.set(name, handlers);
  const pass: RequestHandler = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const server = await anchor(route, request.params);
      // ours, or nothing we hold: the handlers answer as they always have
      if (!server?.instanceId) return next();
      const answer = await FederationManage.ask(name, server, request);
      sendSuccess(response, answer.body as any, answer.status);
    } catch (error) {
      next(error);
    }
  };
  // for the test that checks every route here against its router
  (pass as any).managedRoute = name;
  return [pass, ...handlers];
}

export default class FederationManage {
  /**
   * Our copy of a server another instance owns; null for one of ours, or none.
   * For the rare route whose request can't cross as it is, and so asks the
   * owner in its own way rather than through {@link managed}.
   */
  static async copyOf(serverId: number): Promise<any | null> {
    const server = await Server.findByPk(serverId);
    return server?.instanceId ? server : null;
  }

  /**
   * Ask the owner of a server we hold a copy of to do what one of our users
   * asked, and answer them as our own API would have.
   */
  static async ask(
    name: ManagedRouteName,
    server: any,
    request: Pick<Request, "params" | "query" | "body"> & { user?: unknown },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const route = routeNamed(name)!;
    const user = request.user as any;
    const domain = guidInstance(server.guid)!;
    FederationPolicy.assertAllowed(domain);
    // only someone of ours who is in it has anything to ask its owner
    if (!user || user.instanceId || !(await ServerMemberService.checkMembership(server.id, user.id))) {
      throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
    }
    const instance = await InstanceRegistry.resolve(domain);
    const scope = new Scope(server, instance, user.id);
    try {
      const params: Record<string, string> = {};
      for (const [key, kind] of Object.entries(route.params)) {
        const value = String(request.params[key]);
        if (kind === "hostId" && !/^\d{1,15}$/.test(value)) throw malformed(`That isn't an id of this server's.`);
        params[key] =
          kind === "text" || kind === "hostId" || kind === "userGuid"
            ? value
            : ((await toWire(id(kind), value, scope, "request")) as string);
      }
      const query: Record<string, string> = {};
      for (const [key, node] of Object.entries(route.query ?? {})) {
        const value = request.query?.[key];
        if (typeof value !== "string" || value === "") continue;
        const crossed = await toWire(node, value, scope, "request");
        if (typeof crossed === "string") query[key] = crossed;
      }
      const wire: IFederationManageRequest = { route: name, params, query };
      if (route.body) wire.body = await toWire(route.body, request.body ?? undefined, scope, "request");
      else if (isObject(request.body) && Object.keys(request.body).length) throw ownersOnly(scope);

      let answer: IFederationManageResponse;
      try {
        answer = await FederationClient.request(domain, "POST", `/servers/${encodeURIComponent(server.guid)}/manage`, {
          actor: user.guid,
          body: wire,
          expect: "manage",
        });
      } catch (error) {
        // an instance from before this has no such route, and its server answers that with a page
        if (error instanceof FederationRequestError && error.remoteStatus === 404 && error.status === 502) {
          throw new ApplicationError(
            "federation_manage_unsupported",
            API_ERROR_MESSAGES.federation_manage_unsupported,
            409,
          );
        }
        throw error;
      }

      // what it did, taken now rather than when its event arrives: whoever asked sees it at once
      if (answer.snapshot) {
        if (answer.snapshot.server.guid !== server.guid) {
          throw new FederationRequestError(
            domain,
            502,
            "federation_instance_unreachable",
            API_ERROR_MESSAGES.federation_instance_unreachable,
            false,
          );
        }
        await FederationServers.applySnapshot(instance, answer.snapshot);
      }
      if (answer.soundboard) await FederationSoundboard.apply(instance, answer.soundboard);
      const context: ReplyContext = { server, userId: user.id, params: request.params as any, memo: new Map() };
      const body = route.reply ? await fromWire(fields(route.reply), answer.body, scope, "reply", context) : {};
      return { status: answer.status, body: (body as Record<string, unknown>) ?? {} };
    } finally {
      await scope.releaseUploads();
    }
  }

  /**
   * Do what a member from another instance asked, in a server of ours: the
   * route's own handlers, with our ids, as the copy we hold of them. Throws
   * what the handlers refused it with.
   */
  static async perform(
    instance: any,
    server: any,
    actor: any,
    wire: IFederationManageRequest,
  ): Promise<IFederationManageResponse> {
    const route = routeNamed(wire.route);
    const handlers = chains.get(wire.route);
    if (!route || !handlers) {
      throw new ApplicationError(
        "federation_manage_unsupported",
        API_ERROR_MESSAGES.federation_manage_unsupported,
        409,
      );
    }
    // a copy of someone from elsewhere is only ever an ordinary user here
    if (!actor.instanceId || actor.instanceRole !== "USER") {
      throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
    }
    const scope = new Scope(server, instance, actor.id);

    const params: Record<string, string> = {};
    for (const [key, kind] of Object.entries(route.params)) {
      const value = wire.params[key];
      if (typeof value !== "string") throw malformed(`That request doesn't say which ${key}.`);
      if (kind === "hostId" && !/^\d{1,15}$/.test(value)) throw malformed(`That request's ${key} isn't an id.`);
      if (kind === "userGuid") {
        params[key] = value;
        params.userId = String(await fromWire(id("user"), value, scope, "request"));
        continue;
      }
      params[key] =
        kind === "text" || kind === "hostId" ? value : String(await fromWire(id(kind), value, scope, "request"));
    }
    const query: Record<string, string> = {};
    for (const [key, node] of Object.entries(route.query ?? {})) {
      if (wire.query[key] === undefined) continue;
      const value = await fromWire(node, wire.query[key], scope, "request");
      if (value !== null && value !== undefined) query[key] = String(value);
    }
    if (
      route.takesUploadsWith &&
      !(await PermissionService.checkUserHasServerPermission(server.id, actor.id, route.takesUploadsWith))
    ) {
      throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
    }
    const body = route.body ? await fromWire(route.body, wire.body, scope, "request") : {};

    const result = await runHandlers(handlers, {
      method: route.method,
      path: `/api/v1${route.path}`,
      params,
      query,
      // an empty request has an empty body, as the API's own parser gives one
      body: body ?? {},
      user: await UserService.getById(actor.id),
    });
    if (result.status >= 400) {
      const refusal = isObject(result.body?.error) ? result.body.error : {};
      const code = (typeof refusal.code === "string" ? refusal.code : "internal_server_error") as IErrorCode;
      throw new ApplicationError(
        code,
        typeof refusal.message === "string" ? refusal.message : API_ERROR_MESSAGES[code],
        result.status,
      );
    }

    const exported = route.reply ? await toWire(fields(route.reply), result.body ?? {}, scope, "reply") : {};
    const answer: IFederationManageResponse = { status: result.status, body: (exported as any) ?? {} };
    // a read changed nothing; after a change, the server as the asking instance should now hold it
    if (route.method !== "GET" && !route.readOnly) {
      answer.snapshot = await FederationServers.buildSnapshot(server.id, instance.baseUrl, { fresh: true });
    }
    if (route.sends === "soundboard") answer.soundboard = await FederationSoundboard.describe(server);
    return answer;
  }
}
