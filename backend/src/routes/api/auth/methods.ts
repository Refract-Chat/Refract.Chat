import express from "express";

import { ensureRateLimit } from "../../../middleware/rateLimit";
import { authorizeJwt, requireUserSession } from "../../../middleware/authorize";
import AuthMethodController from "../../../controllers/auth/methods";

export const methodsRouter = express.Router();

// removing a sign-in method checks the current password, so it takes the `auth` limit
methodsRouter.post(
  "/:id/remove",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "auth" }),
  AuthMethodController.remove,
);
