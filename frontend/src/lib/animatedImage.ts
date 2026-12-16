/**
 * How an animated GIF or WebP plays, read from its own bytes, so a message's
 * GIF can stop after a few times through and any animated image can pause on
 * the frame it reached (AnimatedImage). An <img> says nothing about the
 * animation it is running.
 *
 * Only the frame delays are read: the GIF's graphic control extensions and
 * the WebP's ANMF chunks. Nothing is decoded.
 */

export interface AnimationTiming {
  /** how long each frame shows, in milliseconds, as browsers play it */
  frames: number[];
  /** one time through */
  total: number;
}

// Browsers play a frame of 10ms or less for 100ms, since files asking for 0
// mean "as fast as you can" and would otherwise flash.
const MIN_FRAME_MS = 10;
const SHORT_FRAME_MS = 100;
const MAX_TIMING_FRAMES = 10_000;
const playedFor = (delay: number) => (delay <= MIN_FRAME_MS ? SHORT_FRAME_MS : delay);

const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

/** past a GIF's run of data sub-blocks, which ends with an empty one */
function skipSubBlocks(bytes: Uint8Array, at: number): number {
  while (at < bytes.length) {
    const size = bytes[at];
    at += 1 + size;
    if (size === 0) break;
  }
  return at;
}

function gifDelays(bytes: Uint8Array): number[] | null {
  if (bytes.length < 13 || ascii(bytes, 0, 3) !== "GIF") return null;
  const tableSize = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let at = 13 + tableSize(bytes[10]);
  const delays: number[] = [];
  // a graphic control extension sets the delay of the image after it
  let delay = 0;
  while (at < bytes.length) {
    const block = bytes[at++];
    if (block === 0x3b) break;
    if (block === 0x21) {
      const label = bytes[at++];
      if (label === 0xf9 && bytes[at] >= 4) delay = (bytes[at + 2] | (bytes[at + 3] << 8)) * 10;
      at = skipSubBlocks(bytes, at);
    } else if (block === 0x2c) {
      if (at + 9 > bytes.length) break;
      at += 9 + tableSize(bytes[at + 8]);
      // the LZW minimum code size, then the image data
      at = skipSubBlocks(bytes, at + 1);
      delays.push(delay);
      if (delays.length > MAX_TIMING_FRAMES) return null;
      delay = 0;
    } else {
      // damaged past here: a browser plays what came before
      break;
    }
  }
  return delays;
}

function webpDelays(bytes: Uint8Array): number[] | null {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
  const delays: number[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0;
    const payload = at + 8;
    // ANMF: x, y, width and height (three bytes each), then the duration in three
    if (ascii(bytes, at, 4) === "ANMF" && payload + 15 <= bytes.length) {
      delays.push(bytes[payload + 12] | (bytes[payload + 13] << 8) | (bytes[payload + 14] << 16));
      if (delays.length > MAX_TIMING_FRAMES) return null;
    }
    // chunks are padded to an even length
    at = payload + size + (size & 1);
  }
  // a WebP without ANMF chunks is a still picture
  return delays.length ? delays : [0];
}

/** the GIF's or WebP's timing; null for anything else, or a file with no frames */
export function animationTiming(bytes: Uint8Array): AnimationTiming | null {
  const delays = gifDelays(bytes) ?? webpDelays(bytes);
  if (!delays?.length) return null;
  const frames = delays.map(playedFor);
  return { frames, total: frames.reduce((sum, frame) => sum + frame, 0) };
}

/** which frame shows `elapsed` milliseconds after it started playing */
export function frameAt(timing: AnimationTiming, elapsed: number): number {
  let into = ((elapsed % timing.total) + timing.total) % timing.total;
  for (let index = 0; index < timing.frames.length; index++) {
    if (into < timing.frames[index]) return index;
    into -= timing.frames[index];
  }
  return timing.frames.length - 1;
}

interface LoadedAnimation {
  bytes: ArrayBuffer;
  /** the image's MIME type, for ImageDecoder */
  type: string;
  timing: AnimationTiming | null;
}

// Timing lookups retain only small frame-delay arrays. Encoded bytes are only
// cached for actual frame freezes, with a byte budget as well as an entry cap.
// A count-only cache of 200 permitted 50MB uploads could pin 10GB by itself.
const MAX_REMEMBERED = 200;
const MAX_ENCODED_BYTES = 32 * 1024 * 1024;
const MAX_READ_BYTES = 16 * 1024 * 1024;
const animations = new Map<string, LoadedAnimation>();
const timings = new Map<string, Promise<AnimationTiming | null>>();
const inFlight = new Map<string, Promise<LoadedAnimation | null>>();
const controllers = new Set<AbortController>();
let cachedBytes = 0;
let generation = 0;

/** A small semaphore keeps simultaneous high-resolution freezes from spiking memory. */
function workSlots(limit: number) {
  let running = 0;
  const waiting: Array<(release: () => void) => void> = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next(release);
    else running--;
  };
  return () => {
    if (running < limit) {
      running++;
      return Promise.resolve(release);
    }
    return new Promise<() => void>((resolve) => waiting.push(resolve));
  };
}

const fetchSlot = workSlots(4);
const decoderSlot = workSlots(2);

/** Release account-owned media bytes on sign-out or account switch. */
export function clearAnimationCache() {
  generation++;
  controllers.forEach((controller) => controller.abort());
  controllers.clear();
  animations.clear();
  timings.clear();
  inFlight.clear();
  cachedBytes = 0;
}

