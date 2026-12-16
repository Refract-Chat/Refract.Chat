import sharp from "sharp";
import {
  ICropRect,
  IMediaType,
  MediaType,
  MAX_PROFILE_IMAGE_DIMENSION,
  MAX_PROFILE_IMAGE_PIXELS,
  normalizeImageRotation,
} from "@refract-chat/sdk";

import { ApplicationError } from "../lib/applicationError";
import { isBannerType, planBannerCrop } from "./bannerCrop";
import { composeTurnedCrop, planTurnedCrop, turnedCropRect } from "./turnedCrop";

/**
 * Picture uploads checked and cleaned here: everything shown on a profile,
 * and a server's own pictures. A server icon used to be stored exactly as it
 * was sent, whatever its bytes were and with a photo's location still in it.
 */
export const PROFILE_IMAGE_TYPES: readonly IMediaType[] = [
  MediaType.USER_ICON,
  MediaType.USER_BANNER,
  MediaType.SERVER_ICON,
  MediaType.SERVER_BANNER,
  MediaType.USER_BACKGROUND,
  MediaType.BADGE_ICON,
];

/** formats sharp reports, and the extension each is stored under */
const FORMAT_EXTENSIONS: Record<string, string> = {
  jpeg: "jpg",
  png: "png",
  webp: "webp",
  gif: "gif",
  avif: "avif",
};

/**
 * A frame larger than this is refused rather than decoded. Generous, because
 * pictures are cropped and scaled down to PROFILE_IMAGE_OUTPUT anyway, and
 * phone photos are large; MAX_PROFILE_IMAGE_PIXELS still bounds the decoding work.
 */
export { MAX_PROFILE_IMAGE_DIMENSION } from "@refract-chat/sdk";

/**
 * The largest each kind of picture is stored at. Anything bigger is scaled
 * down to fit, keeping its shape: nobody's avatar needs to be sent to every
 * member list as a 4000px photo.
 */
export const PROFILE_IMAGE_OUTPUT: Partial<Record<IMediaType, { width: number; height: number }>> = {
  [MediaType.USER_ICON]: { width: 1024, height: 1024 },
  [MediaType.USER_BANNER]: { width: 2400, height: 800 },
  [MediaType.SERVER_ICON]: { width: 1024, height: 1024 },
  [MediaType.SERVER_BANNER]: { width: 2400, height: 800 },
  [MediaType.USER_BACKGROUND]: { width: 1200, height: 3000 },
  [MediaType.BADGE_ICON]: { width: 256, height: 256 },
};

const KIND_NAMES: Partial<Record<IMediaType, string>> = {
  [MediaType.USER_ICON]: "Profile pictures",
  [MediaType.USER_BANNER]: "Banners",
  [MediaType.SERVER_ICON]: "Server icons",
  [MediaType.SERVER_BANNER]: "Banners",
  [MediaType.USER_BACKGROUND]: "Profile backgrounds",
  [MediaType.BADGE_ICON]: "Badge pictures",
};

// an optional fifth number turns the picture first: degrees clockwise, to two decimal places
const CROP_PATTERN = /^(\d{1,5}),(\d{1,5}),(\d{1,5}),(\d{1,5})(?:,(-?\d{1,3}(?:\.\d{1,2})?))?$/;
const BANNER_CROP_PATTERN = /^(-?\d{1,6}),(-?\d{1,6}),(\d{1,6}),(\d{1,6})(?:,(-?\d{1,3}(?:\.\d{1,2})?))?$/;

/**
 * How many pixels turning a picture may hold in memory at once. The part of
 * the picture being turned is scaled down to fit, and so are an animation's
 * frames, which are all kept until they are joined again. An animation's
 * frames are also read this many pixels at a time.
 */
const TURN_PIXEL_BUDGET = 16 * 1024 * 1024;
/** how many pixels from an edge turning blends that edge into what is beyond it */
const TURN_BLEND = 4;
/**
 * How many frames an animation may have and still be turned. Its frames are
 * decoded together, so the pixels in them cost what cropping them does, and
 * MAX_PROFILE_IMAGE_PIXELS bounds that. But sharp turns one frame at a time,
 * and each costs a fixed amount however small it is, which only a count
 * bounds: a GIF of a few hundred kilobytes can hold thousands of tiny frames.
 * This many frames of noise, the most work a frame can be, took about five
 * seconds to turn when measured, under twice what cropping them took.
 */
export const TURN_ANIMATION_FRAMES = 1000;
/**
 * How hard the GIF encoder works on turned frames, from 1 to 10. They have no
 * palette to keep, as a cropped GIF's frames do, so it works a new one out for
 * every frame, and that is most of what turning a GIF costs. At 4 it took a
 * third to a sixth of the time sharp's usual 7 does when measured, for about a
 * decibel less of the frames' detail; below 4 it gained little more.
 */
