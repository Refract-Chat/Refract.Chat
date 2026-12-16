import express, { RequestHandler } from "express";
import ConfigLibrary from "../../lib/config";

import { ensureRateLimit } from "../../middleware/rateLimit";
import { authorizeJwt } from "../../middleware/authorize";
import { requireInstanceRole } from "../../middleware/permission";
import { parseFileUpload } from "../../middleware/requestLimits";
import { sendError } from "../../lib/responseHelper";
import { MAX_EMOJI_PACK_NAME_LENGTH } from "@refract-chat/sdk";

import CustomEmojiController from "../../controllers/customEmoji";

export const emojiRouter = express.Router();
const archiveImportLimit = ensureRateLimit({ type: "write" });
let imageImportMaximum: number;
let imageImportLimiter: RequestHandler;
const imageImportLimit: RequestHandler = (request, response, next) => {
  const max = ConfigLibrary.getUploadConfig().emoji.maxFilesPerImport;
  if (imageImportMaximum !== max) {
    imageImportLimiter = ensureRateLimit({ type: "write", max, identifier: "emoji-image-import" });
    imageImportMaximum = max;
  }
  return imageImportLimiter(request, response, next);
};

emojiRouter.use(authorizeJwt());

// any authenticated user can see the emoji available to them
emojiRouter.get("/", ensureRateLimit({ type: "read" }), CustomEmojiController.listEmojis);

// management is instance-wide today, so it is gated on instance role. when
// emoji become server scoped this becomes a manage_emojis server permission
// check on the owning server instead.
emojiRouter.post(
  "/",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.createEmoji,
);

// bulk add from a zip archive or a batch of images
emojiRouter.post(
  "/import",
  requireInstanceRole("ADMIN", "MOD"),
  // Loose images arrive individually; allow one configured batch per rate window.
  (request, response, next) =>
    (request.is("application/octet-stream") && request.query.kind === "image" ? imageImportLimit : archiveImportLimit)(
      request,
      response,
      next,
    ),
  (request, response, next) => {
    if (!request.is("application/octet-stream")) return next();
    const { kind, filename, packName, packId } = request.query;
    if (kind !== "archive" && kind !== "image")
      return sendError(response, "invalid_parameters", "Choose an emoji archive or image upload.");
    if (typeof filename !== "string" || !filename.trim() || filename.length > 255)
      return sendError(response, "invalid_parameters", "Provide a filename of at most 255 characters.");
    if (packName !== undefined && (typeof packName !== "string" || packName.trim().length > MAX_EMOJI_PACK_NAME_LENGTH))
      return sendError(
        response,
        "invalid_parameters",
        `Keep the pack name to ${MAX_EMOJI_PACK_NAME_LENGTH} characters or fewer.`,
      );
    if (packId !== undefined && (typeof packId !== "string" || !/^[1-9][0-9]{0,15}$/.test(packId)))
      return sendError(response, "invalid_parameters", "invalid pack id");
    const limits = ConfigLibrary.getUploadConfig().emoji;
    return parseFileUpload(kind === "archive" ? limits.maxArchiveBytes : limits.maxImageBytes)(request, response, next);
  },
  CustomEmojiController.importEmojis,
);

// pack management
emojiRouter.patch(
  "/pack/:packId",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.renamePack,
);

emojiRouter.delete(
  "/pack/:packId",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.deletePack,
);

// counted with writes: building the zip reads every image in the pack
emojiRouter.get(
  "/pack/:packId/export",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.exportPack,
);

emojiRouter.patch(
  "/:emojiId",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.renameEmoji,
);

emojiRouter.delete(
  "/:emojiId",
  ensureRateLimit({ type: "write" }),
  requireInstanceRole("ADMIN", "MOD"),
  CustomEmojiController.deleteEmoji,
);
