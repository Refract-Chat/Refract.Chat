import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";
import { requireServerMembership, serverPermissionsRequired } from "../../middleware/permission";

import { managed } from "../../federation/manage";
import ServerRoleController from "../../controllers/serverRole";

export const serverRoleRouter = express.Router();

serverRoleRouter.use(authorizeJwt());
serverRoleRouter.param("userGuid", resolveUserGuid);

// Each route asks for the one create/update/delete/assign permission it needs.
// Roles saved before that split still pass: manage_roles implies all four.
// The controllers add the hierarchy on top - nobody but the owner touches a
// role at or above their own, and nobody grants a permission they lack.

// get all roles in a server
serverRoleRouter.get(
  "/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.listRoles,
);

// create a new role
serverRoleRouter.post(
  "/:serverId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.create",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["create_roles"], "serverId"),
    ServerRoleController.createRole,
  ),
);

// update role positions (batch reorder)
// allows reordering multiple roles in one transaction
// this must come before the `/:serverId/:roleId` route to match correctly
serverRoleRouter.post(
  "/:serverId/positions",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.positions",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["update_roles"], "serverId"),
    ServerRoleController.updateRolePositions,
  ),
);

// get all roles for a member
// these member routes must come before `/:serverId/:roleId` as well
serverRoleRouter.get(
  "/:serverId/member/:userGuid",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.getMemberRoles,
);

// assign a role to a member (role hierarchy checked in the controller)
serverRoleRouter.post(
  "/:serverId/member/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.assign",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["assign_roles"], "serverId"),
    ServerRoleController.assignRoleToMember,
  ),
);

// replace every role a member holds
serverRoleRouter.put(
  "/:serverId/member/:userGuid",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.memberRoles",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["assign_roles"], "serverId"),
    ServerRoleController.setMemberRoles,
  ),
);

// remove a role from a member (role hierarchy checked in the controller)
serverRoleRouter.delete(
  "/:serverId/member/:userGuid/:roleId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.unassign",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["assign_roles"], "serverId"),
    ServerRoleController.removeRoleFromMember,
  ),
);

// every role's override for a category, which its synced channels follow
serverRoleRouter.get(
  "/:serverId/category/:categoryId/overrides",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.listCategoryOverrides,
);

// set a category override for a role; synced channels take the change too
serverRoleRouter.patch(
  "/:serverId/category/:categoryId/role/:roleId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.categoryOverride",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["update_roles"], "serverId"),
    ServerRoleController.setCategoryRoleOverride,
  ),
);

// every role's override for one channel
serverRoleRouter.get(
  "/:serverId/channel/:channelId/overrides",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.listChannelOverrides,
);

// set or update a channel-specific override for a role
serverRoleRouter.patch(
  "/:serverId/channel/:channelId/role/:roleId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.channelOverride",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["update_roles"], "serverId"),
    ServerRoleController.setChannelRoleOverride,
  ),
);

// get a specific role
serverRoleRouter.get(
  "/:serverId/:roleId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.getRole,
);

// update a role
serverRoleRouter.patch(
  "/:serverId/:roleId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.update",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["update_roles"], "serverId"),
    ServerRoleController.updateRole,
  ),
);

// delete a role
serverRoleRouter.delete(
  "/:serverId/:roleId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.delete",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["delete_roles"], "serverId"),
    ServerRoleController.deleteRole,
  ),
);

// who holds a role
serverRoleRouter.get(
  "/:serverId/:roleId/members",
  ensureRateLimit({ type: "read" }),
  requireServerMembership("serverId"),
  ServerRoleController.getRoleMembers,
);

// replace everyone who holds a role
serverRoleRouter.put(
  "/:serverId/:roleId/members",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "role.members",
    requireServerMembership("serverId"),
    serverPermissionsRequired(["assign_roles"], "serverId"),
    ServerRoleController.setRoleMembers,
  ),
);
