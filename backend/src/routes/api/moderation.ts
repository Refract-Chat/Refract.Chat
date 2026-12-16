import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";

import { managed } from "../../federation/manage";
import ModerationController from "../../controllers/moderation";
import { localOnly } from "../../middleware/permission";

// permission checks live in the moderation service rather than route
// middleware, because each action also has rules about who it may target.
// Moderating another instance's server happens there: a copy passes the
// request on to its owner (`managed`), and refuses it if that can't be done.
export const moderationRouter = express.Router();

moderationRouter.use(authorizeJwt());
moderationRouter.param("userGuid", resolveUserGuid);

// messages from moderators the current user has not acknowledged yet
moderationRouter.get("/notices", ensureRateLimit({ type: "read" }), ModerationController.listNotices);

moderationRouter.post(
  "/notices/:noticeId/acknowledge",
  ensureRateLimit({ type: "write" }),
  ModerationController.acknowledgeNotice,
);

// stop a member sending, reacting or joining voice for a while
moderationRouter.post(
  "/servers/:serverId/members/:userGuid/timeout",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.timeout", localOnly({ server: "serverId" }), ModerationController.timeoutMember),
);

moderationRouter.delete(
  "/servers/:serverId/members/:userGuid/timeout",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.untimeout", localOnly({ server: "serverId" }), ModerationController.removeTimeout),
);

// remove a member from a voice call
moderationRouter.post(
  "/voice/:channelId/members/:userGuid/disconnect",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.disconnect", localOnly({ channel: "channelId" }), ModerationController.disconnectFromVoice),
);

// remove a member from the server for good
moderationRouter.post(
  "/servers/:serverId/bans/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.ban", localOnly({ server: "serverId" }), ModerationController.banMember),
);

// everyone banned from a server, for whoever can lift bans there
moderationRouter.get(
  "/servers/:serverId/bans",
  ensureRateLimit({ type: "read" }),
  ...managed("moderation.bans", ModerationController.listBans),
);

// lift a ban
moderationRouter.delete(
  "/servers/:serverId/bans/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.unban", localOnly({ server: "serverId" }), ModerationController.unbanMember),
);

// the moderators' note on a ban
moderationRouter.patch(
  "/servers/:serverId/bans/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed("moderation.banNote", localOnly({ server: "serverId" }), ModerationController.updateBanNote),
);
