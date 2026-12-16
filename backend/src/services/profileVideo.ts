import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import {
  ICropRect,
  IMediaType,
  MediaType,
  MAX_PROFILE_VIDEO_DIMENSION,
  normalizeImageRotation,
  rotatedImageSize,
} from "@refract-chat/sdk";

import { ApplicationError } from "../lib/applicationError";
import { isBannerType, planBannerCrop } from "./bannerCrop";
import { planTurnedCrop } from "./turnedCrop";
import ConfigLibrary from "../lib/config";

/** profile media that may be a WebM video rather than a picture */
export const PROFILE_VIDEO_TYPES: readonly IMediaType[] = [MediaType.USER_ICON, MediaType.USER_BANNER];

/** Poster frames are stored beside their video under this extension. */
export const PROFILE_VIDEO_POSTER_EXTENSION = "poster.webp";

/** The largest each kind of video is stored at; smaller ones keep their size. */
const PROFILE_VIDEO_OUTPUT: Partial<Record<IMediaType, { width: number; height: number }>> = {
  [MediaType.USER_ICON]: { width: 512, height: 512 },
  [MediaType.USER_BANNER]: { width: 1500, height: 500 },
};

/** A frame larger than this is refused rather than decoded. */
export { MAX_PROFILE_VIDEO_DIMENSION } from "@refract-chat/sdk";
const MAX_FRAME_RATE = 30;
/** how long ffmpeg may take over one video before it is stopped */
const PROCESS_TIMEOUT_MS = 90_000;
/** WebM holds these; anything else in a Matroska file is refused */
const WEBM_CODECS = new Set(["vp8", "vp9", "av1"]);

const KIND_NAMES: Partial<Record<IMediaType, string>> = {
  [MediaType.USER_ICON]: "Profile videos",
  [MediaType.USER_BANNER]: "Banner videos",
};

function unreadable(): ApplicationError {
  return new ApplicationError("invalid_parameters", "That file isn't a WebM video we can use.");
}

/**
 * Options that keep ffmpeg to the one file it is given. Without a forced
 * demuxer, ffmpeg guesses the format from the bytes, and formats such as HLS
 * playlists or concat lists can make it open other files or URLs.
 */
function inputArguments(path: string, decoder?: string): string[] {
  return ["-protocol_whitelist", "file", "-f", "matroska", ...(decoder ? ["-c:v", decoder] : []), "-i", path];
}

