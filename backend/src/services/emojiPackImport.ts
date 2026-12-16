import { promises as fs } from "fs";
import path from "path";

import AdmZip from "adm-zip";
import {
  CUSTOM_EMOJI_NAME_PATTERN,
  INSTANCE_WIDE_EMOJI_SCOPE,
  MediaType,
  MAX_CUSTOM_EMOJI_NAME_LENGTH,
  EMOJI_IMAGE_EXTENSIONS,
  type IEmojiImportResponse,
} from "@refract-chat/sdk";

import ConfigLibrary from "../lib/config";
import CustomEmojiService from "./customEmoji";
import EmojiPackService, { derivePackName } from "./emojiPack";
import MediaService from "./media";

import database from "../../models";
const { CustomEmoji, EmojiPack, Media } = database;

/** An import aimed at a pack that does not exist, or no longer does. */
export class EmojiPackNotFoundError extends Error {
  constructor() {
    super("That emoji pack no longer exists.");
    this.name = "EmojiPackNotFoundError";
  }
}

const SUPPORTED_EXTENSIONS = EMOJI_IMAGE_EXTENSIONS;

export type EmojiPackCandidate = {
  /** name the emoji will be registered under */
  name: string;
  /** where it came from, for reporting */
  source: string;
  extension: string;
  buffer: Buffer;
};

export type EmojiImportResult = Pick<
  IEmojiImportResponse,
  "imported" | "skippedExisting" | "skippedInvalid" | "packName"
>;

function getExtension(filename: string): string | null {
  const dot = filename.lastIndexOf(".");
  if (dot === -1 || dot === filename.length - 1) return null;
  return filename.slice(dot + 1).toLowerCase();
}

/**
 * Derive an emoji name from a pack filename.
 *
 * Pack files are named `<id>-<name>.<ext>` (emoji.gg and similar), so the
 * numeric prefix is dropped: `5450-pepe-dab.png` becomes `pepe-dab`. Anything
 * the name pattern would reject is folded into hyphens rather than failing the
 * whole import over one odd filename.
 */
export function deriveEmojiName(filename: string): string | null {
  const base = path.basename(filename);
  const dot = base.lastIndexOf(".");
  let name = dot === -1 ? base : base.slice(0, dot);

  // drop the pack's numeric id prefix
  name = name.replace(/^\d+[-_]/, "");

  // fold anything outside the allowed set into single hyphens
  name = name
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+/, "")
    .replace(/[-_]+$/, "");

  if (name.length > MAX_CUSTOM_EMOJI_NAME_LENGTH)
    name = name.slice(0, MAX_CUSTOM_EMOJI_NAME_LENGTH).replace(/[-_]+$/, "");
  if (!CUSTOM_EMOJI_NAME_PATTERN.test(name)) return null;

  return name;
}

/**
 * The file an emoji is exported as, chosen so importing it back gives the
 * same name. An import drops a leading `<digits>-` as a pack id, so a name
 * that starts like one (`1-up`) goes behind a `0-` for the import to drop.
 */
export function exportFilename(name: string, extension: string): string {
  const filename = `${name}.${extension}`;
  return deriveEmojiName(filename) === name ? filename : `0-${filename}`;
}

/**
 * Read every usable image out of a zip archive.
 *
 * Entries are read straight into memory and only their basename is ever used,
 * so a crafted entry path such as `../../etc/passwd` cannot escape anywhere -
 * nothing from the archive is written to disk by this importer.
 */
function readZip(archive: string | Buffer): {
  candidates: EmojiPackCandidate[];
  invalid: { source: string; reason: string }[];
} {
  const limits = ConfigLibrary.getUploadConfig().emoji;
  const zip = new AdmZip(archive);
  const entries = zip.getEntries();

  const candidates: EmojiPackCandidate[] = [];
  const invalid: { source: string; reason: string }[] = [];

  if (entries.length > limits.maxArchiveEntries) {
    throw new Error(`archive contains ${entries.length} entries, refusing more than ${limits.maxArchiveEntries}`);
  }

  // Check every declared size before allocating decompressed entry buffers.
  // The importer keeps candidates in memory, so cap the entire decoded pack.
  let declaredBytes = 0;
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (!Number.isSafeInteger(entry.header.size) || entry.header.size < 0)
      throw new Error("Archive contains an invalid entry size.");
    declaredBytes += entry.header.size;
    if (declaredBytes > limits.maxArchiveBytes)
      throw new Error(
        `The uncompressed emoji pack exceeds ${limits.maxArchiveBytes / (1024 * 1024)} MiB. Split it into smaller packs.`,
      );
  }

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    const source = entry.entryName;
    const extension = getExtension(path.basename(source));

    if (!extension || !SUPPORTED_EXTENSIONS.includes(extension)) {
      invalid.push({ source, reason: `unsupported file type (${extension ?? "none"})` });
      continue;
    }

    if (entry.header.size > limits.maxImageBytes || entry.header.compressedSize > limits.maxImageBytes) {
      invalid.push({ source, reason: `larger than ${Math.round(limits.maxImageBytes / 1024)}KB` });
      continue;
    }
    if (entry.header.size === 0) {
      invalid.push({ source, reason: "empty file" });
      continue;
    }
    let buffer: Buffer;
    try {
      // adm-zip 0.6.1 bounds synchronous DEFLATE output to header.size;
      // the preflight above also bounds stored entries and total output.
      buffer = entry.getData();
    } catch {
      invalid.push({ source, reason: "Image data is corrupt or exceeds its declared size." });
      continue;
    }
    if (buffer.length === 0) {
      invalid.push({ source, reason: "empty file" });
      continue;
    }
    if (buffer.length > limits.maxImageBytes) {
      invalid.push({ source, reason: `larger than ${Math.round(limits.maxImageBytes / 1024)}KB` });
      continue;
    }

    const name = deriveEmojiName(source);
    if (!name) {
      invalid.push({ source, reason: "could not derive a usable name" });
      continue;
    }

    candidates.push({ name, source, extension, buffer });
  }

  return { candidates, invalid };
}

