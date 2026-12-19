import express from "express";
import { authorizeJwt, requireUserSession } from "../../middleware/authorize";
import { ensureRateLimit } from "../../middleware/rateLimit";
import { resolveUserGuid } from "../../middleware/userGuid";
import VaultController from "../../controllers/vault";

export const vaultRouter = express.Router();
vaultRouter.use(authorizeJwt(), requireUserSession());
vaultRouter.param("userGuid", resolveUserGuid);
vaultRouter.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
vaultRouter.get("/keys/:userGuid", ensureRateLimit({ type: "read" }), VaultController.publicKeys);
vaultRouter.get("/", ensureRateLimit({ type: "read" }), VaultController.get);
vaultRouter.post("/", ensureRateLimit({ type: "write" }), VaultController.create);
vaultRouter.put("/", ensureRateLimit({ type: "write" }), VaultController.update);
vaultRouter.delete("/", ensureRateLimit({ type: "write" }), VaultController.delete);
