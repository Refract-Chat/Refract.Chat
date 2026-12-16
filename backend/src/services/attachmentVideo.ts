import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { ATTACHMENT_PLAYBACK_EXTENSION } from "../lib/media";
import { withLock } from "../redis/locks";
import { runTransaction } from "../lib/transaction";
import database from "../../models";
import MediaService, { LocalStore, S3Store } from "./media";

const MAX_BYTES = 256 * 1024 * 1024;
const jobs = new Map<string, Promise<void>>();

export class VideoPlaybackUnavailable extends Error {}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk) => {
      if (output.length < 64_000) output += chunk.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new VideoPlaybackUnavailable("Video conversion is unavailable."));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new VideoPlaybackUnavailable("This video could not be converted for playback."));
      else resolve(output);
    });
  });
}

/** A cached H.264/AAC copy for native iOS playback. Originals remain downloadable. */
export default class AttachmentVideoService {
  static async open(media: { id: number; mediaType: string; storageKey: string; extension: string }) {
    const pending = jobs.get(media.storageKey);
    if (pending) {
      await pending;
      return MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION);
    }
    // Compatible S3 providers cannot check an absent object's ACL. Check for a
    // cache miss first; openStream still verifies privacy before returning bytes.
    if (
      MediaService.isLocalStorage() ||
      (await S3Store.hasObject(media.mediaType, media.storageKey, ATTACHMENT_PLAYBACK_EXTENSION))
    ) {
      try {
        return await MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION);
      } catch (error: any) {
        if (error?.code !== "ENOENT" && error?.name !== "NoSuchKey") throw error;
      }
    }
    let job = jobs.get(media.storageKey);
    if (!job) {
      // Bound CPU and temporary storage even when several people open different clips.
      if (jobs.size >= 2) throw new VideoPlaybackUnavailable("Video conversion is busy. Please try again.");
      job = this.convert(media).finally(() => jobs.delete(media.storageKey));
      jobs.set(media.storageKey, job);
    }
    await job;
    return MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION);
  }

  private static async convert(media: { id: number; mediaType: string; storageKey: string; extension: string }) {
    const directory = await fs.mkdtemp(join(tmpdir(), "refract-playback-"));
    const input = join(directory, "input.webm");
    const output = join(directory, "output.mp4");
    try {
      const original = await MediaService.openStream(media);
      let bytes = 0;
      await pipeline(
        original.stream,
        new Transform({
          transform(chunk, _encoding, callback) {
            bytes += chunk.length;
            callback(
              bytes > MAX_BYTES ? new VideoPlaybackUnavailable("This video is too large to convert.") : null,
              chunk,
            );
          },
        }),
        createWriteStream(input),
      );
      // Force Matroska and file-only protocols: uploaded playlist/URL contents must
      // never let ffmpeg read another file or make network requests.
      const inputArgs = ["-protocol_whitelist", "file", "-f", "matroska", "-i", input];
      const probe = await run(process.env.FFPROBE_PATH?.trim() || "ffprobe", [
        "-v",
        "error",
        ...inputArgs,
        "-show_streams",
        "-show_format",
        "-of",
        "json",
      ]);
      const metadata = JSON.parse(probe);
      const video = metadata.streams?.find((stream: any) => stream.codec_type === "video");
      const duration = Number(metadata.format?.duration);
      if (
        !video ||
        !["vp8", "vp9", "av1"].includes(video.codec_name) ||
        !(video.width > 0) ||
        !(video.height > 0) ||
        video.width > 4096 ||
        video.height > 4096 ||
        (Number.isFinite(duration) && (duration <= 0 || duration > 1800))
      )
        throw new VideoPlaybackUnavailable("This video's size or format cannot be converted for playback.");
      await run(process.env.FFMPEG_PATH?.trim() || "ffmpeg", [
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-threads",
        "2",
        ...inputArgs,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-vf",
        "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        "-fs",
        String(MAX_BYTES),
        "-f",
        "mp4",
        "-y",
        output,
      ]);
      const size = (await fs.stat(output)).size;
      if (size === 0 || size >= MAX_BYTES - 1024 * 1024)
        throw new VideoPlaybackUnavailable("The converted video is too large.");
      // Use the same lock as federation's cache eviction, and the same row lock
      // as attachment deletion. Conversion can outlive either kind of removal.
      const current = await MediaService.getById(media.id);
      if (!current) throw new VideoPlaybackUnavailable("This video is no longer available.");
      await withLock(`media:${current.guid}`, () =>
        runTransaction(async (transaction) => {
          const available = await database.Media.findByPk(media.id, { transaction, lock: transaction.LOCK.UPDATE });
          if (!available || available.status !== "linked" || (available.instanceId && !available.cachedAt))
            throw new VideoPlaybackUnavailable("This video is no longer available.");
          if (MediaService.isLocalStorage()) {
            const destination = join(
              await LocalStore.getUploadsDir(),
              media.mediaType,
              LocalStore.getFileName(media.storageKey, ATTACHMENT_PLAYBACK_EXTENSION),
            );
            const staging = `${destination}.${randomUUID()}.tmp`;
            try {
              // Publish only the completed file so other workers cannot read a partial MP4.
              await fs.copyFile(output, staging);
              await fs.rename(staging, destination);
            } finally {
              await fs.unlink(staging).catch(() => undefined);
            }
          } else {
            const saved = await S3Store.saveFile(
              media.mediaType,
              media.storageKey,
              ATTACHMENT_PLAYBACK_EXTENSION,
              output,
              "playback.mp4",
            );
            if (!saved) throw new VideoPlaybackUnavailable("The converted video could not be saved.");
          }
        }),
      );
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
}
