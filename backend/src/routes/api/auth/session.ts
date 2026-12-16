import express from "express";

import { ensureRateLimit } from "../../../middleware/rateLimit";
import { authorizeJwt, requireUserSession } from "../../../middleware/authorize";
import SessionController from "../../../controllers/auth/session";

export const sessionRouter = express.Router();

// end a sign-in. Takes the refresh token rather than a session, so a client
// whose session already ran out can still sign out properly
sessionRouter.post("/logout", ensureRateLimit({ type: "auth" }), SessionController.postLogout);

// the account's sign-in list, and ending other sign-ins from it
sessionRouter.get(
  "/sign-ins",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "read" }),
  SessionController.getSignIns,
);
sessionRouter.delete(
  "/sign-ins",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "write" }),
  SessionController.revokeOtherSignIns,
);
sessionRouter.delete(
  "/sign-ins/:id",
  authorizeJwt(),
  requireUserSession(),
  ensureRateLimit({ type: "write" }),
  SessionController.revokeSignIn,
);
