import MediaService from "../services/media";
import ProfileImageService, { parseCrop } from "../services/profileImage";
import { isBannerType } from "../services/bannerCrop";
import ProfileVideoService, { PROFILE_VIDEO_POSTER_EXTENSION } from "../services/profileVideo";
import FederationMedia, { RemoteMediaUnavailable } from "../federation/media";
import mime from "mime-types";
import AttachmentVideoService, { VideoPlaybackUnavailable } from "../services/attachmentVideo";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { IUploadMediaResponse, MediaType } from "@refract-chat/sdk";

type ParsedUploadFile = {
  buffer: Buffer;
  mimeType: string | null;
  isDataUrl: boolean;
};

function decodeBase64File(file: string): ParsedUploadFile | null {
  let fileData = file.trim();
  let mimeType: string | null = null;
  let isDataUrl = false;

  if (fileData.startsWith("data:")) {
    const match = fileData.match(/^data:([^;,]+);base64,(.*)$/s);
    if (!match) return null;

    isDataUrl = true;
    mimeType = match[1].toLowerCase();
    fileData = match[2].trim();
  }

  if (fileData.length === 0 || fileData.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(fileData)) {
    return null;
  }

  const buffer = Buffer.from(fileData, "base64");
  if (buffer.length === 0) return null;

  return {
    buffer,
    mimeType,
    isDataUrl,
  };
}

function isImageDataUrl(parsedFile: ParsedUploadFile): boolean {
  return parsedFile.isDataUrl && typeof parsedFile.mimeType === "string" && parsedFile.mimeType.startsWith("image/");
}

