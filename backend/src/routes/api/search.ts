import express from "express";

import { ensureChatRateLimit } from "../../middleware/chatRateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import SearchController from "../../controllers/search";

// search across everything the user can read; one channel's search is on the message router
export const searchRouter = express.Router();

searchRouter.use(authorizeJwt());

// scoped to the user's viewable channels and direct messages by the service, not by middleware
searchRouter.get("/messages", ensureChatRateLimit("messageActions"), SearchController.messages);
