import { IMedia, MediaType } from "@refract-chat/sdk";

export const ATTACHMENT_PLAYBACK_EXTENSION = "playback.mp4";

type MediaLike = {
  mediaType?: string | null;
  guid?: string | null;
  storageUrl?: string | null;
  fileName?: string | null;
  extension?: string | null;
  mediaSize?: number | null;
  createdAt?: string | null;
};

function toPlainMedia(media: any): MediaLike {
  return media?.toJSON ? media.toJSON() : media;
}

export function getMediaApiUrl(media: any): string {
  const mediaObj = toPlainMedia(media);
  if (!mediaObj?.mediaType || !mediaObj.guid) {
    throw new Error("Invalid media object");
  }

  return `/api/v1/media/${mediaObj.mediaType}/${mediaObj.guid}`;
}

export function getMediaPublicUrl(media: any): string {
  const mediaObj = toPlainMedia(media);

  // Storage is private. Public avatars and protected attachments both use the API.
  return getMediaApiUrl(mediaObj);
}

export function transformMediaObject(media: any): IMedia | null {
  if (!media) return null;

  const mediaObj = toPlainMedia(media);

  const url = getMediaPublicUrl(mediaObj);
  return {
    guid: mediaObj.guid!,
    url,
    filename: mediaObj.fileName ?? null,
    extension: mediaObj.extension ?? null,
    size: mediaObj.mediaSize ?? null,
    createdAt: mediaObj.createdAt ?? null,
    ...(hasVideoPoster(mediaObj) ? { posterUrl: `${url}/poster` } : {}),
  };
}

/** video profile pictures and banners are stored with a still frame beside them */
export function hasVideoPoster(media: MediaLike): boolean {
  return (
    (media.mediaType === MediaType.USER_ICON || media.mediaType === MediaType.USER_BANNER) && media.extension === "webm"
  );
}
