import type { Request } from "express";
import database from "../../models";
import PermissionService from "../services/permission";
import { hasChannelPermission } from "@refract-chat/sdk";

const id = "([1-9][0-9]*)";
const channelReads = new RegExp(`^/message/channel/${id}(?:/(?:search|pins|around/${id}|${id}/reactions))?$`);
const channelWrites: Record<string, RegExp> = {
  POST: new RegExp(`^/message/channel/${id}(?:/(?:poll|pin/${id}|${id}/poll/end))?$`),
  PATCH: new RegExp(`^/message/channel/${id}/${id}$`),
  DELETE: new RegExp(`^/message/channel/${id}/(?:${id}|pin/${id}|${id}/reactions/[^/]+)$`),
  PUT: new RegExp(`^/message/channel/${id}/${id}/(?:reactions|poll/votes)$`),
};

/** Explicit API surface. New human routes never silently become bot capabilities. */
export async function botRequestAllowed(req: Request, bot: any): Promise<boolean> {
  const prefix = "/api/v1";
  const pathname = req.originalUrl.split("?")[0];
  if (!pathname.startsWith(prefix + "/")) return false;
  const path = pathname.slice(prefix.length).replace(/\/$/, "");
  const method = req.method === "HEAD" ? "GET" : req.method;
  const body = req.body;
  // These routing/identity fields have no meaning in a bot message body.
  if (body && typeof body === "object" && ["serverId", "channelId", "userId", "createdBy"].some((key) => key in body))
    return false;

  if (method === "GET") {
    if (path === "/user") return true;
    // a bot is a member of its own server only, so this is how it finds that server
    if (path === "/server/list") return true;
    const server =
      path.match(new RegExp(`^/server/${id}(?:/(?:audit-log|members/search))?$`)) ??
      path.match(new RegExp(`^/(?:channel/server|role)/${id}$`));
    if (server) return Number(server[1]) === Number(bot.serverId);
    const liveServer = path.match(new RegExp(`^/live/server/${id}$`));
    if (liveServer) return Number(liveServer[1]) === Number(bot.serverId);
    // The download controller resolves linked messages and checks fresh channel
    // visibility, including this bot's server and grant caps, before serving bytes.
    if (/^\/media\/message_attachment\/[^/]+$/.test(path)) return true;
  }

  const upload = method === "POST" && path === "/media/pending";
  const voice =
    method === "GET"
      ? path.match(new RegExp(`^/(?:livekit/token|live/channel)/${id}$`))
      : method === "PATCH"
        ? path.match(new RegExp(`^/livekit/state/${id}$`))
        : null;
  if (upload || voice) {
    if (upload && req.query.mediaType !== "message_attachment") return false;
    if (upload && req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/octet-stream")
      return false;
    const channelId = upload ? req.query.channelId : voice![1];
    if (typeof channelId !== "string" || !/^[1-9][0-9]*$/.test(channelId) || !Number.isSafeInteger(Number(channelId)))
      return false;
    const channel = await database.Channel.findByPk(Number(channelId));
    if (
      !channel ||
      channel.instanceId ||
      channel.serverId !== bot.serverId ||
      channel.type !== (upload ? "SERVER_TEXT" : "SERVER_VOICE")
    )
      return false;
    const permissions = await PermissionService.getUserChannelPermissions(channel.id, bot.userId, true);
    return (
      hasChannelPermission(permissions, "view_channel") &&
      (upload
        ? hasChannelPermission(permissions, "send_messages") && hasChannelPermission(permissions, "upload_files")
        : hasChannelPermission(permissions, "connect"))
    );
  }

  const match =
    method === "GET"
      ? (path.match(channelReads) ?? path.match(new RegExp(`^/channel/${id}/members$`)))
      : path.match(channelWrites[method] ?? /$a/);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return false;
  const channel = await database.Channel.findByPk(Number(match[1]), {
    attributes: ["id", "serverId", "instanceId", "type"],
  });
  if (!channel || channel.instanceId || channel.serverId !== bot.serverId || channel.type !== "SERVER_TEXT")
    return false;
  const mask = await PermissionService.getUserChannelPermissions(channel.id, bot.userId, true);
  if (!hasChannelPermission(mask, "view_channel")) return false;
  // Editing/deleting one's own old messages and removing reactions must also respect current write caps.
  if (method === "PATCH" && !hasChannelPermission(mask, "send_messages")) return false;
  if (
    method === "DELETE" &&
    !path.includes("/pin/") &&
    !path.includes("/reactions/") &&
    !hasChannelPermission(mask, "send_messages") &&
    !hasChannelPermission(mask, "manage_messages")
  )
    return false;
  if (method === "DELETE" && path.includes("/reactions/") && !hasChannelPermission(mask, "add_reactions")) return false;
  if (
    method === "POST" &&
    path.endsWith("/poll/end") &&
    !hasChannelPermission(mask, "create_polls") &&
    !hasChannelPermission(mask, "manage_messages")
  )
    return false;
  return true;
}
