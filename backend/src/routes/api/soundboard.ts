import express from "express";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { requireServerMembership, serverPermissionsRequired } from "../../middleware/permission";

import { managed } from "../../federation/manage";
import SoundboardController from "../../controllers/soundboard";

export const soundboardRouter = express.Router({ mergeParams: true });

soundboardRouter.use(authorizeJwt());

// every member sees the sounds; playing them is gated in the voice grant
soundboardRouter.get(
  "/server/:serverId",
  ensureRateLimit({ type: "read" }),
  requireServerMembership(),
  SoundboardController.list,
);

soundboardRouter.post(
  "/server/:serverId/categories",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.category.create",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.createCategory,
  ),
);
soundboardRouter.put(
  "/server/:serverId/categories/order",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.category.order",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.reorderCategories,
  ),
);
soundboardRouter.patch(
  "/server/:serverId/categories/:categoryId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.category.update",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.updateCategory,
  ),
);
soundboardRouter.delete(
  "/server/:serverId/categories/:categoryId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.category.delete",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.removeCategory,
  ),
);

soundboardRouter.post(
  "/server/:serverId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.create",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.create,
  ),
);
soundboardRouter.patch(
  "/server/:serverId/:soundId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.update",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.update,
  ),
);
soundboardRouter.delete(
  "/server/:serverId/:soundId",
  ensureRateLimit({ type: "write" }),
  ...managed(
    "soundboard.delete",
    requireServerMembership(),
    serverPermissionsRequired(["manage_soundboard"]),
    SoundboardController.remove,
  ),
);
