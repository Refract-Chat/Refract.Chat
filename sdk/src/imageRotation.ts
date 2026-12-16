import type { ICropRect } from "./types/index.js";

/**
 * Turning a picture before cropping it. The client that frames an upload and
 * the server that cuts it must agree on where a crop sits once the picture
 * is turned, so both measure it with these.
 *
 * A turn is clockwise, in degrees, about the picture's centre. The turned
 * picture sits in the middle of a box just large enough to hold it, and a
 * crop with a rotation counts its x and y from that box's top-left corner.
 */
export interface IImageSize {
  width: number;
  height: number;
}

export interface IImagePoint {
  x: number;
  y: number;
}

/** Degrees in [0, 360), to two decimal places. Anything that is not a finite number is no turn. */
export function normalizeImageRotation(degrees: unknown): number {
  if (typeof degrees !== "number" || !Number.isFinite(degrees)) return 0;
  const turned = Math.round((((degrees % 360) + 360) % 360) * 100) / 100;
  return turned >= 360 ? 0 : turned;
}

/** Cosine and sine of a turn, exact for quarter turns so they add no stray fraction of a pixel. */
export function imageRotationVector(degrees: unknown): { cos: number; sin: number } {
  const rotation = normalizeImageRotation(degrees);
  if (rotation % 90 === 0) {
    const quarter = rotation / 90;
    return { cos: [1, 0, -1, 0][quarter], sin: [0, 1, 0, -1][quarter] };
  }
  const radians = (rotation * Math.PI) / 180;
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

/** The exact box around a turned picture, before it is rounded to whole pixels. */
export function rotatedImageBounds(source: IImageSize, degrees: unknown): IImageSize {
  const { cos, sin } = imageRotationVector(degrees);
  return {
    width: source.width * Math.abs(cos) + source.height * Math.abs(sin),
    height: source.width * Math.abs(sin) + source.height * Math.abs(cos),
  };
}

/** The whole-pixel box around a turned picture: what a crop with a rotation is measured in. */
export function rotatedImageSize(source: IImageSize, degrees: unknown): IImageSize {
  const bounds = rotatedImageBounds(source, degrees);
  // floating-point dust must not add a pixel to a box that is a whole number of them
  return {
    width: Math.max(1, Math.ceil(bounds.width - 1e-6)),
    height: Math.max(1, Math.ceil(bounds.height - 1e-6)),
  };
}

/** A point in the turned picture's box, as a point in the picture's own, unturned pixels. */
export function rotatedPointToSource(point: IImagePoint, source: IImageSize, degrees: unknown): IImagePoint {
  const { cos, sin } = imageRotationVector(degrees);
  const box = rotatedImageSize(source, degrees);
  const x = point.x - box.width / 2;
  const y = point.y - box.height / 2;
  return { x: x * cos + y * sin + source.width / 2, y: -x * sin + y * cos + source.height / 2 };
}

/** A point in the picture's own pixels, as a point in its turned box. */
export function sourcePointToRotated(point: IImagePoint, source: IImageSize, degrees: unknown): IImagePoint {
  const { cos, sin } = imageRotationVector(degrees);
  const box = rotatedImageSize(source, degrees);
  const x = point.x - source.width / 2;
  const y = point.y - source.height / 2;
  return { x: x * cos - y * sin + box.width / 2, y: x * sin + y * cos + box.height / 2 };
}

/** The four corners of a crop, in the picture's own unturned pixels. */
export function rotatedCropCorners(crop: ICropRect, source: IImageSize): IImagePoint[] {
  return [
    { x: crop.x, y: crop.y },
    { x: crop.x + crop.width, y: crop.y },
    { x: crop.x + crop.width, y: crop.y + crop.height },
    { x: crop.x, y: crop.y + crop.height },
  ].map((corner) => rotatedPointToSource(corner, source, crop.rotation));
}

/**
 * How much of a crop lies on the picture itself: all of it, some of it, or
 * none. The box around a turned picture has empty corners, so a crop can sit
 * inside the box and still take in nothing, or blank space. `tolerance` is
 * how many pixels past an edge still count as inside, for rounding.
 */
export function rotatedCropCoverage(
  crop: ICropRect,
  source: IImageSize,
  tolerance = 0,
): "inside" | "partial" | "outside" {
  const corners = rotatedCropCorners(crop, source);
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  if (
    Math.min(...xs) >= -tolerance &&
    Math.max(...xs) <= source.width + tolerance &&
    Math.min(...ys) >= -tolerance &&
    Math.max(...ys) <= source.height + tolerance
  ) {
    return "inside";
  }
  // two rectangles are apart exactly when one of their four edge directions separates them
  const box = rotatedImageSize(source, crop.rotation);
  const apart =
    Math.max(...xs) <= 0 ||
    Math.min(...xs) >= source.width ||
    Math.max(...ys) <= 0 ||
    Math.min(...ys) >= source.height ||
    crop.x + crop.width <= 0 ||
    crop.x >= box.width ||
    crop.y + crop.height <= 0 ||
    crop.y >= box.height;
  return apart ? "outside" : "partial";
}
