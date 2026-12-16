import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";
import { requireServerMembership, serverPermissionsRequired } from "../../middleware/permission";

import { managed } from "../../federation/manage";
import ServerController from "../../controllers/server";

export const serverRouter = express.Router();

serverRouter.use(authorizeJwt());
serverRouter.param("userGuid", resolveUserGuid);

// get servers where the user is a member
serverRouter.get("/list", ensureRateLimit({ type: "read" }), ServerController.listServers);

// create a new server
serverRouter.post("/", ensureRateLimit({ type: "write" }), ServerController.createServer);

// answer an invite sent to you as a direct message
serverRouter.post("/invites/:inviteId/accept", ensureRateLimit({ type: "write" }), ServerController.acceptInvite);
serverRouter.post("/invites/:inviteId/decline", ensureRateLimit({ type: "write" }), ServerController.declineInvite);

// servers the caller could invite a friend to (before /:serverId, which would not match it anyway)
serverRouter.get("/invitable/:userGuid", ensureRateLimit({ type: "read" }), ServerController.listInvitableServers);

// what an invite link leads to, and joining with one; anyone signed in
serverRouter.get("/invite-links/:code", ensureRateLimit({ type: "read" }), ServerController.previewInviteLink);
serverRouter.post("/invite-links/:code/join", ensureRateLimit({ type: "write" }), ServerController.joinInviteLink);

// get server details
serverRouter.get(
  "/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  ServerController.getServer,
);

// update server details
serverRouter.patch(
  "/:serverId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "server.update",
    requireServerMembership(),
    serverPermissionsRequired(["manage_server"]),
    ServerController.updateServer,
  ),
);

// delete a server and everything in it; its owner or an instance admin (checked in the controller)
serverRouter.delete("/:serverId", ensureRateLimit({ type: "write" }), ServerController.deleteServer);

// hand the server to another member; only its owner (checked in the controller)
serverRouter.post(
  "/:serverId/transfer",
  ensureRateLimit({ type: "write" }),
  requireServerMembership(),
  ServerController.transferOwnership,
);

// a member's nickname: anyone their own, others with manage_nicknames (checked in the controller)
serverRouter.patch(
  "/:serverId/members/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed("server.nickname", requireServerMembership(), ServerController.setNickname),
);

// invite links: making one needs create_invites; listing and revoking show
// only the caller's own unless they hold manage_invites (checked in the controller)
serverRouter.post(
  "/:serverId/invite-links",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "invites.create",
    requireServerMembership(),
    serverPermissionsRequired(["create_invites"]),
    ServerController.createInviteLink,
  ),
);
serverRouter.get(
  "/:serverId/invite-links",
  ensureRateLimit({ type: "read" }),
  ...managed("invites.list", requireServerMembership(), ServerController.listInviteLinks),
);
serverRouter.delete(
  "/:serverId/invite-links/:code",
  ensureRateLimit({ type: "write" }),
  ...managed("invites.revoke", requireServerMembership(), ServerController.revokeInviteLink),
);

// who did what in the server
serverRouter.get(
  "/:serverId/audit-log",
  ensureRateLimit({ type: "read" }),
  ...managed(
    "server.audit",
    requireServerMembership(),
    serverPermissionsRequired(["view_audit_log"]),
    ServerController.getAuditLog,
  ),
);

// leave a server
serverRouter.delete(
  "/:serverId/leave",
  ensureRateLimit({ type: "write" }),
  // leaving another instance's server is passed on to it
  requireServerMembership("serverId", { allowRemote: true }),
  ServerController.leaveServer,
);

// remove a member from the server
serverRouter.delete(
  "/:serverId/members/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "server.kick",
    requireServerMembership(),
    serverPermissionsRequired(["manage_members"]),
    ServerController.kickMember,
  ),
);

// search for members in a server by username
serverRouter.get(
  "/:serverId/members/search",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  ServerController.searchMembers,
);

// invite a friend: they get a direct message they can accept or decline
serverRouter.post(
  "/:serverId/invites",
  ensureRateLimit({ type: "write" }),
  requireServerMembership("serverId", { allowRemote: true }),
  serverPermissionsRequired(["create_invites"], "serverId", { allowRemote: true }),
  ServerController.sendInvite,
);