async function readDirectory(
  dirPath: string,
): Promise<{ candidates: EmojiPackCandidate[]; invalid: { source: string; reason: string }[] }> {
  const dirEntries = await fs.readdir(dirPath, { withFileTypes: true });

  const candidates: EmojiPackCandidate[] = [];
  const invalid: { source: string; reason: string }[] = [];

  for (const dirEntry of dirEntries) {
    if (!dirEntry.isFile()) continue;

    const source = path.join(dirPath, dirEntry.name);
    const extension = getExtension(dirEntry.name);

    if (!extension || !SUPPORTED_EXTENSIONS.includes(extension)) continue;

    const buffer = await fs.readFile(source);
    if (buffer.length === 0) {
      invalid.push({ source, reason: "empty file" });
      continue;
    }
    if (buffer.length > ConfigLibrary.getUploadConfig().emoji.maxImageBytes) {
      invalid.push({
        source,
        reason: `larger than ${Math.round(ConfigLibrary.getUploadConfig().emoji.maxImageBytes / 1024)}KB`,
      });
      continue;
    }

    const name = deriveEmojiName(dirEntry.name);
    if (!name) {
      invalid.push({ source, reason: "could not derive a usable name" });
      continue;
    }

    candidates.push({ name, source, extension, buffer });
  }

  return { candidates, invalid };
}

export default class EmojiPackImportService {
  /** limits shared with the http upload path so both refuse the same things */
  static get MAX_EMOJI_BYTES() {
    return ConfigLibrary.getUploadConfig().emoji.maxImageBytes;
  }
  static get MAX_ENTRIES_PER_PACK() {
    return ConfigLibrary.getUploadConfig().emoji.maxArchiveEntries;
  }
  static readonly SUPPORTED_EXTENSIONS = SUPPORTED_EXTENSIONS;

  /** Read a zip that arrived over http, without ever writing it to disk. */
  static collectFromArchiveBuffer(buffer: Buffer): {
    candidates: EmojiPackCandidate[];
    invalid: { source: string; reason: string }[];
  } {
    return readZip(buffer);
  }

  /** Validate a batch of individually uploaded images. */
  static collectFromFiles(files: { filename: string; buffer: Buffer }[]): {
    candidates: EmojiPackCandidate[];
    invalid: { source: string; reason: string }[];
  } {
    const candidates: EmojiPackCandidate[] = [];
    const invalid: { source: string; reason: string }[] = [];

    for (const file of files) {
      const source = file.filename;
      const extension = getExtension(source);

      if (!extension || !SUPPORTED_EXTENSIONS.includes(extension)) {
        invalid.push({ source, reason: `unsupported file type (${extension ?? "none"})` });
        continue;
      }

      if (file.buffer.length === 0) {
        invalid.push({ source, reason: "empty file" });
        continue;
      }

      if (file.buffer.length > ConfigLibrary.getUploadConfig().emoji.maxImageBytes) {
        invalid.push({
          source,
          reason: `larger than ${Math.round(ConfigLibrary.getUploadConfig().emoji.maxImageBytes / 1024)}KB`,
        });
        continue;
      }

      const name = deriveEmojiName(source);
      if (!name) {
        invalid.push({ source, reason: "could not derive a usable name" });
        continue;
      }

      candidates.push({ name, source, extension, buffer: file.buffer });
    }

    return { candidates, invalid };
  }

