import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

/**
 * Real pictures for tests that upload profile images.
 *
 * Profile pictures are checked by their content, so a few placeholder bytes
 * named icon.png are refused like any other file that is not an image.
 */

/** a 1×1 PNG */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

export const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

export async function makeImage(
  options: { width?: number; height?: number; format?: "png" | "jpeg" | "webp"; exif?: string } = {},
): Promise<Buffer> {
  const { width = 16, height = 16, format = "png", exif } = options;
  let image = sharp({ create: { width, height, channels: 3, background: "#5865f2" } }).toFormat(format);
  if (exif) image = image.withExif({ IFD0: { Copyright: exif } });
  return image.toBuffer();
}

/** a JPEG stored sideways, with EXIF saying to turn it a quarter turn clockwise */
export async function makeSidewaysJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#22c55e" } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
}

/**
 * A two-frame animated GIF. `comment` is written into it as a comment block
 * before the first frame, where an editor leaves its name or anything else.
 */
export async function makeAnimatedGif(
  options: { width?: number; height?: number; delay?: number[]; loop?: number; comment?: string } = {},
): Promise<Buffer> {
  const { width = 8, height = 8, delay, loop, comment } = options;
  const frame = (red: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: red, g: 0, b: 0 } } })
      .png()
      .toBuffer();
  const gif = await sharp(await Promise.all([frame(255), frame(0)]), { join: { animated: true } })
    .gif({ ...(delay ? { delay } : {}), ...(loop !== undefined ? { loop } : {}) })
    .toBuffer();
  if (!comment) return gif;
  // after the header and screen descriptor, and the colour table when the descriptor says one follows
  const start = 13 + (gif[10] & 0x80 ? 3 * 2 ** ((gif[10] & 7) + 1) : 0);
  const text = Buffer.from(comment, "latin1");
  return Buffer.concat([
    gif.subarray(0, start),
    Buffer.from([0x21, 0xfe, text.length]),
    text,
    Buffer.from([0]),
    gif.subarray(start),
  ]);
}

/**
 * A short WebM video made with ffmpeg, with a sound track and a title tag so
 * a test can see both removed. Null when ffmpeg is not installed here.
 */
export function makeWebm(options: { width?: number; height?: number; seconds?: number } = {}): Buffer | null {
  const { width = 320, height = 180, seconds = 1 } = options;
  const directory = mkdtempSync(join(tmpdir(), "refract-test-video-"));
  const output = join(directory, "clip.webm");
  try {
    const result = spawnSync(
      process.env.FFMPEG_PATH?.trim() || "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        `testsrc=size=${width}x${height}:rate=10`,
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440",
        "-t",
        String(seconds),
        "-c:v",
        "libvpx-vp9",
        "-deadline",
        "realtime",
        "-c:a",
        "libopus",
        "-metadata",
        "title=recorded-at-home",
        "-y",
        output,
      ],
      { windowsHide: true },
    );
    return result.status === 0 ? readFileSync(output) : null;
  } catch {
    return null;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** What ffprobe reports about a video's streams: codec type and size of each. */
export function probeStreams(video: Buffer): { type: string; width?: number; height?: number }[] {
  const directory = mkdtempSync(join(tmpdir(), "refract-test-probe-"));
  const input = join(directory, "probe.webm");
  try {
    writeFileSync(input, video);
    const result = spawnSync(
      process.env.FFPROBE_PATH?.trim() || "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_streams", input],
      { windowsHide: true },
    );
    return (JSON.parse(result.stdout.toString()).streams ?? []).map((stream: any) => ({
      type: stream.codec_type,
      width: stream.width,
      height: stream.height,
    }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** upload bytes as pending media the way current clients do */
export async function uploadBinary(
  baseUrl: string,
  token: string,
  mediaType: string,
  filename: string,
  bytes: Buffer,
  mimeType = "image/png",
  crop?: string,
): Promise<{ status: number; json: any }> {
  const query = new URLSearchParams({ mediaType, filename, mimeType, ...(crop ? { crop } : {}) });
  const response = await fetch(`${baseUrl}/media/pending?${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    body: bytes,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}
