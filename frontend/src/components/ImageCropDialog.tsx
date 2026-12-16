import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Minus, Plus, RotateCcw, RotateCw } from "lucide-react";

import {
  type IAvatarShape,
  type ICropRect,
  AVATAR_SHAPE_PATHS,
  MAX_PROFILE_IMAGE_DIMENSION,
  MAX_PROFILE_IMAGE_PIXELS,
  MAX_PROFILE_VIDEO_DIMENSION,
  normalizeImageRotation,
  rotatedImageSize,
} from "@refract-chat/sdk";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Button } from "./ui/button";
import { Slider } from "./ui/slider";
import {
  centredImageCropView,
  clampImageCropView,
  imageCropFit,
  imageCropRect,
  imageCropScales,
  imageCropTransform,
  rotateImageCropView,
  type ImageCropView,
} from "../lib/imageCrop";

/** the server refuses pictures larger than this; saying so here saves the upload */
const MAX_SOURCE_DIMENSION = MAX_PROFILE_IMAGE_DIMENSION;
const MAX_SOURCE_PIXELS = MAX_PROFILE_IMAGE_PIXELS;
/** the server's limit for video profile pictures and banners */
const MAX_SOURCE_VIDEO_DIMENSION = MAX_PROFILE_VIDEO_DIMENSION;
/** the longest side a preview is drawn at */
const PREVIEW_SIZE = 512;

export interface ImageCropResult {
  /** what to keep, in the picture's own pixels, for the upload */
  crop: ICropRect;
  /** the kept part as a still image, to show until the upload is saved */
  preview: string;
}

interface ImageCropDialogProps {
  /** the picture to frame; the dialog is open while there is one */
  file: File | null;
  /** width over height of the part kept */
  aspect: number;
  /** a profile picture's shape, drawn over the frame */
  shape?: IAvatarShape;
  /** Banner-only: allow transparent space around a smaller or repositioned image. */
  allowPadding?: boolean;
  title: string;
  onCancel: () => void;
  onConfirm: (result: ImageCropResult) => void;
}

