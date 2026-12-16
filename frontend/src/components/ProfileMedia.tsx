import type { IMedia } from "@refract-chat/sdk";

import { getAssetUrl, isVideoMedia } from "../lib/media";
import { AnimatedImage } from "./AnimatedImage";
import { ProfileVideo, useProfileMotionAllowed } from "./ProfileVideo";

/** How long animated profile media keeps playing after its owner stops speaking, across gaps between words. */
export const SPEAKING_HOLD_MS = 1500;

/** Formats which can contain frames; WebP uploads can be animated too. */
export const isAnimatedProfileImage = (media: IMedia) => /^(gif|webp)$/i.test(media.extension ?? "");

/** Profile media plays while `playing`, and holds the frame it reached while not. */
export function ProfileMedia({
  media,
  playing = true,
  className,
  onLoad,
  onError,
}: {
  media: IMedia;
  playing?: boolean;
  className?: string;
  /** A frame is ready to display, including when animation is paused. */
  onLoad?: () => void;
  onError?: () => void;
}) {
  const motionAllowed = useProfileMotionAllowed();
  const url = getAssetUrl(media) ?? undefined;
  if (isVideoMedia(media))
    return <ProfileVideo media={media} playing={playing} className={className} onLoad={onLoad} onError={onError} />;
  if (url && isAnimatedProfileImage(media))
    return (
      <AnimatedImage
        key={url}
        url={url}
        playing={playing && motionAllowed}
        className={className}
        onLoad={onLoad}
        onError={onError}
      />
    );
  return <img src={url} alt="" draggable={false} className={className} onLoad={onLoad} onError={onError} />;
}