  /**
   * Register a prepared batch.
   *
   * Shared by the CLI and the admin upload so both apply the same duplicate
   * handling and reporting.
   */
  static async importCandidates(payload: {
    candidates: EmojiPackCandidate[];
    invalid?: { source: string; reason: string }[];
    createdBy: number;
    serverId?: number;
    dryRun?: boolean;
    packName?: string;
    /** add to this existing pack rather than one found or created by name */
    packId?: number;
  }): Promise<EmojiImportResult> {
    const serverId = payload.serverId ?? INSTANCE_WIDE_EMOJI_SCOPE;

    // everything in one import lands in one pack: the one asked for, or one
    // found by name, so re-importing tops a pack up instead of forking it
    let pack: { id: number | null; name: string; slug: string } | null;
    if (payload.packId !== undefined) {
      pack = await EmojiPackService.findInScope(payload.packId, serverId);
      if (!pack) throw new EmojiPackNotFoundError();
    } else {
      pack = payload.dryRun
        ? { id: null, name: payload.packName ?? "Imported", slug: "" }
        : await EmojiPackService.findOrCreateByName({
            name: payload.packName ?? "Imported",
            createdBy: payload.createdBy,
            serverId,
          });
    }

    const result: EmojiImportResult = {
      imported: [],
      skippedExisting: [],
      skippedInvalid: payload.invalid ? [...payload.invalid] : [],
      packName: pack.name,
    };

    // names already taken in this scope, plus names claimed earlier in this run
    const existingRows = await CustomEmoji.findAll({ where: { serverId }, attributes: ["name"] });
    const taken = new Set<string>(existingRows.map((row: any) => String(row.name).toLowerCase()));

    for (const candidate of payload.candidates) {
      if (taken.has(candidate.name.toLowerCase())) {
        result.skippedExisting.push(candidate.name);
        continue;
      }

      taken.add(candidate.name.toLowerCase());

      if (payload.dryRun) {
        result.imported.push(candidate.name);
        continue;
      }

      let mediaId: number | null = null;
      try {
        const media = await MediaService.createPendingMedia(
          payload.createdBy,
          MediaType.CUSTOM_EMOJI,
          candidate.buffer,
          `${candidate.name}.${candidate.extension}`,
        );
        mediaId = media.id;

        await CustomEmojiService.create({
          name: candidate.name,
          mediaId: media.id,
          createdBy: payload.createdBy,
          serverId,
          packId: pack.id,
        });

        result.imported.push(candidate.name);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result.skippedInvalid.push({ source: candidate.source, reason });
        taken.delete(candidate.name.toLowerCase());

        // an upload that never became an emoji should not wait for the sweep
        if (mediaId !== null && (await MediaService.getById(mediaId))?.status === "pending") {
          await MediaService.markMedia([mediaId], "removed");
          await MediaService.purgeRemoved([mediaId]);
        }
      }
    }

    // report the pack that was actually used, which may differ in casing from
    // the requested name when an existing pack was reused
    if (pack) result.packName = (pack as { name: string }).name;

    return result;
  }

  /**
   * Zip a pack's images back up, the inverse of an archive import: importing
   * the result restores the same emoji under the same names.
   *
   * Images are already compressed, so they are stored rather than deflated a
   * second time. One whose file has gone from storage is left out and named in
   * `missing` rather than failing the whole export. Null when the pack does not
   * exist in `serverId`'s scope.
   */
  static async exportArchive(
    packId: number,
    serverId: number = INSTANCE_WIDE_EMOJI_SCOPE,
  ): Promise<{ name: string; archive: Buffer; missing: string[] } | null> {
    const pack = await EmojiPack.findOne({
      where: { id: packId, serverId },
      include: [
        {
          model: CustomEmoji,
          as: "emojis",
          required: false,
          include: [{ model: Media, as: "mediaObject", attributes: ["guid", "storageKey", "mediaType", "extension"] }],
        },
      ],
    });
    if (!pack) return null;

    const zip = new AdmZip();
    const missing: string[] = [];

    for (const emoji of pack.emojis ?? []) {
      const media = emoji.mediaObject;
      if (!media) {
        missing.push(emoji.name);
        continue;
      }

      let data: Buffer;
      try {
        data = await MediaService.readBuffer(media);
      } catch (error: any) {
        if (error?.code !== "ENOENT" && error?.name !== "NoSuchKey") throw error;
        missing.push(emoji.name);
        continue;
      }

      const filename = exportFilename(emoji.name, media.extension);
      zip.addFile(filename, data);
      zip.getEntry(filename)!.header.method = 0; // stored
    }

    return { name: pack.name, archive: zip.toBuffer(), missing };
  }

  /** Collect importable images from a `.zip` file or a directory of images. */
  static async collect(
    targetPath: string,
  ): Promise<{ candidates: EmojiPackCandidate[]; invalid: { source: string; reason: string }[] }> {
    const stats = await fs.stat(targetPath);

    if (stats.isDirectory()) {
      return readDirectory(targetPath);
    }

    if (getExtension(targetPath) === "zip") {
      return readZip(targetPath);
    }

    throw new Error(`${targetPath} is neither a .zip archive nor a directory`);
  }

  /**
   * Import a pack from disk, used by the CLI.
   *
   * Existing names are skipped rather than renamed, so running the same import
   * twice is a no-op instead of filling the picker with `pepehappy-2`.
   */
  static async import(payload: {
    targetPath: string;
    createdBy: number;
    serverId?: number;
    dryRun?: boolean;
    packName?: string;
  }): Promise<EmojiImportResult> {
    const { candidates, invalid } = await this.collect(payload.targetPath);

    return this.importCandidates({
      candidates,
      invalid,
      createdBy: payload.createdBy,
      serverId: payload.serverId,
      dryRun: payload.dryRun,
      packName: payload.packName ?? derivePackName(payload.targetPath),
    });
  }
}
