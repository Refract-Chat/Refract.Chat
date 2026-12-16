import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";
import { requireInstanceRole } from "../../middleware/permission";

import AdminController from "../../controllers/admin";
import AnalyticsController from "../../controllers/analytics";
import FederationAdminController from "../../controllers/federationAdmin";
import PushRelayController from "../../controllers/pushRelay";

// instance admin routes - these are INSTANCE-wide, not just for servers
export const adminRouter = express.Router();

adminRouter.use(ensureRateLimit({ type: "admin" }));

// all admin routes require authentication and ADMIN or MOD instance role
adminRouter.use(authorizeJwt());
adminRouter.param("userGuid", resolveUserGuid);
adminRouter.use(requireInstanceRole("ADMIN", "MOD"));

// every key checks its own editRole, so moderators reach these too
adminRouter.get("/config", AdminController.getConfig);
adminRouter.patch("/config", AdminController.updateConfig);
adminRouter.get("/push-relay", requireInstanceRole("ADMIN"), PushRelayController.status);
adminRouter.post("/push-relay/register", requireInstanceRole("ADMIN"), PushRelayController.register);
adminRouter.post("/push-relay/check", requireInstanceRole("ADMIN"), PushRelayController.check);

adminRouter.get("/analytics", requireInstanceRole("ADMIN"), AnalyticsController.getDashboard);
adminRouter.patch("/analytics/settings", requireInstanceRole("ADMIN"), AnalyticsController.updateSettings);
adminRouter.patch("/analytics/preferences", requireInstanceRole("ADMIN"), AnalyticsController.updatePreferences);

// other instances, their keys and approvals; trust is the admin's call, as with the CLI
const federationAdmin = express.Router();
federationAdmin.use(requireInstanceRole("ADMIN"));
federationAdmin.get("/", FederationAdminController.overview);
federationAdmin.post("/instances/:instanceId/approve", FederationAdminController.approve);
federationAdmin.post("/instances/:instanceId/reject", FederationAdminController.reject);
federationAdmin.post("/instances/:instanceId/key/accept", FederationAdminController.acceptKey);
federationAdmin.post("/instances/:instanceId/key/reject", FederationAdminController.rejectKey);
federationAdmin.post("/instances/:instanceId/check", FederationAdminController.check);
federationAdmin.get("/instances/:instanceId/issues", FederationAdminController.issues);
federationAdmin.post("/instances/:instanceId/issues/retry", FederationAdminController.retryIssues);
federationAdmin.post("/instances/:instanceId/issues/dismiss", FederationAdminController.dismissIssues);
federationAdmin.post("/instances/:instanceId/wipe", FederationAdminController.wipe);
adminRouter.use("/federation", federationAdmin);

// list all users
adminRouter.get("/users", AdminController.listUsers);
adminRouter.get("/users/:userGuid", requireInstanceRole("ADMIN"), AdminController.getUserDetails);

// list all servers
adminRouter.get("/servers", AdminController.listServers);

// get instance statistics
adminRouter.get("/stats", AdminController.getStats);

// get pending approval users
adminRouter.get("/approvals/pending", AdminController.getPendingUsers);

// update user role
adminRouter.post("/users/bulk/role", AdminController.updateUserRoles);
adminRouter.post("/users/bulk/delete", requireInstanceRole("ADMIN"), AdminController.deleteUsers);
adminRouter.post("/users/:userGuid/role", AdminController.updateUserRole);
adminRouter.delete("/users/:userGuid", requireInstanceRole("ADMIN"), AdminController.deleteUser);

// clear someone's profile customisation (names, pictures, CSS); admins and moderators
adminRouter.post("/users/:userGuid/profile/reset", AdminController.resetUserProfile);

// instance-wide IP bans; addresses are personal data, so admins only
adminRouter.get("/ip-bans", requireInstanceRole("ADMIN"), AdminController.listIpBans);
adminRouter.post("/ip-bans", requireInstanceRole("ADMIN"), AdminController.createIpBan);
adminRouter.delete("/ip-bans/:banId", requireInstanceRole("ADMIN"), AdminController.deleteIpBan);
adminRouter.get("/users/:userGuid/ips", requireInstanceRole("ADMIN"), AdminController.getUserIpAddresses);