function remember(url: string, animation: LoadedAnimation) {
  const previous = animations.get(url);
  if (previous) cachedBytes -= previous.bytes.byteLength;
  animations.delete(url);
  animations.set(url, animation);
  cachedBytes += animation.bytes.byteLength;
  while (cachedBytes > MAX_ENCODED_BYTES || animations.size > MAX_REMEMBERED) {
    const oldest = animations.keys().next().value!;
    cachedBytes -= animations.get(oldest)!.bytes.byteLength;
    animations.delete(oldest);
  }
}

async function readBytes(response: Response): Promise<ArrayBuffer | null> {
  if (Number(response.headers.get("content-length")) > MAX_READ_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_READ_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes.buffer;
  } finally {
    reader.releaseLock();
  }
}

/**
 * The bytes of the image at `url`, or null when they cannot be read. They come
 * from the browser's cache when the image has just loaded, and the host must
 * allow them to be read (KLIPY's does).
 */
async function loadAnimation(url: string, retainBytes: boolean): Promise<LoadedAnimation | null> {
  const known = animations.get(url);
  if (known) {
    animations.delete(url);
    animations.set(url, known);
    return known;
  }
  const owner = generation;
  let loading = inFlight.get(url);
  if (!loading) {
    const request = (async () => {
      const release = await fetchSlot();
      const controller = new AbortController();
      try {
        if (owner !== generation) return null;
        controllers.add(controller);
        // Our own media may need the session; a different host never gets it.
        const response = await fetch(url, { mode: "cors", credentials: "same-origin", signal: controller.signal });
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        const bytes = await readBytes(response);
        if (!bytes || owner !== generation) return null;
        const type = response.headers.get("content-type")?.split(";")[0].trim() || "image/gif";
        return { bytes, type, timing: animationTiming(new Uint8Array(bytes)) };
      } catch {
        return null;
      } finally {
        controllers.delete(controller);
        release();
      }
    })();
    loading = request;
    inFlight.set(url, request);
    void request.finally(() => {
      if (inFlight.get(url) === request) inFlight.delete(url);
    });
  }
  const animation = await loading;
  if (owner !== generation) return null;
  if (animation && retainBytes) remember(url, animation);
  return animation;
}

/** The timing of the image at `url`, or null when it cannot be read. */
export function loadAnimationTiming(url: string): Promise<AnimationTiming | null> {
  const known = timings.get(url);
  if (known) return known;
  const timing = loadAnimation(url, false).then((animation) => animation?.timing ?? null);
  timings.set(url, timing);
  if (timings.size > MAX_REMEMBERED) timings.delete(timings.keys().next().value!);
  return timing;
}

export interface AnimationFrameSize {
  width: number;
  height: number;
}

/** Preserve the source aspect ratio without allocating full-size avatar canvases. */
export function animationFrameSize(
  width: number,
  height: number,
  shownWidth: number,
  shownHeight: number,
  pixelRatio = 1,
): AnimationFrameSize {
  const ratio = Math.max(1, Math.min(2, pixelRatio || 1));
  const shownScale = shownWidth > 0 && shownHeight > 0 ? Math.max(shownWidth / width, shownHeight / height) * ratio : 1;
  const scale = Math.min(1, shownScale, 2048 / Math.max(width, height), Math.sqrt(1_048_576 / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

/**
 * Draw one frame of the image at `url` onto `canvas`, for pausing where it is.
 * Only where the browser can decode images itself (ImageDecoder); false when
 * it cannot, and a still of the first frame has to do. The decoder lasts only
 * for this one frame.
 */
export async function drawAnimationFrame(
  canvas: HTMLCanvasElement,
  url: string,
  frameIndex: number,
  size?: AnimationFrameSize,
  signal?: AbortSignal,
): Promise<boolean> {
  if (typeof ImageDecoder === "undefined" || signal?.aborted) return false;
  const owner = generation;
  const release = await decoderSlot();
  let decoder: ImageDecoder | null = null;
  let closed = false;
  const close = () => {
    if (decoder && !closed) {
      closed = true;
      decoder.close();
    }
  };
  try {
    if (signal?.aborted || owner !== generation) return false;
    const animation = await loadAnimation(url, true);
    if (!animation || signal?.aborted || owner !== generation) return false;
    const supported = await ImageDecoder.isTypeSupported(animation.type);
    if (!supported || signal?.aborted || owner !== generation) return false;
    // without `transfer`, the decoder copies the bytes and the cached buffer stays usable
    decoder = new ImageDecoder({
      data: animation.bytes,
      type: animation.type,
      desiredWidth: size?.width,
      desiredHeight: size?.height,
    });
    signal?.addEventListener("abort", close, { once: true });
    const { image } = await decoder.decode({ frameIndex });
    try {
      if (signal?.aborted || owner !== generation) return false;
      const target = size ?? animationFrameSize(image.displayWidth, image.displayHeight, 0, 0);
      canvas.width = target.width;
      canvas.height = target.height;
      canvas.getContext("2d")?.drawImage(image, 0, 0, target.width, target.height);
    } finally {
      image.close();
    }
    return true;
  } catch {
    return false;
  } finally {
    signal?.removeEventListener("abort", close);
    close();
    release();
  }
}
