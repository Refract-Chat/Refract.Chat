import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";

import UserController from "../../controllers/user";

export const userRouter = express.Router();

userRouter.use(authorizeJwt());
userRouter.param("userGuid", resolveUserGuid);

// get current user info
userRouter.get("/", ensureRateLimit({ type: "read" }), UserController.getCurrentUser);

// search for users by username
userRouter.get("/search", ensureRateLimit({ type: "read" }), UserController.searchUsers);

// Cosmetic easter egg: no payment information or application text is accepted.
userRouter.post("/turbo", ensureRateLimit({ type: "write" }), UserController.unlockTurbo);
userRouter.delete("/turbo", ensureRateLimit({ type: "write" }), UserController.disableTurbo);

// the current user's badges, hidden ones included
userRouter.get("/badges", ensureRateLimit({ type: "read" }), UserController.listOwnBadges);
userRouter.post("/badges/seen", ensureRateLimit({ type: "write" }), UserController.markBadgesSeen);
userRouter.patch("/badges/:badgeId", ensureRateLimit({ type: "write" }), UserController.setBadgeHidden);

// someone's whole profile, with the servers and friends you have in common
userRouter.get("/:userGuid/profile", ensureRateLimit({ type: "read" }), UserController.getFullProfile);

// update current user profile
userRouter.patch("/", ensureRateLimit({ type: "write" }), UserController.updateUserProfile);

// delete current user account; the body's password is guessable, so it shares login's limit
userRouter.delete("/", ensureRateLimit({ type: "auth" }), UserController.deleteUserAccount);

// update current user status
userRouter.put("/status", ensureRateLimit({ type: "write" }), UserController.updateUserStatus);

// update current user preferences
userRouter.patch("/preferences", ensureRateLimit({ type: "write" }), UserController.updateUserPreferences);
