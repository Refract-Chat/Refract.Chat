import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import {
  animationFrameSize,
  drawAnimationFrame,
  frameAt,
  loadAnimationTiming,
  type AnimationFrameSize,
} from "../lib/animatedImage";

// out of the layout and out of sight, but still loading: an image waiting to
// have its first frame taken, or to take over from a paused frame
const WAITING: CSSProperties = { position: "absolute", visibility: "hidden" };

function shownFrameSize(canvas: HTMLCanvasElement, image: HTMLImageElement): AnimationFrameSize {
  const imageBounds = image.getBoundingClientRect();
  const bounds = imageBounds.width && imageBounds.height ? imageBounds : canvas.getBoundingClientRect();
  return animationFrameSize(
    image.naturalWidth,
    image.naturalHeight,
    bounds.width,
    bounds.height,
    window.devicePixelRatio,
  );
}

/** A paused frame needs display-sized pixels, not a separate full-resolution image per avatar. */
function drawOnto(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement | HTMLCanvasElement,
  size?: AnimationFrameSize,
): boolean {
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  if (!width || !height) return false;
  const target =
    size ??
    (source instanceof HTMLImageElement ? shownFrameSize(canvas, source) : animationFrameSize(width, height, 0, 0));
  if (canvas.width !== target.width) canvas.width = target.width;
  if (canvas.height !== target.height) canvas.height = target.height;
  // drawing a cross-origin image only stops the canvas being read back, which
  // nothing does - it still displays
  const context = canvas.getContext("2d");
  context?.clearRect(0, 0, target.width, target.height);
  context?.drawImage(source, 0, 0, target.width, target.height);
  return true;
}

interface AnimatedImageProps {
  url: string;
  playing: boolean;
  className?: string;
  style?: CSSProperties;
  alt?: string;
  /** names the paused frame for screen readers; without it the frame is hidden from them */
  pausedLabel?: string;
  width?: number;
  height?: number;
  loading?: "lazy" | "eager";
  /** Skip byte reads for external images whose origin may not allow fetch. */
  readTiming?: boolean;
  /** a frame is on screen, playing or paused */
  onLoad?: () => void;
  onError?: () => void;
  /** it started playing from its first frame, at this `performance.now()` */
  onStart?: (at: number) => void;
}

/**
 * An animated GIF or WebP that plays and pauses. The browser plays it, as an
 * ordinary <img>, so it loops as smoothly as anywhere else and every copy of
 * it on the page shares one download and one decode. Paused, a canvas holds
 * the frame it reached (where ImageDecoder can draw that frame; the first
 * one otherwise) and the <img> goes, so nothing animates out of sight.
 * Playing again starts it from the beginning.
 *
 * Avatars, profile banners and backgrounds (ProfileMedia), and GIFs in
 * messages (InlineGif) all draw animated images this way.
 */
export function AnimatedImage({
  url,
  playing,
  className,
  style,
  alt = "",
  pausedLabel,
  width,
  height,
  loading,
  readTiming = true,
  onLoad,
  onError,
  onStart,
}: AnimatedImageProps) {
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // the canvas holds the frame to show while paused
  const [frozen, setFrozen] = useState(false);
  // when the <img> on the page started playing; null until it has, and once it has gone
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const announced = useRef(false);

  const shown = () => {
    if (announced.current) return;
    announced.current = true;
    onLoad?.();
  };

  // The image has loaded: play it, or take its first frame and let it go. Run
  // from a layout effect too, since a cached image is complete before its load
  // event, so a remounted avatar shows its picture on its first paint rather
  // than the placeholder beneath it.
  const loaded = (image: HTMLImageElement) => {
    if (startedAt !== null || !image.complete || image.naturalWidth === 0) return;
    if (playing) {
      const at = performance.now();
      setStartedAt(at);
      setFrozen(false);
      onStart?.(at);
      shown();
    } else if (canvasRef.current && drawOnto(canvasRef.current, image)) {
      setFrozen(true);
      shown();
    }
  };

  useLayoutEffect(() => {
    if (imageRef.current) loaded(imageRef.current);
  });

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (playing && startedAt !== null && canvasRef.current) {
      // Once the browser image takes over, release the hidden frozen surface too.
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
    }
  }, [playing, startedAt]);

  // stopped while playing: freeze the frame it reached, then let the image go
  useEffect(() => {
    if (playing || frozen || startedAt === null) return;
    let current = true;
    const controller = new AbortController();
    void (async () => {
      // decoded aside, so a freeze that is overtaken cannot draw over a later one
      const frame = document.createElement("canvas");
      try {
        const canvas = canvasRef.current;
        const image = imageRef.current;
        if (!canvas || !image) return;
        const size = shownFrameSize(canvas, image);
        const timing = readTiming ? await loadAnimationTiming(url) : null;
        const decoded =
          current &&
          !!timing &&
          (await drawAnimationFrame(
            frame,
            url,
            frameAt(timing, performance.now() - startedAt),
            size,
            controller.signal,
          ));
        if (!current) return;
        if (decoded) drawOnto(canvas, frame, size);
        else if (!imageRef.current || !drawOnto(canvas, imageRef.current)) return;
        setFrozen(true);
        setStartedAt(null);
      } finally {
        frame.width = 0;
        frame.height = 0;
      }
    })();
    return () => {
      current = false;
      controller.abort();
    };
  }, [playing, frozen, startedAt, url, readTiming]);

  // A paused frame stays up until a new image has loaded to play. Before
  // anything has loaded, whichever is wanted holds the space: the image when
  // playing, the empty canvas when waiting for a first frame.
  const canvasShown = frozen ? !(playing && startedAt !== null) : !playing && startedAt === null;
  const imageMounted = playing || !frozen;
  const imageShown = !canvasShown;

  return (
    <>
      {imageMounted && (
        <img
          ref={imageRef}
          src={url}
          alt={alt}
          width={width}
          height={height}
          loading={loading}
          draggable={false}
          className={className}
          style={imageShown ? style : { ...style, ...WAITING }}
          onLoad={(event) => loaded(event.currentTarget)}
          onError={onError}
        />
      )}
      <canvas
        ref={canvasRef}
        aria-hidden={pausedLabel ? undefined : true}
        role={pausedLabel ? "img" : undefined}
        aria-label={pausedLabel}
        className={className}
        style={canvasShown ? style : { ...style, display: "none" }}
      />
    </>
  );
}
