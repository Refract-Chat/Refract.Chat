import {
  imageRotationVector,
  normalizeImageRotation,
  rotatedImageBounds,
  rotatedImageSize,
  type ICropRect,
} from "@refract-chat/sdk";

export interface ImageCropSize {
  width: number;
  height: number;
}

/**
 * Where a picture sits in its frame: its scale, and the top-left corner of
 * the box around it in the frame's pixels. A turned picture's box is larger
 * than the picture and shares its centre, so turning never moves that centre.
 */
export interface ImageCropView {
  scale: number;
  x: number;
  y: number;
  /** degrees clockwise about the picture's centre; none when left out */
  rotation?: number;
}

/** Half the frame's extent along each of the turned picture's own sides. */
function frameReach(frame: ImageCropSize, rotation: number) {
  const { cos, sin } = imageRotationVector(rotation);
  return {
    x: (frame.width * Math.abs(cos) + frame.height * Math.abs(sin)) / 2,
    y: (frame.width * Math.abs(sin) + frame.height * Math.abs(cos)) / 2,
  };
}

/**
 * The scales that matter for a picture turned this far: `cover` is the
 * smallest at which the frame, centred, lies wholly on the picture, and
 * `contain` the largest at which the whole turned picture is in the frame.
 */
export function imageCropFit(source: ImageCropSize, frame: ImageCropSize, rotation = 0) {
  const turn = normalizeImageRotation(rotation);
  const box = rotatedImageBounds(source, turn);
  const reach = frameReach(frame, turn);
  return {
    cover: Math.max((reach.x * 2) / source.width, (reach.y * 2) / source.height),
    contain: Math.min(frame.width / box.width, frame.height / box.height),
  };
}

/**
 * How far the picture may be zoomed. The limits are the upright picture's, so
 * turning it never changes them or its size. Banners can shrink below contain;
 * ordinary profile pictures cannot go below the size that fills the frame upright.
 */
export function imageCropScales(source: ImageCropSize, frame: ImageCropSize, allowPadding = false) {
  const { cover, contain } = imageCropFit(source, frame);
  const maxCropDimension = 16 * Math.max(source.width, source.height);
  return {
    cover,
    contain,
    min: allowPadding
      ? Math.max(contain * 0.25, frame.width / maxCropDimension, frame.height / maxCropDimension)
      : cover,
    max: cover * 5,
  };
}

/**
 * Whether the picture is held to the frame's edges as it moves. An upright
 * picture that must fill its frame is, and so is one on a quarter turn while
 * it is large enough to. Tilted, it moves freely like a banner, and whoever
 * is framing it fills the frame themselves.
 */
function heldToFrame(
  rotation: number,
  scale: number,
  source: ImageCropSize,
  frame: ImageCropSize,
  allowPadding: boolean,
): boolean {
  if (allowPadding || rotation % 90 !== 0) return false;
  return scale >= imageCropFit(source, frame, rotation).cover - 1e-9;
}

/**
 * Move a turned picture so the frame's centre, measured along the picture's
 * own sides, stays within `limit` of the picture's centre.
 */
function clampAlongPicture(
  view: ImageCropView,
  box: ImageCropSize,
  frame: ImageCropSize,
  rotation: number,
  limit: { x: number; y: number },
): ImageCropView {
  const { cos, sin } = imageRotationVector(rotation);
  const centreX = view.x + box.width / 2;
  const centreY = view.y + box.height / 2;
  const offsetX = frame.width / 2 - centreX;
  const offsetY = frame.height / 2 - centreY;
  const alongX = offsetX * cos + offsetY * sin;
  const alongY = -offsetX * sin + offsetY * cos;
  const boundedX = Math.min(Math.max(alongX, -Math.max(0, limit.x)), Math.max(0, limit.x));
  const boundedY = Math.min(Math.max(alongY, -Math.max(0, limit.y)), Math.max(0, limit.y));
  if (boundedX === alongX && boundedY === alongY) return view;
  return {
    ...view,
    x: frame.width / 2 - (boundedX * cos - boundedY * sin) - box.width / 2,
    y: frame.height / 2 - (boundedX * sin + boundedY * cos) - box.height / 2,
  };
}