const TURN_GIF_EFFORT = 4;
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

function unreadable(): ApplicationError {
  return new ApplicationError(
    "invalid_parameters",
    "That file isn't a picture we can use. Choose a PNG, JPEG, GIF, WebP or AVIF image.",
  );
}

/** "x,y,width,height" or "x,y,width,height,rotation" from an upload's query, or null for a value that is not one */
export function parseCrop(value: unknown, allowPadding = false): ICropRect | null {
  if (typeof value !== "string") return null;
  const match = (allowPadding ? BANNER_CROP_PATTERN : CROP_PATTERN).exec(value);
  if (!match) return null;
  const [x, y, width, height] = match.slice(1, 5).map(Number);
  if (width < 1 || height < 1) return null;
  const rotation = match[5] === undefined ? 0 : normalizeImageRotation(Number(match[5]));
  return { x, y, width, height, ...(rotation ? { rotation } : {}) };
}

function encodeStill(image: sharp.Sharp, format: string | undefined): sharp.Sharp {
  return format === "jpeg"
    ? image.jpeg({ quality: 92, mozjpeg: true })
    : format === "png"
      ? image.png()
      : format === "webp"
        ? image.webp({ quality: 92 })
        : format === "gif"
          ? image.gif()
          : image.avif({ quality: 70 });
}

/**
 * Checks and cleans profile pictures before they are stored.
 *
 * The extension and MIME type an upload claims are only hints; this looks at
 * the bytes. A file that is not really an image in an accepted format is
 * refused, so is an animation when the instance has turned animated pictures
 * off, and so is anything too large to decode safely.
 *
 * A crop keeps the part of the picture its owner framed when choosing it, in
 * the picture's pixels once turned the right way up. Animations are cropped
 * frame by frame, so they keep moving. A crop may also turn the picture by
 * any angle first, as its owner did while framing it.
 *
 * Every picture is re-encoded, a still in its own format and an animation as
 * a GIF or WebP, which applies the EXIF orientation and drops the rest of the
 * metadata - camera details and, from phones, the location a photo was taken
 * - that would otherwise be served to everyone who sees the picture. It also
 * means nothing is stored that has not been decoded in full: an animation
 * that was not cropped used to be kept exactly as it was sent, comments,
 * anything after its last frame and all, and at whatever size it came.
 */
export default class ProfileImageService {
  static isProfileImageType(mediaType: IMediaType): boolean {
    return PROFILE_IMAGE_TYPES.includes(mediaType);
  }

  static async prepare(
    buffer: Buffer,
    mediaType: IMediaType,
    options: { animatedAllowed: boolean; allowedExtensions: string[]; crop?: ICropRect | null },
  ): Promise<{ buffer: Buffer; extension: string }> {
    let metadata: sharp.Metadata;
    try {
      metadata = await sharp(buffer, { animated: true, limitInputPixels: MAX_PROFILE_IMAGE_PIXELS }).metadata();
    } catch {
      throw unreadable();
    }

    // sharp reports AVIF as its HEIF container
    const format = metadata.format === "heif" && metadata.compression === "av1" ? "avif" : metadata.format;
    const extension = format ? FORMAT_EXTENSIONS[format] : undefined;
    const allowed =
      extension &&
      (options.allowedExtensions.includes(extension) ||
        (extension === "jpg" && options.allowedExtensions.includes("jpeg")));
    if (!extension || !allowed) throw unreadable();

    const width = metadata.width ?? 0;
    const height = metadata.pageHeight ?? metadata.height ?? 0;
    if (width < 1 || height < 1) throw unreadable();
    if (width > MAX_PROFILE_IMAGE_DIMENSION || height > MAX_PROFILE_IMAGE_DIMENSION) {
      throw new ApplicationError(
        "invalid_parameters",
        `${KIND_NAMES[mediaType] ?? "Pictures"} can be at most ${MAX_PROFILE_IMAGE_DIMENSION}×${MAX_PROFILE_IMAGE_DIMENSION} pixels; this one is ${width}×${height}.`,
      );
    }

    const animated = (metadata.pages ?? 1) > 1;
    if (animated && !options.animatedAllowed) {
      throw new ApplicationError(
        "invalid_parameters",
        "Animated pictures are turned off on this instance. Choose a still image.",
      );
    }

    // a quarter turn from EXIF swaps the sides a crop is measured against
    const turned = !animated && (metadata.orientation ?? 1) >= 5;
    const output = PROFILE_IMAGE_OUTPUT[mediaType];
    const rotation = normalizeImageRotation(options.crop?.rotation);
    if (options.crop && rotation && output) {
      try {
        return await this.prepareTurned(
          buffer,
          { ...options.crop, rotation },
          {
            mediaType,
            format,
            extension,
            output,
            source: { width: turned ? height : width, height: turned ? width : height },
            pages: metadata.pages ?? 1,
            delay: metadata.delay,
            loop: metadata.loop,
          },
        );
      } catch (error) {
        if (error instanceof ApplicationError) throw error;
        throw unreadable();
      }
    }
    const bannerCrop =
      options.crop && isBannerType(mediaType)
        ? planBannerCrop(options.crop, { width: turned ? height : width, height: turned ? width : height }, output!, {
            pages: metadata.pages ?? 1,
            maxPixels: MAX_PROFILE_IMAGE_PIXELS,
          })
        : null;
    const crop =
      options.crop && !bannerCrop ? this.fitCrop(options.crop, turned ? height : width, turned ? width : height) : null;
    const fit = output
      ? { width: output.width, height: output.height, fit: "inside" as const, withoutEnlargement: true }
      : null;

    try {
      if (animated) {
        let frames = sharp(buffer, { animated: true, limitInputPixels: MAX_PROFILE_IMAGE_PIXELS });
        if (bannerCrop)
          frames = frames
            .ensureAlpha()
            .extract(bannerCrop.extract)
            .resize(bannerCrop.resize)
            .extend({ ...bannerCrop.extend, background: { r: 0, g: 0, b: 0, alpha: 0 } });
        else {
          if (crop) frames = frames.extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height });
          if (fit) frames = frames.resize(fit);
        }
        // GIFs stay GIFs; other animations are written as WebP, which sharp animates everywhere
        if (format === "gif") return { buffer: await frames.gif().toBuffer(), extension: "gif" };
        return { buffer: await frames.webp({ quality: 90 }).toBuffer(), extension: "webp" };
      }