export default class MediaController {
  static async getMedia(request, response, next) {
    const { type, guid } = request.params;
    // a video profile picture's still frame, stored beside it
    const poster = request.params.variant === "poster";
    const playback = request.params.variant === "playback";

    try {
      const mediaData = await MediaService.getByGuid(guid);

      if (!mediaData) return sendError(response, "not_found", "That file is no longer available.", 404);

      if (
        mediaData.mediaType !== type ||
        (poster && !MediaService.hasPoster(mediaData)) ||
        (playback && (type !== MediaType.MESSAGE_ATTACHMENT || mediaData.extension !== "webm"))
      ) {
        return sendError(response, "not_found", undefined, 404);
      }
      const extension: string = poster ? PROFILE_VIDEO_POSTER_EXTENSION : mediaData.extension;

      // only allow reading linked media
      if (mediaData.status !== "linked") {
        return sendError(response, "not_found", undefined, 404);
      }

      const isAttachment = mediaData.mediaType === MediaType.MESSAGE_ATTACHMENT;
      if (
        isAttachment &&
        (!request.auth || !(await MediaService.canReadAttachment(mediaData.id, request.auth.userId)))
      ) {
        return sendError(
          response,
          "not_found",
          "That attachment is unavailable or you no longer have access to its conversation.",
          404,
        );
      }

      // another instance holds it: fetched from there the first time anyone here opens it
      if (mediaData.instanceId) {
        try {
          await FederationMedia.ensureCached(mediaData);
        } catch (error) {
          if (!(error instanceof RemoteMediaUnavailable)) throw error;
          return sendError(
            response,
            "federation_instance_unreachable",
            "That file is kept by another instance, and couldn't be fetched from it right now.",
            502,
          );
        }
        void FederationMedia.opened(mediaData).catch(() => undefined);
      }

      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");

      const { stream: fileStream, size: fileSize } = playback
        ? await AttachmentVideoService.open(mediaData)
        : await MediaService.openStream(mediaData, extension);

      // Active formats (HTML/SVG etc.) must never execute in the application origin.
      // Images, audio and video are passive, and keep their type so they can be played.
      const passive = /^(png|jpe?g|gif|webp|avif|mp4|webm|mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(mediaData.extension);
      const mimeType = playback
        ? "video/mp4"
        : poster
          ? "image/webp"
          : !isAttachment || passive
            ? mime.lookup(mediaData.extension) || "application/octet-stream"
            : "application/octet-stream";

      response.setHeader("Content-Type", mimeType);
      if (fileSize !== undefined) response.setHeader("Content-Length", fileSize);
      if (isAttachment)
        response.setHeader(
          "Content-Disposition",
          `attachment; filename*=UTF-8''${encodeURIComponent(playback ? (mediaData.fileName || "video.webm").replace(/\.webm$/i, ".mp4") : mediaData.fileName || "attachment")}`,
        );

      fileStream.on("error", () => {
        if (!response.headersSent) {
          response.setHeader("Cache-Control", "private, no-store");
          response.removeHeader("Content-Length");
          sendError(response, "internal_server_error", "The file could not be read. Please try again.", 500);
        } else {
          response.destroy();
        }
      });

      response.on("close", () => fileStream.destroy());
      if (!isAttachment) {
        // Public media gets a new GUID when replaced. Reuse it in the browser
        // across picker openings and message renders, with a short lifetime
        // for removed files. Private attachments and errors stay uncached.
        response.setHeader("Cache-Control", "private, max-age=300");
        response.removeHeader("Pragma");
        response.removeHeader("Expires");
      }
      fileStream.pipe(response);
    } catch (error: any) {
      if (error instanceof VideoPlaybackUnavailable)
        return sendError(response, "internal_server_error", error.message, 503);
      if (error?.code === "ENOENT" || error?.name === "NoSuchKey")
        return sendError(response, "not_found", "That file is no longer available.", 404);
      next(error);
    }
  }

  static async uploadPending(request, response, next) {
    try {
      const userId = request.auth.userId;
      const binaryUpload = Buffer.isBuffer(request.body);
      const { mediaType, file, filename, mimeType } = binaryUpload ? request.query : (request.body ?? {});

      if (!mediaType || typeof mediaType !== "string" || !MediaService.isValidMediaType(mediaType)) {
        return sendError(response, "invalid_parameters", "invalid mediaType");
      }

      if (!binaryUpload && (!file || typeof file !== "string")) {
        return sendError(response, "invalid_parameters", "file is required");
      }

      if (!filename || typeof filename !== "string" || filename.trim().length === 0) {
        return sendError(response, "invalid_parameters", "filename is required");
      }

      const extension = MediaService.getFileExtension(filename);
      if (!extension || !MediaService.getAllowedExtensions(mediaType).includes(extension)) {
        return sendError(response, "invalid_parameters", "invalid file extension");
      }

      if (binaryUpload && mimeType !== undefined && typeof mimeType !== "string")
        return sendError(response, "invalid_parameters", "Choose a valid file MIME type.");
      const parsedFile: ParsedUploadFile | null = binaryUpload
        ? {
            buffer: request.body,
            mimeType: mimeType || mime.lookup(filename) || "application/octet-stream",
            isDataUrl: false,
          }
        : decodeBase64File(file);
      if (!parsedFile || parsedFile.buffer.length === 0) {
        return sendError(response, "invalid_parameters", "invalid file data");
      }

      // profile pictures and banners may also be WebM video; the content decides later
      const videoAllowed = ProfileVideoService.isVideoProfileType(mediaType);
      const isVideo = (type: string | null | undefined) => videoAllowed && type === "video/webm";
      if (
        MediaService.isImageMediaType(mediaType) &&
        (binaryUpload
          ? !parsedFile.mimeType?.startsWith("image/") && !isVideo(parsedFile.mimeType)
          : !isImageDataUrl(parsedFile) && !(parsedFile.isDataUrl && isVideo(parsedFile.mimeType)))
      ) {
        return sendError(
          response,
          "invalid_parameters",
          binaryUpload ? "Choose an image file for this upload." : "image uploads must use an image data url",
        );
      }

      // where to crop a profile picture, as "x,y,width,height" in its pixels, then how far it was turned
      const cropValue = binaryUpload ? request.query.crop : request.body?.crop;
      let crop: ReturnType<typeof parseCrop> = null;
      if (cropValue !== undefined) {
        if (!ProfileImageService.isProfileImageType(mediaType)) {
          return sendError(
            response,
            "invalid_parameters",
            "Only profile and server pictures, banners and badges can be cropped.",
          );
        }
        crop = parseCrop(cropValue, isBannerType(mediaType));
        if (!crop) {
          return sendError(
            response,
            "invalid_parameters",
            "Give the crop as x,y,width,height in whole pixels, with the rotation in degrees after it if there is one.",
          );
        }
      }

      const media = await MediaService.createPendingMedia(userId, mediaType, parsedFile.buffer, filename.trim(), {
        crop,
        botChannelId: request.auth.type === "BOT" ? Number(request.query.channelId) : undefined,
      });

      return sendSuccess<IUploadMediaResponse>(response, {
        media: {
          id: media.id,
          guid: media.guid,
          url: MediaService.getApiUrl(media),
        },
      });
    } catch (error) {
      next(error);
    }
  }
}
