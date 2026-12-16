import { AVATAR_SHAPE_PATHS, type IAvatarShape } from "@refract-chat/sdk";

/** Draw outside the picture's mask so every avatar shape keeps its full activity outline. */
export function AvatarActivityRing({ shape }: { shape: IAvatarShape }) {
  return (
    <svg className="avatar-activity-ring" viewBox="0 0 100 100" data-avatar-activity={shape} aria-hidden="true">
      <path
        d={AVATAR_SHAPE_PATHS[shape]}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
