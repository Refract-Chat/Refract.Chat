import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { resolveUserGuid } from "../../middleware/userGuid";

import FriendshipController from "../../controllers/friendship";

export const friendsRouter = express.Router();

friendsRouter.use(authorizeJwt());
friendsRouter.param("userGuid", resolveUserGuid);

// get all friends (accepted friendships)
friendsRouter.get("/", ensureRateLimit({ type: "read" }), FriendshipController.getFriends);

// get incoming friend requests (pending)
friendsRouter.get("/requests/incoming", ensureRateLimit({ type: "read" }), FriendshipController.getIncomingRequests);

// get outgoing friend requests (pending)
friendsRouter.get("/requests/outgoing", ensureRateLimit({ type: "read" }), FriendshipController.getOutgoingRequests);

// get blocked users
friendsRouter.get("/blocked", ensureRateLimit({ type: "read" }), FriendshipController.getBlockedUsers);

// send a friend request, body `recipientGuid`
friendsRouter.post("/request", ensureRateLimit({ type: "write" }), FriendshipController.sendFriendRequest);

// accept a friend request
friendsRouter.patch(
  "/:friendshipId/accept",
  ensureRateLimit({ type: "write" }),
  FriendshipController.acceptFriendRequest,
);

// reject a friend request
friendsRouter.patch(
  "/:friendshipId/reject",
  ensureRateLimit({ type: "write" }),
  FriendshipController.rejectFriendRequest,
);

// remove friend / cancel request
friendsRouter.delete("/:friendshipId", ensureRateLimit({ type: "write" }), FriendshipController.removeFriendship);

// block a user, body `blockedGuid`
friendsRouter.post("/block", ensureRateLimit({ type: "write" }), FriendshipController.blockUser);

// unblock a user
friendsRouter.delete("/blocked/:userGuid", ensureRateLimit({ type: "write" }), FriendshipController.unblockUser);
