import { RESTClient } from "../client.js";
import { isGuidOfType } from "../guid.js";
import { normalizeImageRotation } from "../imageRotation.js";
import { ICropRect, IMediaType, IUploadMediaResponse } from "../types/index.js";
import { binaryUploadBody, BINARY_UPLOAD_CONTENT_TYPE } from "../upload.js";

/** A crop as the upload's query carries it: "x,y,width,height", then the rotation when there is one. */
export function serializeCrop(crop: ICropRect): string {
  const rotation = normalizeImageRotation(crop.rotation);
  return [...[crop.x, crop.y, crop.width, crop.height].map(Math.round), ...(rotation ? [rotation] : [])].join(",");
}

export class MediaEndpoint {
  constructor(private client: RESTClient) {}

  /** fetch private bytes with the current session, never put credentials in a url. */
  async downloadAttachment(url: string, signal?: AbortSignal): Promise<Blob> {
    const match = /^\/api\/v1\/media\/message_attachment\/([^/?#\s]+)$/.exec(url);
    if (!match || match[0] !== url || !isGuidOfType(match[1], "media")) throw new Error("Invalid attachment URL");
    return this.client.get<Blob>(`/media/message_attachment/${match[1]}`, { responseType: "blob", signal });
  }

  async uploadMedia(params: {
    mediaType: IMediaType;
    fileBase64: string;
    filename: string;
  }): Promise<IUploadMediaResponse> {
    return this.client.post<IUploadMediaResponse>("/media/pending", {
      mediaType: params.mediaType,
      file: params.fileBase64,
      filename: params.filename,
    });
  }

  /**
   * Upload bytes directly so large files never increase the JSON request limit.
   *
   * `crop` keeps only that part of a profile picture, banner, background or
   * badge picture, turned first if it has a rotation; the server crops it, so
   * animations survive. `signal` abandons an upload nobody is waiting for.
   */
  async uploadMediaFile(params: {
    mediaType: IMediaType;
    file: Blob;
    filename: string;
    crop?: ICropRect;
    /** Required for bot attachments; binds the upload to an allowed channel. */
    channelId?: number;
    signal?: AbortSignal;
  }): Promise<IUploadMediaResponse> {
    const { crop } = params;
    return this.client.post<IUploadMediaResponse>("/media/pending", binaryUploadBody(params.file), {
      headers: { "Content-Type": BINARY_UPLOAD_CONTENT_TYPE },
      ...(params.signal ? { signal: params.signal } : {}),
      // axios only passes a Blob through when it recognises one, and React
      // Native's Blob has no toStringTag, so it would be JSON-encoded instead:
      // the server would store a few bytes of `{"_data":...}` as the file.
      // Every platform's own request layer takes the Blob as it is.
      transformRequest: [(data) => data],
      params: {
        mediaType: params.mediaType,
        filename: params.filename,
        mimeType: params.file.type,
        ...(params.channelId !== undefined ? { channelId: params.channelId } : {}),
        ...(crop ? { crop: serializeCrop(crop) } : {}),
      },
    });
  }
}
