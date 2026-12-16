import {
  api,
  ICropRect,
  IMedia,
  IMediaType,
  IUploadMediaResponse,
  type IUploadLimits,
  MediaType,
  PROFILE_VIDEO_EXTENSIONS,
  SOUNDBOARD_AUDIO_EXTENSIONS,
} from "@refract-chat/sdk";

import { resolveServerUrl } from "./storage";
import { FALLBACK_UPLOAD_LIMITS, getFileExtension, uploadFileSizeError } from "./attachments";

const ABSOLUTE_URL_REGEX = /^[a-z][a-z0-9+.-]*:/i;

export function getAssetUrl(mediaObject: IMedia | null): string | null {
  const rawUrl = mediaObject?.url;
  if (!rawUrl) return null;

  const normalizedPath = rawUrl.trim();
  if (!normalizedPath) return null;

  if (
    ABSOLUTE_URL_REGEX.test(normalizedPath) ||
    normalizedPath.startsWith("//") ||
    normalizedPath.startsWith("data:") ||
    normalizedPath.startsWith("blob:")
  ) {
    return normalizedPath;
  }

  const baseUrl = resolveServerUrl().replace(/\/$/, "");
  if (normalizedPath.startsWith("/")) {
    return baseUrl ? `${baseUrl}${normalizedPath}` : normalizedPath;
  }

  const relativePath = normalizedPath.startsWith("/") ? normalizedPath : `/${normalizedPath}`;

  return baseUrl ? `${baseUrl}${relativePath}` : relativePath;
}

/** a WebM profile picture or banner, which plays rather than shows */
export function isVideoMedia(mediaObject: IMedia | null | undefined): boolean {
  return mediaObject?.extension?.toLowerCase() === "webm";
}

/**
 * A still of the picture: a video's poster frame, or the picture itself. For
 * places that need an image, or should not move.
 */
export function getStillUrl(mediaObject: IMedia | null | undefined): string | null {
  if (!mediaObject) return null;
  if (isVideoMedia(mediaObject)) {
    return mediaObject.posterUrl ? getAssetUrl({ ...mediaObject, url: mediaObject.posterUrl }) : null;
  }
  return getAssetUrl(mediaObject);
}

/** profile media that may be sent as WebM video, where the instance allows it */
const VIDEO_PROFILE_TYPES: IMediaType[] = [MediaType.USER_ICON, MediaType.USER_BANNER];

/**
 * `crop` frames a profile picture, banner, background or badge; the server
 * cuts it. `signal` abandons an upload whose form has been closed.
 */
export async function uploadMediaFile(
  mediaType: IMediaType,
  file: File,
  limits: IUploadLimits = FALLBACK_UPLOAD_LIMITS,
  options: { crop?: ICropRect; signal?: AbortSignal } = {},
): Promise<IUploadMediaResponse> {
  const sizeError = uploadFileSizeError(file, limits);
  if (sizeError) throw { code: "invalid_parameters", message: sizeError };
  const extension = getFileExtension(file.name);
  const allowed =
    mediaType === MediaType.MESSAGE_ATTACHMENT
      ? limits.attachmentExtensions
      : mediaType === MediaType.SOUNDBOARD_SOUND
        ? (limits.soundboard?.audioExtensions ?? SOUNDBOARD_AUDIO_EXTENSIONS)
        : VIDEO_PROFILE_TYPES.includes(mediaType)
          ? [...limits.imageExtensions, ...PROFILE_VIDEO_EXTENSIONS]
          : limits.imageExtensions;
  if (!extension || !allowed.includes(extension))
    throw {
      code: "invalid_parameters",
      message: `${file.name || "This file"} has an unsupported file type. Allowed types: ${allowed.join(", ")}.`,
    };
  return api.media.uploadMediaFile({
    mediaType,
    file,
    filename: file.name,
    crop: options.crop,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}
