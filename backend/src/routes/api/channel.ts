import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";

import {
  requireServerMembership,
  serverPermissionsRequired,
  channelPermissionsRequired,
} from "../../middleware/permission";

import { managed } from "../../federation/manage";
import ChannelController from "../../controllers/channel";
import CategoryController from "../../controllers/category";

export const channelRouter = express.Router();

channelRouter.use(authorizeJwt());
channelRouter.param("userGuid", resolveUserGuid);

// Channel and category routes each ask for one create/update/delete
// permission; roles saved with the older manage_channels still pass. Making a
// channel private or changing who can see it also needs update_roles, which
// the controller checks.

// get all private channels for current user
channelRouter.get("/private", ensureRateLimit({ type: "read" }), ChannelController.listPrivateChannels);

// create or get a private channel with people named by `userGuids`, who must let the caller message them
channelRouter.post("/private", ensureRateLimit({ type: "write" }), ChannelController.createPrivateChannel);

channelRouter.patch("/private/:channelId", ensureRateLimit({ type: "write" }), ChannelController.renamePrivateChannel);

// bring people who let the caller message them into a private channel, with its history; the controller checks the caller is in it
channelRouter.post(
  "/private/:channelId/members",
  ensureRateLimit({ type: "write" }),
  ChannelController.addPrivateChannelMembers,
);

// take a private channel out of your own list until someone writes in it, or put it back.
// the controller checks the caller is in it: instance admins get no say over others' lists
channelRouter.put(
  "/private/:channelId/hidden",
  ensureRateLimit({ type: "write" }),
  ChannelController.hidePrivateChannel,
);
channelRouter.delete(
  "/private/:channelId/hidden",
  ensureRateLimit({ type: "write" }),
  ChannelController.showPrivateChannel,
);

// delete a private channel for yourself: what was said so far stops being yours,
// and it leaves your list until the next message. the others keep everything
channelRouter.delete(
  "/private/:channelId/history",
  ensureRateLimit({ type: "write" }),
  ChannelController.deletePrivateChannelHistory,
);

// get channels for a server (user must be a member)
channelRouter.get(
  "/server/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  ChannelController.listServerChannels,
);

// create a new channel in a server
channelRouter.post(
  "/server/:serverId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "channel.create",
    requireServerMembership(),
    serverPermissionsRequired(["create_channels"]),
    ChannelController.createServerChannel,
  ),
);

// move and reorder channels and categories in one go - a sidebar drag
channelRouter.put(
  "/server/:serverId/layout",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "channel.layout",
    requireServerMembership(),
    serverPermissionsRequired(["update_channels"]),
    ChannelController.updateLayout,
  ),
);

// copy a channel - type, category, topic, limits and permissions - just below it
// (copying permissions also needs update_roles, which the controller checks)
channelRouter.post(
  "/server/:serverId/:channelId/duplicate",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "channel.duplicate",
    requireServerMembership(),
    serverPermissionsRequired(["create_channels"]),
    ChannelController.duplicateServerChannel,
  ),
);

// update an existing server channel
channelRouter.patch(
  "/server/:serverId/:channelId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "channel.update",
    requireServerMembership(),
    serverPermissionsRequired(["update_channels"]),
    ChannelController.updateServerChannel,
  ),
);

// delete an existing server channel
channelRouter.delete(
  "/server/:serverId/:channelId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "channel.delete",
    requireServerMembership(),
    serverPermissionsRequired(["delete_channels"]),
    ChannelController.deleteServerChannel,
  ),
);

// remove a member from a private channel
channelRouter.delete(
  "/private/:channelId/members/:userGuid",
  ensureRateLimit({ type: "write" }),
  // leaving a conversation another instance owns is passed on to it
  channelPermissionsRequired(["view_channel"], "channelId", { allowRemote: true }),
  ChannelController.removePrivateChannelMember,
);

//// CHANNEL META

// get members with access to a channel (includes server/channel context)
channelRouter.get(
  "/:channelId/members",
  ensureRateLimit({ type: "read" }),
  channelPermissionsRequired(["view_channel"]),
  ChannelController.getChannelMembers,
);

//// CATEGORY MANAGEMENT

// create a new category in a server
channelRouter.post(
  "/server/:serverId/categories",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "category.create",
    requireServerMembership(),
    serverPermissionsRequired(["create_channels"]),
    CategoryController.createCategory,
  ),
);

// update a category
channelRouter.patch(
  "/server/:serverId/categories/:categoryId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "category.update",
    requireServerMembership(),
    serverPermissionsRequired(["update_channels"]),
    CategoryController.updateCategory,
  ),
);

// delete a category
channelRouter.delete(
  "/server/:serverId/categories/:categoryId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "category.delete",
    requireServerMembership(),
    serverPermissionsRequired(["delete_channels"]),
    CategoryController.deleteCategory,
  ),
);
