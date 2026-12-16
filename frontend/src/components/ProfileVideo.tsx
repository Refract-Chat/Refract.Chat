import type { IMedia } from "@refract-chat/sdk";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion";
import { getAssetUrl, getStillUrl } from "../lib/media";

const subscribeVisibility = (changed: () => void) => {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
};
const isVisible = () => !document.hidden;

export function useProfileMotionAllowed() {
  const reducedMotion = usePrefersReducedMotion();
  const visible = useSyncExternalStore(subscribeVisibility, isVisible);
  return visible && !reducedMotion;
}

/**
 * A WebM profile picture or banner. It plays silently on a loop, like an
 * animated GIF would; where the system asks for less motion it shows its
 * still frame instead. The server already took the sound out.
 */
export function ProfileVideo({
  media,
  className,
  playing = true,
  onLoad,
  onError,
}: {
  media: IMedia;
  className?: string;
  playing?: boolean;
  onLoad?: () => void;
  onError?: () => void;
}) {
  const motionAllowed = useProfileMotionAllowed();
  const videoRef = useRef<HTMLVideoElement>(null);
  const shouldPlay = playing && motionAllowed;
  const still = getStillUrl(media) ?? undefined;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (shouldPlay) void video.play().catch(() => {});
    else video.pause();
  }, [shouldPlay, media.url]);
  // Ready once its size is known, by when the poster shows: with
  // preload="metadata" and nothing playing, loadeddata may never come. A video
  // the browser already has is ready before its first paint.
  useLayoutEffect(() => {
    if ((videoRef.current?.readyState ?? 0) >= HTMLMediaElement.HAVE_METADATA) onLoad?.();
  }, [media.url, onLoad]);
  return (
    <video
      key={media.url}
      ref={videoRef}
      src={getAssetUrl(media) ?? undefined}
      poster={still}
      autoPlay={shouldPlay}
      preload="metadata"
      loop
      muted
      playsInline
      disablePictureInPicture
      aria-hidden
      className={className}
      onLoadedMetadata={onLoad}
      onLoadedData={onLoad}
      onError={onError}
    />
  );
}