      let image = sharp(buffer, { limitInputPixels: MAX_PROFILE_IMAGE_PIXELS }).rotate();
      if (bannerCrop)
        image = image
          .ensureAlpha()
          .extract(bannerCrop.extract)
          .resize(bannerCrop.resize)
          .extend({ ...bannerCrop.extend, background: { r: 0, g: 0, b: 0, alpha: 0 } });
      else {
        if (crop) image = image.extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height });
        if (fit) image = image.resize(fit);
      }
      // JPEG cannot carry transparent space around a reframed banner.
      if (format === "jpeg" && bannerCrop?.padded) return { buffer: await image.png().toBuffer(), extension: "png" };
      return { buffer: await encodeStill(image, format).toBuffer(), extension };
    } catch {
      throw unreadable();
    }
  }

  /**
   * A crop of a picture turned by any angle: cut out the part of the picture
   * the crop can show, turn that, then take the crop from it.
   *
   * Sharp turns one still at a time, so an animation is turned frame by frame
   * and joined again, keeping its timing. Its frames are cut out together,
   * though, in as few decodes as fit TURN_PIXEL_BUDGET: reading one frame of a
   * GIF or WebP means decoding every frame before it, so reading them one by
   * one made the work grow with the square of the frame count.
   */
  private static async prepareTurned(
    buffer: Buffer,
    crop: ICropRect & { rotation: number },
    picture: {
      mediaType: IMediaType;
      format: string | undefined;
      extension: string;
      output: { width: number; height: number };
      source: { width: number; height: number };
      pages: number;
      delay?: number[];
      loop?: number;
    },
  ): Promise<{ buffer: Buffer; extension: string }> {
    const { format, output, pages } = picture;
    const banner = isBannerType(picture.mediaType);
    if (pages > TURN_ANIMATION_FRAMES) {
      throw new ApplicationError(
        "invalid_parameters",
        `Animations of at most ${TURN_ANIMATION_FRAMES} frames can be turned; this one has ${pages}. Straighten it, or choose a shorter one.`,
      );
    }

    // stored no larger than this kind of picture is kept at, and an animation's frames within the budget together
    const fit = Math.min(
      1,
      output.width / crop.width,
      output.height / crop.height,
      Math.sqrt(TURN_PIXEL_BUDGET / (pages * crop.width * crop.height)),
    );
    const target = {
      width: Math.max(1, Math.floor(crop.width * fit)),
      height: Math.max(1, Math.floor(crop.height * fit)),
    };
    // turned at up to twice the stored size, so scaling it down afterwards has detail to work with
    const scaleFor = (region: { width: number; height: number }) =>
      Math.min(1, fit * 2, Math.sqrt(TURN_PIXEL_BUDGET / (2 * region.width * region.height)));
    // the cut edges of the region stay TURN_BLEND turned pixels clear of the crop, however far it is scaled down
    let plan = planTurnedCrop(crop, picture.source, { padding: banner, margin: TURN_BLEND / Math.min(1, fit * 2) });
    let working = scaleFor(plan.region);
    if (working < Math.min(1, fit * 2)) {
      plan = planTurnedCrop(crop, picture.source, { padding: banner, margin: TURN_BLEND / working });
      working = scaleFor(plan.region);
    }
    const size = {
      width: Math.max(1, Math.round(plan.region.width * working)),
      height: Math.max(1, Math.round(plan.region.height * working)),
    };
    const scale = { x: size.width / plan.region.width, y: size.height / plan.region.height };
    const raw = (info: sharp.OutputInfo) => ({
      raw: { width: info.width, height: info.height, channels: info.channels },
    });

    // A crop that reaches past the turned picture keeps the blank space there, as a banner's does.
    const padding = banner || !plan.covered;
    // A crop wholly on the picture has no blank space to blend its edges
    // into: they are repeated outwards, which leaves the centre where it was.
    const blend = padding ? 0 : TURN_BLEND;
    const cut = { width: size.width + 2 * blend, height: size.height + 2 * blend, channels: 4 as const };
    const cutBytes = cut.width * cut.height * cut.channels;
    /** `count` frames from `first` on, each cut to the plan's region and scaled, one after another */
    const read = async (first: number, count: number): Promise<Buffer> => {
      let pieces = sharp(buffer, { page: first, pages: count, limitInputPixels: MAX_PROFILE_IMAGE_PIXELS });
      // only stills carry an EXIF orientation that the crop was measured against
      if (pages === 1) pieces = pieces.autoOrient();
      pieces = pieces.extract(plan.region).resize({ ...size, fit: "fill" });
      if (blend) pieces = pieces.extend({ top: blend, bottom: blend, left: blend, right: blend, extendWith: "copy" });
      const frames = await pieces.ensureAlpha().raw().toBuffer();
      if (frames.length !== count * cutBytes) throw unreadable();
      return frames;
    };
    const turn = (frame: Buffer) => sharp(frame, { raw: cut }).rotate(plan.rotation, { background: TRANSPARENT });

    const perRead = Math.max(1, Math.floor(TURN_PIXEL_BUDGET / (cut.width * cut.height)));
    let frames = await read(0, Math.min(perRead, pages));
    // Sharp reports the turned size only once it has turned something, and it
    // is the same for every frame, so the first is turned on its own to learn it.
    const first = await turn(frames.subarray(0, cutBytes)).raw().toBuffer({ resolveWithObject: true });
    const composed = composeTurnedCrop(turnedCropRect(plan, crop, scale, first.info), first.info, target, padding);
    const take = (turned: sharp.Sharp) =>
      turned
        .extract(composed.extract)
        .resize(composed.resize)
        .extend({ ...composed.extend, background: TRANSPARENT });

    if (pages === 1) {
      const image = take(sharp(first.data, raw(first.info)));
      // JPEG cannot carry the blank space around a turned banner.
      if (format === "jpeg" && (!plan.covered || composed.padded)) {
        return { buffer: await image.png().toBuffer(), extension: "png" };
      }
      return { buffer: await encodeStill(image, format).toBuffer(), extension: picture.extension };
    }

    const frameBytes = target.width * target.height * 4;
    const turned = Buffer.allocUnsafe(pages * frameBytes);
    for (let page = 0, start = 0; page < pages; page++) {
      if (page - start === perRead) {
        start = page;
        frames = await read(start, Math.min(perRead, pages - start));
      }
      const frame = frames.subarray((page - start) * cutBytes, (page - start + 1) * cutBytes);
      const made = await take(page === 0 ? sharp(first.data, raw(first.info)) : turn(frame))
        .raw()
        .toBuffer();
      if (made.length !== frameBytes) throw unreadable();
      made.copy(turned, page * frameBytes);
    }
    const timing = {
      ...(picture.delay?.length === pages ? { delay: picture.delay } : {}),
      ...(picture.loop !== undefined ? { loop: picture.loop } : {}),
    };
    const joined = sharp(turned, {
      raw: { width: target.width, height: target.height * pages, channels: 4, pageHeight: target.height },
    });
    // GIFs stay GIFs; other animations are written as WebP, which sharp animates everywhere
    if (format === "gif") {
      return { buffer: await joined.gif({ effort: TURN_GIF_EFFORT, ...timing }).toBuffer(), extension: "gif" };
    }
    return { buffer: await joined.webp({ quality: 90, ...timing }).toBuffer(), extension: "webp" };
  }

  /**
   * A crop inside the picture: one reaching a pixel or two past an edge, as
   * rounding in the browser can, is trimmed; one starting outside is refused.
   */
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
        `That crop starts outside the picture, which is ${width}×${height} pixels.`,
      );
    }
    return {
      x: crop.x,
      y: crop.y,
      width: Math.min(crop.width, width - crop.x),
      height: Math.min(crop.height, height - crop.y),
    };
  }
}