function frameSize(aspect: number) {
  const maxWidth = 420;
  const maxHeight = 360;
  let width = maxWidth;
  let height = width / aspect;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * aspect;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Frame a picture before uploading it: drag it to move it, zoom with the
 * slider, the mouse wheel, or + and -, and arrow keys nudge it. The rotation
 * slider and its quarter-turn buttons spin it about its own centre without
 * changing its size. An upright picture fills the frame unless banner padding
 * is enabled; a tilted one moves freely and may leave part of the frame
 * blank. Nothing is cut or turned here - the server works on the original, so
 * an animated GIF stays animated.
 */
export function ImageCropDialog({
  file,
  aspect,
  shape,
  allowPadding = false,
  title,
  onCancel,
  onConfirm,
}: ImageCropDialogProps) {
  const frame = frameSize(aspect);
  const [url, setUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<ImageCropView>({ scale: 1, x: 0, y: 0 });
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef(0);
  const confirmationPending = useRef(false);
  const activeFile = useRef(file);
  activeFile.current = file;
  const imageRef = useRef<HTMLImageElement>(null);
  // a WebM profile picture or banner is framed while it plays
  const videoRef = useRef<HTMLVideoElement>(null);
  const isVideo = !!file && (file.type === "video/webm" || /\.webm$/i.test(file.name));
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerX: number; pointerY: number; x: number; y: number } | null>(null);

  useEffect(() => {
    confirmation.current++;
    confirmationPending.current = false;
    setConfirming(false);
    drag.current = null;
    setNatural(null);
    setError(null);
    if (!file) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => {
      confirmation.current++;
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  const scales = natural ? imageCropScales(natural, frame, allowPadding) : { min: 1, max: 5, cover: 1, contain: 1 };

  /** Keep some image inside a banner frame, or fill the frame for other pictures. */
  const clamp = useCallback(
    (next: ImageCropView): ImageCropView => {
      if (!natural) return next;
      return clampImageCropView(next, natural, frame, allowPadding);
    },
    [natural, allowPadding, frame.width, frame.height],
  );

  /** zoom keeping the point under (x, y) in the frame where it is */
  const zoomTo = useCallback(
    (scale: number, x = frame.width / 2, y = frame.height / 2) =>
      setView((current) => {
        const boundedScale = Math.max(scales.min, Math.min(scales.max, scale));
        const pointX = (x - current.x) / current.scale;
        const pointY = (y - current.y) / current.scale;
        return clamp({ ...current, scale: boundedScale, x: x - pointX * boundedScale, y: y - pointY * boundedScale });
      }),
    [clamp, frame.width, frame.height, scales.min, scales.max],
  );

  /** spin the picture about its own centre, which stays where it is, at the size it has */
  const rotateTo = (degrees: number) => {
    if (!natural || confirmationPending.current) return;
    setView((current) => rotateImageCropView(current, degrees, natural, frame, allowPadding));
  };

  // the wheel needs a listener that may cancel scrolling, which React's is not
  useEffect(() => {
    const element = frameRef.current;
    if (!element || !natural) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (confirmationPending.current) return;
      const bounds = element.getBoundingClientRect();
      setView((current) => {
        const scale = Math.max(scales.min, Math.min(scales.max, current.scale * Math.exp(-event.deltaY * 0.0015)));
        const x = event.clientX - bounds.left;
        const y = event.clientY - bounds.top;
        const pointX = (x - current.x) / current.scale;
        const pointY = (y - current.y) / current.scale;
        return clamp({ ...current, scale, x: x - pointX * scale, y: y - pointY * scale });
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [natural, clamp, scales.min, scales.max]);

  const onLoad = () => {
    const size = isVideo
      ? { width: videoRef.current?.videoWidth ?? 0, height: videoRef.current?.videoHeight ?? 0 }
      : { width: imageRef.current?.naturalWidth ?? 0, height: imageRef.current?.naturalHeight ?? 0 };
    if (!size.width || !size.height) return;
    const largest = isVideo ? MAX_SOURCE_VIDEO_DIMENSION : MAX_SOURCE_DIMENSION;
    if (size.width > largest || size.height > largest || size.width * size.height > MAX_SOURCE_PIXELS) {
      setError(
        isVideo
          ? `This video is ${size.width}×${size.height} pixels. Videos can be at most ${largest}×${largest}; choose a smaller one.`
          : `This picture is ${size.width}×${size.height} pixels. Pictures can be at most ${largest}×${largest}; choose a smaller one.`,
      );
      return;
    }
    const scale = Math.max(frame.width / size.width, frame.height / size.height);
    setNatural(size);
    setView({ scale, x: (frame.width - size.width * scale) / 2, y: (frame.height - size.height * scale) / 2 });
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!natural || confirmationPending.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerX: event.clientX, pointerY: event.clientY, x: view.x, y: view.y };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || confirmationPending.current) return;
    setView((current) =>
      clamp({
        ...current,
        x: start.x + event.clientX - start.pointerX,
        y: start.y + event.clientY - start.pointerY,
      }),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (confirmationPending.current) return;
    const step = event.shiftKey ? 40 : 10;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    if (moves[event.key]) {
      event.preventDefault();
      const [dx, dy] = moves[event.key];
      setView((current) => clamp({ ...current, x: current.x + dx, y: current.y + dy }));
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomTo(view.scale * 1.15);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomTo(view.scale / 1.15);
    }
  };

  /** the frame in the picture's own pixels */
  const cropRect = (): ICropRect | null => {
    if (!natural) return null;
    return imageCropRect(view, natural, frame, allowPadding);
  };

  const cancel = () => {
    confirmation.current++;
    confirmationPending.current = false;
    setConfirming(false);
    onCancel();
  };

  const confirm = async () => {
    if (confirmationPending.current || !file || error) return;
    const crop = cropRect();
    // a video's preview is the frame showing now
    const image = isVideo ? videoRef.current : imageRef.current;
    if (!crop || !image || !natural) return;
    const request = ++confirmation.current;
    confirmationPending.current = true;
    setConfirming(true);
    drag.current = null;
    try {
      const ratio = Math.min(1, PREVIEW_SIZE / Math.max(crop.width, crop.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(crop.width * ratio));
      canvas.height = Math.max(1, Math.round(crop.height * ratio));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Image previews are unavailable.");
      // Draw the original at its signed offset on a bounded transparent canvas.
      // This keeps preview and server crop aligned even when the crop exceeds the image.
      const horizontal = canvas.width / crop.width;
      const vertical = canvas.height / crop.height;
      if (crop.rotation) {
        // as the server does: the picture turned about the centre of the box the crop is measured in
        const box = rotatedImageSize(natural, crop.rotation);
        context.translate((box.width / 2 - crop.x) * horizontal, (box.height / 2 - crop.y) * vertical);
        context.rotate((crop.rotation * Math.PI) / 180);
        context.drawImage(
          image,
          (-natural.width / 2) * horizontal,
          (-natural.height / 2) * vertical,
          natural.width * horizontal,
          natural.height * vertical,
        );
      } else {
        context.drawImage(
          image,
          -crop.x * horizontal,
          -crop.y * vertical,
          natural.width * horizontal,
          natural.height * vertical,
        );
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      // Canvas encoding may finish after Cancel, a replacement file, or unmount.
      if (request !== confirmation.current || activeFile.current !== file) return;
      onConfirm({ crop, preview: URL.createObjectURL(blob ?? file) });
    } catch {
      if (request === confirmation.current) setError("Could not prepare this picture. Try choosing it again.");
    } finally {
      if (request === confirmation.current) {
        confirmationPending.current = false;
        setConfirming(false);
      }
    }
  };

  const zoom = natural ? view.scale / scales.cover : 1;
  const shapePath = shape ? AVATAR_SHAPE_PATHS[shape] : null;
  const rotation = normalizeImageRotation(view.rotation);
  // the slider runs half a turn each way from upright
  const turn = rotation > 180 ? rotation - 360 : rotation;
  const transform = natural ? imageCropTransform(view, natural) : undefined;
  // the scales that fit this picture as it is turned now, for Fit image and Fill frame
  const fit = natural ? imageCropFit(natural, frame, rotation) : { cover: 1, contain: 1 };

  return (
    <GlassModal open={!!file} onOpenChange={(open) => !open && cancel()}>
      <GlassModalContent className="sm:max-w-[500px] border-foreground/10 bg-card/90">
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">{title}</GlassModalTitle>
          <GlassModalDescription>
            Drag to move it. Zoom with the slider or your mouse wheel, and turn it with the rotation slider.
            {allowPadding ? " Zoom out to leave space around the image." : ""}
          </GlassModalDescription>
        </GlassModalHeader>

        <div className="flex flex-col items-center gap-4">
          <div
            ref={frameRef}
            role="application"
            aria-label="Picture position. Arrow keys move it; plus and minus zoom."
            aria-busy={confirming}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            onKeyDown={onKeyDown}
            className="relative touch-none select-none overflow-hidden rounded-md bg-black/60 outline-none ring-offset-2 ring-offset-transparent focus-visible:ring-2 focus-visible:ring-[var(--button-bg)]"
            style={{
              width: frame.width,
              height: frame.height,
              cursor: natural ? "grab" : "default",
              ...(allowPadding && !isVideo
                ? {
                    backgroundColor: "var(--muted)",
                    backgroundImage:
                      "conic-gradient(transparent 25%, color-mix(in srgb, var(--foreground) 12%, transparent) 0 50%, transparent 0 75%, color-mix(in srgb, var(--foreground) 12%, transparent) 0)",
                    backgroundSize: "20px 20px",
                  }
                : {}),
            }}>
            {url && isVideo && (
              <video
                ref={videoRef}
                src={url}
                autoPlay
                loop
                muted
                playsInline
                disablePictureInPicture
                onLoadedMetadata={onLoad}
                onError={() => setError("That file couldn't be opened as a video.")}
                className="absolute left-0 top-0 max-w-none origin-top-left"
                style={{
                  width: natural ? natural.width : undefined,
                  height: natural ? natural.height : undefined,
                  transform,
                  visibility: natural ? "visible" : "hidden",
                }}
              />
            )}
            {url && !isVideo && (
              <img
                ref={imageRef}
                src={url}
                alt=""
                draggable={false}
                onLoad={onLoad}
                onError={() => setError("That file couldn't be opened as a picture.")}
                className="absolute left-0 top-0 max-w-none origin-top-left"
                style={{
                  width: natural ? natural.width : undefined,
                  height: natural ? natural.height : undefined,
                  transform,
                  visibility: natural ? "visible" : "hidden",
                }}
              />
            )}
            {/* darken what the shape leaves out, and outline what it keeps */}
            <svg
              aria-hidden
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full">
              {shapePath && <path d={`M0 0 H100 V100 H0 Z ${shapePath}`} fillRule="evenodd" fill="rgb(0 0 0 / 0.55)" />}
              <path
                d={shapePath ?? AVATAR_SHAPE_PATHS.square}
                fill="none"
                stroke="rgb(255 255 255 / 0.85)"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          </div>

          <div className="flex w-full max-w-[420px] items-center gap-3">
            <button
              type="button"
              aria-label="Zoom out"
              disabled={!natural || confirming}
              onClick={() => zoomTo(view.scale / 1.25)}
              className="rounded p-1 text-foreground/60 hover:text-foreground disabled:opacity-40">
              <Minus size={16} />
            </button>
            <Slider
              aria-label="Zoom"
              min={scales.min / scales.cover}
              max={scales.max / scales.cover}
              step={0.01}
              disabled={!natural || confirming}
              value={[zoom]}
              onValueChange={([level]) => zoomTo(scales.cover * level)}
              formatValue={(level) => `${Math.round(level * 100)}%`}
              className="flex-1"
            />
            <button
              type="button"
              aria-label="Zoom in"
              disabled={!natural || confirming}
              onClick={() => zoomTo(view.scale * 1.25)}
              className="rounded p-1 text-foreground/60 hover:text-foreground disabled:opacity-40">
              <Plus size={16} />
            </button>
          </div>

          <div className="flex w-full max-w-[420px] items-center gap-3">
            <button
              type="button"
              aria-label="Rotate a quarter turn left"
              title="Rotate a quarter turn left"
              disabled={!natural || confirming}
              onClick={() => rotateTo(rotation - 90)}
              className="rounded p-1 text-foreground/60 hover:text-foreground disabled:opacity-40">
              <RotateCcw size={16} />
            </button>
            <Slider
              aria-label="Rotation"
              min={-180}
              max={180}
              step={1}
              disabled={!natural || confirming}
              value={[turn]}
              onValueChange={([degrees]) => rotateTo(degrees)}
              formatValue={(degrees) => `${Math.round(degrees)}°`}
              className="flex-1"
            />
            <button
              type="button"
              aria-label="Rotate a quarter turn right"
              title="Rotate a quarter turn right"
              disabled={!natural || confirming}
              onClick={() => rotateTo(rotation + 90)}
              className="rounded p-1 text-foreground/60 hover:text-foreground disabled:opacity-40">
              <RotateCw size={16} />
            </button>
          </div>

          {natural && (allowPadding || rotation !== 0) && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              {allowPadding && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={confirming}
                    onClick={() => setView(centredImageCropView(fit.contain, rotation, natural, frame))}>
                    Fit image
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={confirming}
                    onClick={() => setView(centredImageCropView(fit.cover, rotation, natural, frame))}>
                    Fill frame
                  </Button>
                </>
              )}
              {rotation !== 0 && (
                <Button type="button" size="sm" variant="ghost" disabled={confirming} onClick={() => rotateTo(0)}>
                  Straighten ({Math.round(turn)}°)
                </Button>
              )}
            </div>
          )}

          {error && (
            <p role="alert" className="w-full text-sm text-red-400">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={!natural || confirming || !!error}>
            {confirming ? "Preparing…" : "Apply"}
          </Button>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
