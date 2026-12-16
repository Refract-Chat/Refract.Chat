import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { usePresence } from "../hooks/usePresence";
import { useUser } from "../hooks/useUsers";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { usePreferences } from "../contexts/PreferencesContext";
import { useCallback, useMemo, useState, type ReactNode } from "react";

import { IAvatarShape, IMedia, IUserStatus, IUserSimple, IUserFull, IUserOwn } from "@refract-chat/sdk";

import { cn } from "./ui/utils";
import { getAssetUrl, isVideoMedia } from "../lib/media.ts";
import { isAnimatedProfileImage, ProfileMedia, SPEAKING_HOLD_MS } from "./ProfileMedia";
import { useHeldTrue } from "../hooks/useHeldTrue";
import { TurboBadge } from "./TurboBadge";
import { AvatarActivityRing } from "./AvatarActivityRing";
import { MobilePlatformIcon, mobilePlatformLabel } from "./MobilePlatformIcon";
import { onlineMobilePlatform } from "../lib/presence";

const sizeClasses = {
  sm: "w-8 h-8 text-xs",
  md: "w-10 h-10 text-sm",
  lg: "w-12 h-12 text-base",
  xl: "w-16 h-16 text-xl",
  "2xl": "w-24 h-24 text-2xl",
};

const statusDots = {
  online: "bg-green-500",
  idle: "bg-yellow-500",
  dnd: "bg-red-500",
  busy: "bg-orange-500",
  offline: "bg-gray-500",
};

const dotSizes = {
  sm: "w-2 h-2",
  md: "w-2.5 h-2.5",
  lg: "w-3 h-3",
  xl: "w-4 h-4",
  "2xl": "w-6 h-6",
};

const mobileBadgeSizes = {
  sm: "w-3.5 h-3.5",
  md: "w-4 h-4",
  lg: "w-4 h-4",
  xl: "w-5 h-5",
  "2xl": "w-7 h-7",
};

interface UserAvatarProps {
  user?: IUserFull | IUserSimple | IUserOwn | null;
  userId?: number | null;
  name?: string;
  icon?: IMedia | null;
  size?: "sm" | "md" | "lg" | "xl" | "2xl";
  /** overrides the user's own choice, e.g. to preview one */
  shape?: IAvatarShape | null;
  showStatus?: boolean;
  activeStatus?: IUserStatus;
  className?: string;
  avatarClassName?: string;
  fallbackClassName?: string;
  statusClassName?: string;
  statusBorderClassName?: string;
  /** Only active speakers animate in lists and call avatars. */
  speaking?: boolean;
}

export function UserAvatar({
  user,
  userId,
  name,
  icon,
  size = "md",
  shape,
  showStatus = false,
  activeStatus,
  className,
  avatarClassName,
  fallbackClassName,
  statusClassName,
  statusBorderClassName,
  speaking = false,
}: UserAvatarProps) {
  const currentUser = useCurrentUser();
  const { preferences } = usePreferences();

  // The live record wins over whatever copy the caller holds - a message's
  // author, a member list entry - so a new or removed picture shows everywhere
  // at once. `user={null}` asks for no record at all (the icon and name props
  // say everything).
  const id = user === null ? null : (user?.id ?? userId);
  const live = useUser(id);
  // so is their live status, which only an avatar showing one follows
  const presence = usePresence(showStatus ? id : null);
  const resolvedUser = useMemo(() => {
    if (user === null) return undefined;
    if (!live) return user;
    return user ? { ...user, ...live } : live;
  }, [user, live]);

  const getInitials = (username: string) => {
    return username.slice(0, 2).toUpperCase();
  };

  const displayName = name || resolvedUser?.displayName || resolvedUser?.username || "User";
  // the shape the user chose for their picture, wherever it is drawn
  const resolvedShape: IAvatarShape = shape ?? resolvedUser?.avatarShape ?? "circle";
  const displayIcon = icon !== undefined ? icon : resolvedUser?.icon;
  const displayIconUrl = getAssetUrl(displayIcon || null);
  const speakingHeld = useHeldTrue(speaking, SPEAKING_HOLD_MS);
  const playing =
    (resolvedUser?.id != null && resolvedUser.id === currentUser?.id) ||
    ((preferences.animateOtherProfiles ?? true) && (!!preferences.alwaysAnimateOtherProfiles || speakingHeld));

  let statusComp: ReactNode = null;

  const userStatus =
    activeStatus ||
    presence?.activeStatus ||
    (resolvedUser && "activeStatus" in resolvedUser ? (resolvedUser.activeStatus as IUserStatus) : undefined);
  if (resolvedUser && showStatus && userStatus) {
    // An explicit null in live presence clears the device from an older list record.
    const mobilePlatform = onlineMobilePlatform(
      userStatus,
      presence ? presence.mobilePlatform : (resolvedUser as Partial<IUserFull>).mobilePlatform,
    );
    statusComp = (
      <div
        data-mobile-platform={mobilePlatform ?? undefined}
        role={mobilePlatform ? "img" : undefined}
        aria-label={mobilePlatform ? mobilePlatformLabel(mobilePlatform) : undefined}
        title={mobilePlatform ? mobilePlatformLabel(mobilePlatform) : undefined}
        className={cn(
          "absolute bottom-0 right-0 rounded-full border-2",
          statusBorderClassName || "border-white/10",
          statusDots[userStatus],
          dotSizes[size],
          mobilePlatform && "text-green-500",
          statusClassName,
          mobilePlatform && "rounded-none border-0 bg-transparent shadow-none drop-shadow-[0_0_2px_rgba(0,0,0,0.8)]",
          mobilePlatform && mobileBadgeSizes[size],
        )}>
        {mobilePlatform && <MobilePlatformIcon platform={mobilePlatform} />}
      </div>
    );
  }

  const fallback = (
    <AvatarFallback
      className={cn(
        "bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-medium rounded-[inherit]",
        fallbackClassName,
      )}>
      {getInitials(displayName)}
    </AvatarFallback>
  );

  return (
    <div className={cn("relative", className)} data-avatar-shape={resolvedShape}>
      {/* Keep pending pictures transparent; initials are only for missing or failed media. */}
      <Avatar
        key={displayIconUrl}
        className={cn("isolate", sizeClasses[size], avatarClassName, `avatar-shape-${resolvedShape}`)}>
        {displayIconUrl && displayIcon && (isVideoMedia(displayIcon) || isAnimatedProfileImage(displayIcon)) ? (
          <AnimatedAvatar media={displayIcon} playing={playing} fallback={fallback} />
        ) : (
          <StaticAvatar url={displayIconUrl} fallback={fallback} />
        )}
      </Avatar>
      {speaking && <AvatarActivityRing shape={resolvedShape} />}
      {resolvedUser?.turbo && <TurboBadge />}
      {showStatus && statusComp}
    </div>
  );
}

function AnimatedAvatar({ media, playing, fallback }: { media: IMedia; playing: boolean; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const onError = useCallback(() => setFailed(true), []);
  if (failed) return fallback;
  return (
    <ProfileMedia
      media={media}
      playing={playing}
      className="absolute inset-0 z-[1] size-full object-cover"
      onError={onError}
    />
  );
}

function StaticAvatar({ url, fallback }: { url: string | null; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <AvatarImage src={url || undefined} onLoadingStatusChange={(status) => setFailed(status === "error")} />
      {(!url || failed) && fallback}
    </>
  );
}