interface ProbedVideo {
  width: number;
  height: number;
  codec: string;
  alpha: boolean;
  frameRate: number;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], timeoutMs = PROCESS_TIMEOUT_MS): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    // ffprobe's JSON for one stream is small; this only bounds a misbehaving process
    const cap = (chunks: Buffer[], chunk: Buffer) => {
      if (chunks.reduce((total, part) => total + part.length, 0) < 1024 * 1024) chunks.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => cap(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => cap(stderr, chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

function parseFrameRate(value: unknown): number {
  if (typeof value !== "string") return MAX_FRAME_RATE;
  const [numerator, denominator] = value.split("/").map(Number);
  const rate = denominator ? numerator / denominator : numerator;
  return Number.isFinite(rate) && rate > 0 ? rate : MAX_FRAME_RATE;
}

/** Even numbers, which 4:2:0 video needs for its sizes and offsets. */
const even = (value: number) => Math.max(0, value - (value % 2));

let availability: Promise<boolean> | null = null;

/**
 * Checks and re-encodes WebM profile pictures and banners with ffmpeg.
 *
 * Like still pictures, the bytes decide what a file is, not its name. Each
 * video is cropped to the part its owner framed, scaled down, cut to
 * the instance's video length, and written again as silent VP9 with no metadata.
 * The sound would never be heard, and the metadata can hold where and on what
 * it was recorded. A still frame is kept beside it as a poster, for places
 * that need an image or should not move.
 *
 * ffmpeg and ffprobe are found through FFMPEG_PATH and FFPROBE_PATH, or on
 * the PATH. Without them, video profile pictures are simply unavailable.
 */
export default class ProfileVideoService {
  static isVideoProfileType(mediaType: IMediaType): boolean {
    return PROFILE_VIDEO_TYPES.includes(mediaType);
  }

  /** A Matroska file whose DocType says WebM. */
  static looksLikeWebm(buffer: Buffer): boolean {
    if (buffer.length < 16 || buffer.readUInt32BE(0) !== 0x1a45dfa3) return false;
    return buffer.subarray(0, 64).includes("webm", 0, "latin1");
  }

  private static ffmpeg(): string {
    return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
  }

  private static ffprobe(): string {
    return process.env.FFPROBE_PATH?.trim() || "ffprobe";
  }

  /** Whether ffmpeg, ffprobe and a VP9 encoder are here. Checked once per process. */
  static isAvailable(): Promise<boolean> {
    availability ??= (async () => {
      try {
        const [encoders, probe] = await Promise.all([
          run(this.ffmpeg(), ["-hide_banner", "-encoders"], 15_000),
          run(this.ffprobe(), ["-version"], 15_000),
        ]);
        return encoders.code === 0 && probe.code === 0 && /\blibvpx-vp9\b/.test(encoders.stdout);
      } catch {
        return false;
      }
    })();
    return availability;
  }

  /** Forget the availability check, so a test can change the environment. */
  static resetAvailability(): void {
    availability = null;
  }

  private static async probe(path: string): Promise<ProbedVideo> {
    let result: RunResult;
    try {
      result = await run(this.ffprobe(), [
        "-v",
        "error",
        ...inputArguments(path).filter((arg) => arg !== "-i"),
        "-print_format",
        "json",
        "-show_streams",
      ]);
    } catch {
      throw unreadable();
    }
    if (result.code !== 0) throw unreadable();

    let streams: any[] = [];
    try {
      streams = JSON.parse(result.stdout)?.streams ?? [];
    } catch {
      throw unreadable();
    }
    const video = streams.find((stream) => stream?.codec_type === "video");
    const codec = typeof video?.codec_name === "string" ? video.codec_name : "";
    const width = Number(video?.width);
    const height = Number(video?.height);
    if (!video || !WEBM_CODECS.has(codec) || !(width > 0) || !(height > 0)) throw unreadable();

    const alphaMode = video.tags?.alpha_mode ?? video.tags?.ALPHA_MODE;
    return {
      width,
      height,
      codec,
      alpha: String(alphaMode) === "1",
      frameRate: parseFrameRate(video.avg_frame_rate !== "0/0" ? video.avg_frame_rate : video.r_frame_rate),
    };
  }

  /** the libvpx decoder that keeps a transparent video's alpha channel, where one applies */
  private static alphaDecoder(video: ProbedVideo): string | undefined {
    if (!video.alpha) return undefined;
    return video.codec === "vp9" ? "libvpx-vp9" : video.codec === "vp8" ? "libvpx" : undefined;
  }

  private static fitCrop(crop: ICropRect, width: number, height: number): ICropRect {
    if (
      ![crop.x, crop.y, crop.width, crop.height].every(Number.isSafeInteger) ||
      crop.x < 0 ||
      crop.y < 0 ||
      crop.width < 1 ||
      crop.height < 1 ||
      crop.x >= width ||
      crop.y >= height
    ) {
      throw new ApplicationError(
        "invalid_parameters",
        `That crop starts outside the video, which is ${width}×${height} pixels.`,
      );
    }
    const x = even(crop.x);
    const y = even(crop.y);
    return {
      x,
      y,
      width: Math.max(2, even(Math.min(crop.width, width - x))),
      height: Math.max(2, even(Math.min(crop.height, height - y))),
    };
  }

  /**
   * The ffmpeg filters that turn a video as its owner framed it, the size of
   * the turned frame, and the crop measured in that frame. Quarter turns move
   * pixels without blending them; other angles leave the frame's corners
   * empty, transparent where the video has an alpha channel and black where
   * it has none. Null for a crop that does not turn the video.
   */
  private static planTurn(
    crop: ICropRect,
    video: ProbedVideo,
    padding: boolean,
  ): { filters: string[]; frame: { width: number; height: number }; crop: ICropRect } | null {
    const rotation = normalizeImageRotation(crop.rotation);
    if (!rotation) return null;
    // the same checks a turned still gets: the crop must take in some of the video
    planTurnedCrop({ ...crop, rotation }, video, { padding });
    const size = rotatedImageSize(video, rotation);
    // 4:2:0 video needs even sizes; the turned video stays in the middle of the larger frame
    const frame = { width: size.width + (size.width % 2), height: size.height + (size.height % 2) };
    const filters =
      rotation === 90
        ? ["transpose=1"]
        : rotation === 180
          ? ["hflip", "vflip"]
          : rotation === 270
            ? ["transpose=2"]
            : [
                `rotate=${((rotation * Math.PI) / 180).toFixed(6)}:ow=${frame.width}:oh=${frame.height}:c=${video.alpha ? "black@0" : "black"}`,
              ];
    const quarter = rotation % 90 === 0;
    return {
      filters,
      // a quarter turn has exactly the turned size; ffmpeg pads nothing for it
      frame: quarter ? size : frame,
      crop: {
        x: crop.x + (quarter ? 0 : Math.floor((frame.width - size.width) / 2)),
        y: crop.y + (quarter ? 0 : Math.floor((frame.height - size.height) / 2)),
        width: crop.width,
        height: crop.height,
      },
    };
  }

  /**
   * A still frame of a WebM video, as WebP: for a video profile picture
   * another instance holds, whose poster we make ourselves rather than fetch.
   */
  static async extractPoster(buffer: Buffer): Promise<Buffer> {
    if (!this.looksLikeWebm(buffer)) throw unreadable();
    const directory = await fs.mkdtemp(join(tmpdir(), "refract-poster-"));
    const input = join(directory, "input.webm");
    try {
      await fs.writeFile(input, buffer);
      const video = await this.probe(input);
      return await this.grabPoster(input, join(directory, "poster.png"), video.alpha);
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw unreadable();
    } finally {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** The first frame of a video, as WebP; `poster` is a scratch file for it. */
  private static async grabPoster(input: string, poster: string, alpha: boolean): Promise<Buffer> {
    const framed = await run(this.ffmpeg(), [
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      ...inputArguments(input, alpha ? "libvpx-vp9" : undefined),
      "-frames:v",
      "1",
      "-f",
      "image2",
      "-c:v",
      "png",
      "-y",
      poster,
    ]);
    if (framed.code !== 0) throw unreadable();
    return sharp(await fs.readFile(poster))
      .webp({ quality: 85 })
      .toBuffer();
  }

  static async prepare(
    buffer: Buffer,
    mediaType: IMediaType,
    options: { crop?: ICropRect | null } = {},
  ): Promise<{ buffer: Buffer; extension: "webm"; poster: Buffer }> {
    if (!this.looksLikeWebm(buffer)) throw unreadable();

    const directory = await fs.mkdtemp(join(tmpdir(), "refract-video-"));
    const input = join(directory, "input.webm");
    const output = join(directory, "output.webm");
    const poster = join(directory, "poster.png");
    try {
      await fs.writeFile(input, buffer);
      const video = await this.probe(input);
      if (video.width > MAX_PROFILE_VIDEO_DIMENSION || video.height > MAX_PROFILE_VIDEO_DIMENSION) {
        throw new ApplicationError(
          "invalid_parameters",
          `${KIND_NAMES[mediaType] ?? "Videos"} can be at most ${MAX_PROFILE_VIDEO_DIMENSION}×${MAX_PROFILE_VIDEO_DIMENSION} pixels; this one is ${video.width}×${video.height}.`,
        );
      }

      const box = PROFILE_VIDEO_OUTPUT[mediaType] ?? { width: 1024, height: 1024 };
      // a video its owner turned while framing it is turned first, and the crop taken from that
      const turn = options.crop ? this.planTurn(options.crop, video, isBannerType(mediaType)) : null;
      const frame = turn?.frame ?? video;
      const framed = turn?.crop ?? options.crop;
      // a turned video may be framed past its edges like a banner, leaving blank space there
      const banner =
        framed && (isBannerType(mediaType) || turn) ? planBannerCrop(framed, frame, box, { unit: 2 }) : null;
      const crop =
        framed && !banner
          ? this.fitCrop(framed, frame.width, frame.height)
          : { x: 0, y: 0, width: even(frame.width) || 2, height: even(frame.height) || 2 };
      const frameRate = Math.min(MAX_FRAME_RATE, video.frameRate);
      const filters = [
        ...(turn?.filters ?? []),
        ...(banner
          ? [
              `crop=${banner.extract.width}:${banner.extract.height}:${banner.extract.left}:${banner.extract.top}:exact=1`,
              `scale=${banner.resize.width}:${banner.resize.height}`,
              `pad=${banner.width}:${banner.height}:${banner.extend.left}:${banner.extend.top}:color=${video.alpha ? "black@0" : "black"}`,
            ]
          : [
              `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
              `scale=w='min(${box.width},iw)':h='min(${box.height},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
            ]),
        `fps=${Math.round(frameRate * 1000) / 1000}`,
      ].join(",");

      const encoded = await run(this.ffmpeg(), [
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        ...inputArguments(input, this.alphaDecoder(video)),
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-dn",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-t",
        String(ConfigLibrary.getProfileVideoMaxSeconds()),
        "-vf",
        filters,
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        video.alpha ? "yuva420p" : "yuv420p",
        "-b:v",
        "0",
        "-crf",
        "34",
        "-deadline",
        "realtime",
        "-cpu-used",
        "8",
        "-row-mt",
        "1",
        "-threads",
        "2",
        "-f",
        "webm",
        "-y",
        output,
      ]);
      if (encoded.code !== 0) throw unreadable();

      const [videoBuffer, posterBuffer] = await Promise.all([
        fs.readFile(output),
        this.grabPoster(output, poster, video.alpha),
      ]);
      if (!videoBuffer.length) throw unreadable();
      return { buffer: videoBuffer, extension: "webm", poster: posterBuffer };
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw unreadable();
    } finally {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
