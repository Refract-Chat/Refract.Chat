import { RESTClient } from "../client.js";
import { binaryUploadBody, BINARY_UPLOAD_CONTENT_TYPE } from "../upload.js";
import {
  ICustomEmojiResponse,
  IDeleteCustomEmojiResponse,
  IDeleteEmojiPackResponse,
  IEmojiImportResponse,
  IEmojiPackResponse,
  IListCustomEmojiResponse,
  IApiErrorResponse,
  IErrorCode,
  toApiErrorResponse,
} from "../types/index.js";

/** Completed uploads survive a later failure; consumers can render these results and retry safely. */
export class EmojiImportError extends Error implements IApiErrorResponse {
  readonly code: IErrorCode;

  constructor(
    error: unknown,
    public readonly partialResult: IEmojiImportResponse,
    public readonly failedFilename: string,
    public readonly remainingFiles: number,
  ) {
    const failure = toApiErrorResponse(error);
    super(
      `Upload stopped at ${failedFilename}. ${failure.message} ${remainingFiles} file(s) were not confirmed. Completed imports were kept; retrying skips existing emoji.`,
    );
    this.name = "EmojiImportError";
    this.code = failure.code;
  }
}

/**
 * Which pack an import lands in. `packId` adds to that existing pack, and is
 * refused if it has gone; otherwise `packName` (or for an archive, its
 * `filename`) names the pack, topping up one of that name if there is one.
 */
export type EmojiImportTarget = { filename?: string; packName?: string; packId?: number };

export class EmojiEndpoint {
  constructor(private client: RESTClient) {}

  /** every custom emoji the caller may use */
  async listEmojis(): Promise<IListCustomEmojiResponse> {
    return this.client.get<IListCustomEmojiResponse>(`/emoji`);
  }

  /**
   * Register an already-uploaded image as a custom emoji.
   * Upload it through the media endpoint first with mediaType `custom_emoji`.
   */
  async createEmoji(payload: { name: string; mediaId: number }): Promise<ICustomEmojiResponse> {
    return this.client.post<ICustomEmojiResponse>(`/emoji`, payload);
  }

  /**
   * Bulk add emoji from a zip archive.
   * The archive is processed in memory and never stored.
   */
  async importArchive(archiveBase64: string, options?: EmojiImportTarget): Promise<IEmojiImportResponse> {
    return this.client.post<IEmojiImportResponse>(`/emoji/import`, {
      archiveBase64,
      // the archive name is what the pack gets called unless one is given
      filename: options?.filename,
      packName: options?.packName,
      packId: options?.packId,
    });
  }

  /** Bulk add emoji from a set of images, named from each file. */
  async importFiles(
    files: { filename: string; fileBase64: string }[],
    options?: Omit<EmojiImportTarget, "filename">,
  ): Promise<IEmojiImportResponse> {
    return this.client.post<IEmojiImportResponse>(`/emoji/import`, {
      files,
      packName: options?.packName,
      packId: options?.packId,
    });
  }

  /** Upload the archive bytes directly, independently of the JSON request limit. */
  async importArchiveFile(file: Blob, options?: EmojiImportTarget): Promise<IEmojiImportResponse> {
    const query = new URLSearchParams({ kind: "archive", filename: options?.filename ?? "emojis.zip" });
    if (options?.packName) query.set("packName", options.packName);
    if (options?.packId !== undefined) query.set("packId", String(options.packId));
    return this.client.post<IEmojiImportResponse>(`/emoji/import?${query}`, binaryUploadBody(file), {
      headers: { "Content-Type": BINARY_UPLOAD_CONTENT_TYPE },
    });
  }

  /** Send images sequentially, keeping every successful file in the same pack. */
  async importImageFiles(
    files: { filename: string; file: Blob }[],
    options?: Omit<EmojiImportTarget, "filename">,
  ): Promise<IEmojiImportResponse> {
    if (!files.length) {
      throw new Error("Choose at least one emoji image.");
    }
    const packName = options?.packName?.trim() || "Imported";
    const combined: IEmojiImportResponse = {
      success: true,
      imported: [],
      skippedExisting: [],
      skippedInvalid: [],
      packName,
      packs: [],
    };
    for (const [index, item] of files.entries()) {
      const query = new URLSearchParams({ kind: "image", filename: item.filename });
      // every image names the same pack, by id or by name, so they all land together
      if (options?.packId !== undefined) query.set("packId", String(options.packId));
      else query.set("packName", packName);
      let result: IEmojiImportResponse;
      try {
        result = await this.client.post<IEmojiImportResponse>(`/emoji/import?${query}`, binaryUploadBody(item.file), {
          headers: { "Content-Type": BINARY_UPLOAD_CONTENT_TYPE },
        });
      } catch (error) {
        throw new EmojiImportError(error, combined, item.filename, files.length - index);
      }
      combined.imported.push(...result.imported);
      combined.skippedExisting.push(...result.skippedExisting);
      combined.skippedInvalid.push(...result.skippedInvalid);
      combined.packName = result.packName;
      combined.packs = result.packs;
    }
    return combined;
  }

  async renamePack(packId: number, name: string): Promise<IEmojiPackResponse> {
    return this.client.patch<IEmojiPackResponse>(`/emoji/pack/${packId}`, { name });
  }

  /** Deleting a pack deletes its emoji and any reactions that used them. */
  async deletePack(packId: number): Promise<IDeleteEmojiPackResponse> {
    return this.client.delete<IDeleteEmojiPackResponse>(`/emoji/pack/${packId}`);
  }

  /** A pack's images as a zip archive, which imports straight back to the same emoji names. */
  async exportPack(packId: number): Promise<Blob> {
    return this.client.get<Blob>(`/emoji/pack/${packId}/export`, { responseType: "blob" });
  }

  async renameEmoji(emojiId: number, name: string): Promise<ICustomEmojiResponse> {
    return this.client.patch<ICustomEmojiResponse>(`/emoji/${emojiId}`, { name });
  }

  async deleteEmoji(emojiId: number): Promise<IDeleteCustomEmojiResponse> {
    return this.client.delete<IDeleteCustomEmojiResponse>(`/emoji/${emojiId}`);
  }
}
