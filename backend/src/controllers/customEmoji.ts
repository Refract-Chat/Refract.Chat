import {
  ICustomEmojiResponse,
  IEmojiImportResponse,
  IEmojiPackResponse,
  IListCustomEmojiResponse,
  MediaType,
  MIN_CUSTOM_EMOJI_NAME_LENGTH,
  MAX_CUSTOM_EMOJI_NAME_LENGTH,
} from "@refract-chat/sdk";

import ConfigLibrary from "../lib/config";
import CustomEmojiService from "../services/customEmoji";
import EmojiPackService, { derivePackName } from "../services/emojiPack";
import EmojiPackImportService, { EmojiPackNotFoundError } from "../services/emojiPackImport";
import MediaService from "../services/media";
import InstanceSettingsService from "../services/instanceSettings";

import { sendError, sendSuccess } from "../lib/responseHelper";

/** accepts a bare base64 string or a `data:<mime>;base64,` url */
function decodeBase64(value: unknown): Buffer | null {
  if (typeof value !== "string") return null;

  let data = value.trim();
  if (data.startsWith("data:")) {
    const match = data.match(/^data:[^;,]*;base64,(.*)$/s);
    if (!match) return null;
    data = match[1].trim();
  }

  if (data.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;

  const buffer = Buffer.from(data, "base64");
  return buffer.length > 0 ? buffer : null;
}

export default class CustomEmojiController {
  // list every emoji the caller can use
  // every pack the caller can use, each with its emoji
  static listEmojis = async (request, response, next) => {
    try {
      const packs = await EmojiPackService.listVisible();
      return sendSuccess<IListCustomEmojiResponse>(response, { packs });
    } catch (error) {
      next(error);
    }
  };

  static renamePack = async (request, response, next) => {
    try {
      const packId = Number.parseInt(request.params.packId, 10);
      const { name } = request.body ?? {};

      if (!Number.isInteger(packId) || packId <= 0) {
        return sendError(response, "invalid_parameters", "invalid pack id");
      }

      if (typeof name !== "string" || name.trim().length === 0) {
        return sendError(response, "invalid_parameters", "pack name is required");
      }

      const pack = await EmojiPackService.rename(packId, name);
      if (!pack) {
        return sendError(response, "not_found", "pack not found", 404);
      }

      return sendSuccess<IEmojiPackResponse>(response, { pack });
    } catch (error) {
      if (error instanceof Error && error.message === "Pack name already in use") {
        return sendError(response, "invalid_parameters", error.message);
      }
      next(error);
    }
  };

  // deleting a pack deletes its emoji, their reactions and their image files
  static deletePack = async (request, response, next) => {
    try {
      const packId = Number.parseInt(request.params.packId, 10);
      if (!Number.isInteger(packId) || packId <= 0) {
        return sendError(response, "invalid_parameters", "invalid pack id");
      }

      const removed = await EmojiPackService.remove(packId);
      if (!removed) {
        return sendError(response, "not_found", "pack not found", 404);
      }

      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  // a pack's images as a zip that imports straight back to the same emoji
  static exportPack = async (request, response, next) => {
    try {
      const packId = Number.parseInt(request.params.packId, 10);
      if (!Number.isInteger(packId) || packId <= 0) {
        return sendError(response, "invalid_parameters", "invalid pack id");
      }

      const exported = await EmojiPackImportService.exportArchive(packId);
      if (!exported) {
        return sendError(response, "not_found", "pack not found", 404);
      }

      // named after the pack, so importing the file back calls the pack the same
      const filename = `${exported.name}.zip`;
      response.setHeader("Content-Type", "application/zip");
      response.setHeader("Content-Length", exported.archive.length);
      response.setHeader(
        "Content-Disposition",
        `attachment; filename="emoji-pack.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      return response.end(exported.archive);
    } catch (error) {
      next(error);
    }
  };

  /**
   * Register an uploaded image as a custom emoji.
   *
   * The image goes through the normal media upload first, so extension and size
   * rules are enforced in one place; this only claims an existing pending upload.
   */
  static createEmoji = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const { name, mediaId: mediaIdParam } = request.body ?? {};

      if (!CustomEmojiService.isValidName(name)) {
        return sendError(
          response,
          "invalid_parameters",
          `emoji name must be ${MIN_CUSTOM_EMOJI_NAME_LENGTH}-${MAX_CUSTOM_EMOJI_NAME_LENGTH} characters of letters, numbers, hyphens or underscores`,
        );
      }

      const mediaId = Number.parseInt(String(mediaIdParam), 10);
      if (!Number.isInteger(mediaId) || mediaId <= 0) {
        return sendError(response, "invalid_parameters", "invalid mediaId");
      }

      // must be an unclaimed emoji upload belonging to the caller
      const owned = await MediaService.getOwnedMediaByIds([mediaId], userId, MediaType.CUSTOM_EMOJI, "pending");
      if (owned.length !== 1) {
        return sendError(response, "invalid_parameters", "invalid mediaId");
      }

      // the client lists emoji by pack, so an emoji outside one would never show
      const pack = await EmojiPackService.findOrCreateByName({ name: "Imported", createdBy: userId });
      const emoji = await CustomEmojiService.create({ name, mediaId, createdBy: userId, packId: pack.id });
      return sendSuccess<ICustomEmojiResponse>(response, { emoji });
    } catch (error) {
      if (error instanceof Error && error.message === "Emoji name already in use") {
        return sendError(response, "invalid_parameters", error.message);
      }
      next(error);
    }
  };

  /**
   * Bulk add emoji, from either a zip archive or a set of images.
   *
   * Everything is handled in memory: the archive itself is never written to
   * disk, and only each entry's basename is used, so a crafted entry path
   * cannot escape anywhere.
   */
  static importEmojis = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const binary = Buffer.isBuffer(request.body);
      const {
        archiveBase64,
        files,
        packName: requestedPackName,
        packId: requestedPackId,
        filename,
      } = binary ? request.query : (request.body ?? {});
      const isArchive = binary ? request.query.kind === "archive" : !!archiveBase64;

      if (!binary && !archiveBase64 && !Array.isArray(files)) {
        return sendError(response, "invalid_parameters", "provide either archiveBase64 or files");
      }

      // adding to an existing pack names it outright, so a pack deleted meanwhile
      // is refused rather than quietly created again under its old name
      let packId: number | undefined;
      if (requestedPackId !== undefined && requestedPackId !== null) {
        packId = Number(requestedPackId);
        if (!Number.isSafeInteger(packId) || packId <= 0) {
          return sendError(response, "invalid_parameters", "invalid pack id");
        }
        if (!(await EmojiPackService.findInScope(packId))) {
          return sendError(response, "not_found", new EmojiPackNotFoundError().message, 404);
        }
      }

      let collected;

      if (isArchive) {
        const buffer = binary ? (request.body as Buffer) : decodeBase64(archiveBase64);
        if (!buffer) {
          return sendError(response, "invalid_parameters", "archive is not valid base64");
        }

        const maximumBytes = Math.min(
          ConfigLibrary.getUploadConfig().emoji.maxArchiveBytes,
          await InstanceSettingsService.getMaxFileSizeBytes(),
        );
        if (buffer.length > maximumBytes) {
          return sendError(
            response,
            "invalid_parameters",
            `The archive exceeds the ${Math.round(maximumBytes / (1024 * 1024))} MiB limit.`,
            413,
          );
        }

        try {
          collected = EmojiPackImportService.collectFromArchiveBuffer(buffer);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "could not read archive";
          return sendError(response, "invalid_parameters", reason);
        }
      } else {
        const uploadedFiles = binary ? [{ filename, buffer: request.body as Buffer }] : files;
        if (uploadedFiles.length === 0) {
          return sendError(response, "invalid_parameters", "no files provided");
        }

        if (uploadedFiles.length > ConfigLibrary.getUploadConfig().emoji.maxFilesPerImport) {
          return sendError(
            response,
            "invalid_parameters",
            `at most ${ConfigLibrary.getUploadConfig().emoji.maxFilesPerImport} files per upload`,
          );
        }

        const decoded: { filename: string; buffer: Buffer }[] = [];
        for (const file of uploadedFiles) {
          const filename = typeof file?.filename === "string" ? file.filename : "";
          const buffer = binary ? file.buffer : decodeBase64(file?.fileBase64);

          if (!filename || !buffer) {
            return sendError(response, "invalid_parameters", "each file needs a filename and base64 contents");
          }

          decoded.push({ filename, buffer });
        }

        collected = EmojiPackImportService.collectFromFiles(decoded);
      }

      // an explicit name wins, otherwise the pack is named after the archive
      const packName =
        typeof requestedPackName === "string" && requestedPackName.trim().length > 0
          ? requestedPackName.trim()
          : isArchive && typeof filename === "string" && filename.length > 0
            ? derivePackName(filename)
            : "Imported";

      const result = await EmojiPackImportService.importCandidates({
        candidates: collected.candidates,
        invalid: collected.invalid,
        createdBy: userId,
        packName,
        packId,
      });

      // hand back the full list so the caller does not need a second request
      const packs = await EmojiPackService.listVisible();

      return sendSuccess<IEmojiImportResponse>(response, {
        imported: result.imported,
        skippedExisting: result.skippedExisting,
        skippedInvalid: result.skippedInvalid,
        packName: result.packName,
        packs,
      });
    } catch (error) {
      if (error instanceof EmojiPackNotFoundError) return sendError(response, "not_found", error.message, 404);
      next(error);
    }
  };

  static renameEmoji = async (request, response, next) => {
    try {
      const emojiId = Number.parseInt(request.params.emojiId, 10);
      const { name } = request.body ?? {};

      if (!Number.isInteger(emojiId) || emojiId <= 0) {
        return sendError(response, "invalid_parameters", "invalid emoji id");
      }

      if (!CustomEmojiService.isValidName(name)) {
        return sendError(
          response,
          "invalid_parameters",
          `emoji name must be ${MIN_CUSTOM_EMOJI_NAME_LENGTH}-${MAX_CUSTOM_EMOJI_NAME_LENGTH} characters of letters, numbers, hyphens or underscores`,
        );
      }

      const emoji = await CustomEmojiService.rename(emojiId, name);
      if (!emoji) {
        return sendError(response, "not_found", "emoji not found", 404);
      }

      return sendSuccess<ICustomEmojiResponse>(response, { emoji });
    } catch (error) {
      if (error instanceof Error && error.message === "Emoji name already in use") {
        return sendError(response, "invalid_parameters", error.message);
      }
      next(error);
    }
  };

  static deleteEmoji = async (request, response, next) => {
    try {
      const emojiId = Number.parseInt(request.params.emojiId, 10);
      if (!Number.isInteger(emojiId) || emojiId <= 0) {
        return sendError(response, "invalid_parameters", "invalid emoji id");
      }

      const removed = await CustomEmojiService.remove(emojiId);
      if (!removed) {
        return sendError(response, "not_found", "emoji not found", 404);
      }

      // its reactions and image file go with it; messages that referenced the
      // emoji by `:name:` simply stop resolving and render as plain text
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };
}
