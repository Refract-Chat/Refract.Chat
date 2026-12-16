import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";

import GifController from "../../controllers/gif";

// GIF search keeps the provider's API key on the server.
export const gifRouter = express.Router();

gifRouter.use(authorizeJwt());

gifRouter.get("/search", ensureRateLimit({ type: "read" }), GifController.search);

// what the picker shows before anything is typed
gifRouter.get("/trending", ensureRateLimit({ type: "read" }), GifController.trending);
