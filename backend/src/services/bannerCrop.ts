import { type ICropRect, type IMediaType, MediaType } from "@refract-chat/sdk";
import { ApplicationError } from "../lib/applicationError";

export const isBannerType = (mediaType: IMediaType) =>
  mediaType === MediaType.USER_BANNER || mediaType === MediaType.SERVER_BANNER;

/** A virtual crop is never materialized at its original size; only this bounded output is padded. */
export function planBannerCrop(
  crop: ICropRect,
  source: { width: number; height: number },
  output: { width: number; height: number },
  options: { pages?: number; maxPixels?: number; unit?: number } = {},
) {
  const limit = 16 * Math.max(source.width, source.height);
  if (
    ![crop.x, crop.y, crop.width, crop.height].every(Number.isSafeInteger) ||
    Math.abs(crop.x) > limit ||
    Math.abs(crop.y) > limit ||
    crop.width < 1 ||
    crop.height < 1 ||
    crop.width > limit ||
    crop.height > limit
  )
    throw new ApplicationError("invalid_parameters", "That banner frame is too large. Zoom in before saving.");
  const left = Math.max(0, crop.x),
    top = Math.max(0, crop.y);
  const right = Math.min(source.width, crop.x + crop.width),
    bottom = Math.min(source.height, crop.y + crop.height);
  if (right <= left || bottom <= top) {
    throw new ApplicationError(
      "invalid_parameters",
      `That crop starts outside the picture, which is ${source.width}×${source.height} pixels.`,
    );
  }
  const unit = options.unit ?? 1;
  const snap = (value: number) => Math.round(value / unit) * unit;
  const scale = Math.min(
    1,
    output.width / crop.width,
    output.height / crop.height,
    Math.sqrt((options.maxPixels ?? Infinity) / ((options.pages ?? 1) * crop.width * crop.height)),
  );
  const width = Math.max(unit, Math.floor((crop.width * scale) / unit) * unit);
  const height = Math.max(unit, Math.floor((crop.height * scale) / unit) * unit);
  const x = Math.min(width - unit, Math.max(0, snap(((left - crop.x) * width) / crop.width)));
  const y = Math.min(height - unit, Math.max(0, snap(((top - crop.y) * height) / crop.height)));
  const renderedWidth = Math.min(width - x, Math.max(unit, snap(((right - left) * width) / crop.width)));
  const renderedHeight = Math.min(height - y, Math.max(unit, snap(((bottom - top) * height) / crop.height)));
  if (width * height * (options.pages ?? 1) > (options.maxPixels ?? Infinity)) {
    throw new ApplicationError("invalid_parameters", "That animation has too many frames to pad safely.");
  }
  return {
    extract: { left, top, width: right - left, height: bottom - top },
    resize: { width: renderedWidth, height: renderedHeight, fit: "fill" as const },
    extend: { left: x, top: y, right: width - x - renderedWidth, bottom: height - y - renderedHeight },
    width,
    height,
    padded: left !== crop.x || top !== crop.y || right !== crop.x + crop.width || bottom !== crop.y + crop.height,
  };
}
