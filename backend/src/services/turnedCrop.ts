import {
  type ICropRect,
  imageRotationVector,
  normalizeImageRotation,
  rotatedCropCorners,
  rotatedCropCoverage,
  rotatedPointToSource,
} from "@refract-chat/sdk";
import { ApplicationError } from "../lib/applicationError";

/**
 * Cutting a crop out of a picture its owner turned while framing it.
 *
 * The crop is measured in the box around the turned picture (the SDK's
 * `rotatedImageSize`). Turning a whole photo to take a small piece of it would
 * hold the turned photo in memory, so only the part of the picture the crop
 * can show is turned, scaled down first when the result will be small anyway.
 */
interface Size {
  width: number;
  height: number;
}

interface Rect extends Size {
  x: number;
  y: number;
}

export interface TurnedCropPlan {
  /** degrees clockwise, within one turn; never 0 */
  rotation: number;
  /** the part of the unturned picture the crop can show */
  region: { left: number; top: number; width: number; height: number };
  /** the crop's centre, from the region's centre, in the picture's unturned pixels */
  offset: { x: number; y: number };
  /** whether the whole crop lies on the picture, or blank space shows around it */
  covered: boolean;
}

/** pixels past the picture's edge that still count as on it, for rounding in the browser */
const EDGE_TOLERANCE = 2;

/**
 * Checks a turned crop and finds what it needs from the picture. The crop may
 * reach past the picture, leaving blank space there, but must take in some of
 * it. `padding` says the crop is a banner's, for the wording of a refusal.
 * `margin` is how many of the picture's pixels to take beyond the crop on
 * each side: turning blends neighbouring pixels, and the cut edge of the
 * region must stay out of what the crop shows.
 */
export function planTurnedCrop(
  crop: ICropRect,
  source: Size,
  options: { padding: boolean; margin?: number },
): TurnedCropPlan {
  const margin = Math.max(1, Math.ceil(options.margin ?? 1));
  const rotation = normalizeImageRotation(crop.rotation);
  const limit = 16 * Math.max(source.width, source.height);
  if (
    ![crop.x, crop.y, crop.width, crop.height].every(Number.isSafeInteger) ||
    crop.width < 1 ||
    crop.height < 1 ||
    Math.abs(crop.x) > limit ||
    Math.abs(crop.y) > limit ||
    crop.width > limit ||
    crop.height > limit
  ) {
    throw new ApplicationError(
      "invalid_parameters",
      options.padding
        ? "That banner frame is too large. Zoom in before saving."
        : `That crop starts outside the picture, which is ${source.width}×${source.height} pixels.`,
    );
  }
  const coverage = rotatedCropCoverage({ ...crop, rotation }, source, EDGE_TOLERANCE);
  if (coverage === "outside") {
    throw new ApplicationError(
      "invalid_parameters",
      `That crop starts outside the picture, which is ${source.width}×${source.height} pixels.`,
    );
  }

  const corners = rotatedCropCorners({ ...crop, rotation }, source);
  const left = Math.max(0, Math.floor(Math.min(...corners.map((corner) => corner.x))) - margin);
  const top = Math.max(0, Math.floor(Math.min(...corners.map((corner) => corner.y))) - margin);
  const right = Math.min(source.width, Math.ceil(Math.max(...corners.map((corner) => corner.x))) + margin);
  const bottom = Math.min(source.height, Math.ceil(Math.max(...corners.map((corner) => corner.y))) + margin);
  if (right <= left || bottom <= top) {
    throw new ApplicationError(
      "invalid_parameters",
      `That crop starts outside the picture, which is ${source.width}×${source.height} pixels.`,
    );
  }
  const centre = rotatedPointToSource({ x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 }, source, rotation);
  return {
    rotation,
    region: { left, top, width: right - left, height: bottom - top },
    offset: { x: centre.x - (left + right) / 2, y: centre.y - (top + bottom) / 2 },
    covered: coverage === "inside",
  };
}

/**
 * Where the crop sits on the plan's region once that has been scaled by
 * `scale` and turned into a picture of the size `turned`. Turning rounds its
 * box to whole pixels in its own way, so this counts from the centre.
 */
export function turnedCropRect(plan: TurnedCropPlan, crop: Size, scale: { x: number; y: number }, turned: Size): Rect {
  const { cos, sin } = imageRotationVector(plan.rotation);
  const x = plan.offset.x * scale.x;
  const y = plan.offset.y * scale.y;
  // a turned picture has no separate horizontal and vertical scale; they differ only by rounding
  const size = (scale.x + scale.y) / 2;
  const width = crop.width * size;
  const height = crop.height * size;
  return {
    x: turned.width / 2 + (x * cos - y * sin) - width / 2,
    y: turned.height / 2 + (x * sin + y * cos) - height / 2,
    width,
    height,
  };
}

/**
 * How to make a `target`-sized frame from the turned picture: the part to
 * take, the size to draw it at, and the blank space to add around it. Without
 * `padding` the part taken is stretched over the whole frame, which hides the
 * odd pixel lost to rounding at an edge.
 */
export function composeTurnedCrop(rect: Rect, turned: Size, target: Size, padding: boolean) {
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(turned.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(turned.height, Math.ceil(rect.y + rect.height));
  if (right <= left || bottom <= top) {
    throw new ApplicationError("invalid_parameters", "That crop starts outside the picture.");
  }
  const extract = { left, top, width: right - left, height: bottom - top };
  if (!padding) {
    return {
      extract,
      resize: { width: target.width, height: target.height, fit: "fill" as const },
      extend: { left: 0, top: 0, right: 0, bottom: 0 },
      padded: false,
    };
  }
  const horizontal = target.width / rect.width;
  const vertical = target.height / rect.height;
  const x = Math.min(target.width - 1, Math.max(0, Math.round((left - rect.x) * horizontal)));
  const y = Math.min(target.height - 1, Math.max(0, Math.round((top - rect.y) * vertical)));
  const width = Math.min(target.width - x, Math.max(1, Math.round(extract.width * horizontal)));
  const height = Math.min(target.height - y, Math.max(1, Math.round(extract.height * vertical)));
  const extend = { left: x, top: y, right: target.width - x - width, bottom: target.height - y - height };
  return {
    extract,
    resize: { width, height, fit: "fill" as const },
    extend,
    padded: extend.left > 0 || extend.top > 0 || extend.right > 0 || extend.bottom > 0,
  };
}
