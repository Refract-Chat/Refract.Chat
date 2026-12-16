import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import UserPeerSettingController from "../../controllers/userPeerSetting";

export const peerRouter = express.Router();

peerRouter.use(authorizeJwt());

// every per-user setting the current user holds
peerRouter.get("/", ensureRateLimit({ type: "read" }), UserPeerSettingController.list);

// change some of the settings held about one peer
peerRouter.patch("/:peerId", ensureRateLimit({ type: "write" }), UserPeerSettingController.update);

// restore every setting about a peer to its default
peerRouter.delete("/:peerId", ensureRateLimit({ type: "write" }), UserPeerSettingController.clear);
