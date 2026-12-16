/**
 * Which codec a screen share is encoded with. Automatic picks H.264 where this
 * device has a hardware encoder for it at the chosen size and frame rate
 * (MediaFoundation on Windows, VideoToolbox on macOS, VA-API on some Linux
 * setups), and VP8 elsewhere. A hardware encoder keeps 1080p60 and 1440p60
 * smooth where a software one runs out of processor.
 *
 * VP9 and AV1 are only ever picked by hand. Under end-to-end encryption
 * livekit sends no fallback codec, so a viewer whose device cannot decode them
 * would get no picture; H.264 and VP8 every viewer can decode.
 *
 * The voice server has the last word: it only takes the codecs its
 * `enabled_codecs` lists, and livekit quietly publishes with the first of those
 * when the chosen one is not among them.
 *
 * Kept free of livekit so the unit tests can load it; its own VP9/AV1 checks
 * are passed in.
 */

export type PublishCodec = "vp8" | "h264" | "vp9" | "av1";
export type ScreenShareCodec = "auto" | PublishCodec;

export const SCREEN_SHARE_CODECS: ReadonlyArray<{ id: PublishCodec; label: string; mimeType: string }> = [
  { id: "vp8", label: "VP8", mimeType: "video/vp8" },
  { id: "h264", label: "H.264", mimeType: "video/h264" },
  { id: "vp9", label: "VP9", mimeType: "video/vp9" },
  { id: "av1", label: "AV1", mimeType: "video/av1" },
];

/** codecs some viewers' devices may be unable to decode */
export const LIMITED_DECODE_CODECS: ReadonlySet<PublishCodec> = new Set(["vp9", "av1"]);

export const codecLabel = (codec: PublishCodec): string =>
  SCREEN_SHARE_CODECS.find((entry) => entry.id === codec)?.label ?? codec;

/** a stored choice, with anything unrecognised taken as automatic */
export const normalizeScreenShareCodec = (value: unknown): ScreenShareCodec =>
  value === "auto" || SCREEN_SHARE_CODECS.some((entry) => entry.id === value) ? (value as ScreenShareCodec) : "auto";

/**
 * The codecs that can be published from the video codecs this browser
 * encodes (RTCRtpSender.getCapabilities). VP9 and AV1 also need livekit's own
 * say-so, as some browsers list them but cannot publish them.
 */
export function publishableCodecs(
  mimeTypes: Iterable<string>,
  livekit: { vp9: boolean; av1: boolean },
): PublishCodec[] {
  const encodes = new Set([...mimeTypes].map((mimeType) => mimeType.toLowerCase()));
  return SCREEN_SHARE_CODECS.filter(
    (entry) =>
      (entry.id === "vp8" || encodes.has(entry.mimeType)) &&
      (entry.id !== "vp9" || livekit.vp9) &&
      (entry.id !== "av1" || livekit.av1),
  ).map((entry) => entry.id);
}

/** the codecs this browser can publish a share with; VP8 always, as livekit falls back to it */
export function encodableCodecs(livekit: { vp9: boolean; av1: boolean }): PublishCodec[] {
  const capabilities =
    typeof RTCRtpSender !== "undefined" && RTCRtpSender.getCapabilities ? RTCRtpSender.getCapabilities("video") : null;
  return publishableCodecs(capabilities?.codecs.map((codec) => codec.mimeType) ?? [], livekit);
}

/** what the browser says of encoding H.264 for a call at the share's size and rate */
export interface EncodingSupport {
  supported: boolean;
  powerEfficient: boolean;
}

/** what automatic means here: H.264 where it is encoded in hardware, else VP8 */
export interface AutoCodec {
  codec: PublishCodec;
  hardware: boolean;
}

export function pickAutoCodec(h264: EncodingSupport | null, encodable: readonly PublishCodec[]): AutoCodec {
  const hardware = !!h264?.supported && !!h264.powerEfficient && encodable.includes("h264");
  return hardware ? { codec: "h264", hardware: true } : { codec: "vp8", hardware: false };
}

export interface ShareEncoding {
  width: number;
  height: number;
  frameRate: number;
  /** bits per second */
  bitrate: number;
}

/** the answers so far, by size, rate and bitrate; a device's encoders do not change while the page is open */
const autoCodecs = new Map<string, Promise<AutoCodec>>();

/** what automatic picks for a share of this size, rate and bitrate on this device */
export function resolveAutoCodec(encoding: ShareEncoding, encodable: readonly PublishCodec[]): Promise<AutoCodec> {
  const key = `${encoding.width}x${encoding.height}@${encoding.frameRate}:${encoding.bitrate}:${encodable.join(",")}`;
  let resolved = autoCodecs.get(key);
  if (!resolved) {
    const capabilities = typeof navigator !== "undefined" ? navigator.mediaCapabilities : undefined;
    resolved = (
      capabilities?.encodingInfo
        ? capabilities
            .encodingInfo({
              type: "webrtc",
              video: {
                contentType: "video/H264",
                width: encoding.width,
                height: encoding.height,
                framerate: encoding.frameRate,
                bitrate: encoding.bitrate,
              },
            })
            .catch(() => null)
        : Promise.resolve(null)
    ).then((info) => pickAutoCodec(info, encodable));
    autoCodecs.set(key, resolved);
  }
  return resolved;
}

/** the codec a share is published with: the one chosen, if this browser can encode it, else automatic's */
export async function shareCodec(
  choice: ScreenShareCodec,
  encoding: ShareEncoding,
  encodable: readonly PublishCodec[],
): Promise<PublishCodec> {
  if (choice !== "auto" && encodable.includes(choice)) return choice;
  return (await resolveAutoCodec(encoding, encodable)).codec;
}