export function clampImageCropView(
  view: ImageCropView,
  source: ImageCropSize,
  frame: ImageCropSize,
  allowPadding = false,
): ImageCropView {
  const rotation = normalizeImageRotation(view.rotation);
  const bounds = imageCropScales(source, frame, allowPadding);
  const scale = Math.min(Math.max(view.scale, bounds.min), bounds.max);
  const turned = rotation ? { rotation } : {};
  const box = rotatedImageBounds(source, rotation);
  const width = box.width * scale;
  const height = box.height * scale;
  if (heldToFrame(rotation, scale, source, frame, allowPadding)) {
    return {
      scale,
      x: Math.min(0, Math.max(frame.width - width, view.x)),
      y: Math.min(0, Math.max(frame.height - height, view.y)),
      ...turned,
    };
  }
  // Keep enough overlap to retain at least one source pixel after rounding,
  // while letting the user place the image anywhere inside or across the frame.
  const overlapX = Math.min(frame.width, width, Math.max(scale, 8));
  const overlapY = Math.min(frame.height, height, Math.max(scale, 8));
  const placed = {
    scale,
    x: Math.min(frame.width - overlapX, Math.max(overlapX - width, view.x)),
    y: Math.min(frame.height - overlapY, Math.max(overlapY - height, view.y)),
    ...turned,
  };
  if (rotation % 90 === 0) return placed;
  // the same overlap along the picture's own sides, so the frame cannot hold only an empty corner of its box
  const reach = frameReach(frame, rotation);
  const overlap = Math.max(scale, 8);
  return clampAlongPicture(placed, { width, height }, frame, rotation, {
    x: (source.width * scale) / 2 + reach.x - overlap,
    y: (source.height * scale) / 2 + reach.y - overlap,
  });
}

/**
 * Turn the picture about its own centre, which stays where it is. It keeps
 * its size: turning never zooms. A tilted picture may leave part of the frame
 * empty, for whoever is framing it to fill by moving or zooming it.
 */
export function rotateImageCropView(
  view: ImageCropView,
  rotation: number,
  source: ImageCropSize,
  frame: ImageCropSize,
  allowPadding = false,
): ImageCropView {
  const turn = normalizeImageRotation(rotation);
  const from = rotatedImageBounds(source, view.rotation);
  const to = rotatedImageBounds(source, turn);
  const centreX = view.x + (from.width * view.scale) / 2;
  const centreY = view.y + (from.height * view.scale) / 2;
  return clampImageCropView(
    {
      scale: view.scale,
      x: centreX - (to.width * view.scale) / 2,
      y: centreY - (to.height * view.scale) / 2,
      ...(turn ? { rotation: turn } : {}),
    },
    source,
    frame,
    allowPadding,
  );
}

/** The picture centred in the frame at a scale, keeping how far it is turned. */
export function centredImageCropView(
  scale: number,
  rotation: number | undefined,
  source: ImageCropSize,
  frame: ImageCropSize,
): ImageCropView {
  const turn = normalizeImageRotation(rotation);
  const box = rotatedImageBounds(source, turn);
  return {
    scale,
    x: (frame.width - box.width * scale) / 2,
    y: (frame.height - box.height * scale) / 2,
    ...(turn ? { rotation: turn } : {}),
  };
}

/** The CSS transform that draws a picture, whose top-left corner is the frame's, as the view places it. */
export function imageCropTransform(view: ImageCropView, source: ImageCropSize): string {
  const rotation = normalizeImageRotation(view.rotation);
  if (!rotation) return `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const box = rotatedImageBounds(source, rotation);
  const centreX = view.x + (box.width * view.scale) / 2;
  const centreY = view.y + (box.height * view.scale) / 2;
  return `translate(${centreX}px, ${centreY}px) rotate(${rotation}deg) scale(${view.scale}) translate(${-source.width / 2}px, ${-source.height / 2}px)`;
}

/** Preserve a banner's signed crop exactly: clamping it would change the saved composition. */
export function imageCropRect(
  view: ImageCropView,
  source: ImageCropSize,
  frame: ImageCropSize,
  allowPadding = false,
): ICropRect {
  const rotation = normalizeImageRotation(view.rotation);
  const turned = rotation ? { rotation } : {};
  // The server measures a turned crop in the whole-pixel box around the
  // picture. That box shares its centre with the exact one drawn here.
  const exact = rotatedImageBounds(source, rotation);
  const box = rotatedImageSize(source, rotation);
  const x = Math.round(-view.x / view.scale + (box.width - exact.width) / 2);
  const y = Math.round(-view.y / view.scale + (box.height - exact.height) / 2);
  // a picture not held to the frame keeps its signed place, as a banner does
  if (!heldToFrame(rotation, view.scale, source, frame, allowPadding)) {
    const width = Math.max(1, Math.round(frame.width / view.scale));
    const height = Math.max(1, Math.round(frame.height / view.scale));
    return {
      // At extreme zoom a rounded edge can pass a one-pixel source. Preserve
      // one pixel of overlap without discarding the intended signed padding.
      x: Math.min(box.width - 1, Math.max(1 - width, x)),
      y: Math.min(box.height - 1, Math.max(1 - height, y)),
      width,
      height,
      ...turned,
    };
  }
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  return {
    x: left,
    y: top,
    width: Math.max(1, Math.min(box.width - left, Math.round(frame.width / view.scale))),
    height: Math.max(1, Math.min(box.height - top, Math.round(frame.height / view.scale))),
    ...turned,
  };
}
