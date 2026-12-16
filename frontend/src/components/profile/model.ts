import { createContext, useContext, useMemo } from "react";
import type { IAvatarShape, IMedia, IMutualServer, IProfileBadge, IUserFull, IUserSimple } from "@refract-chat/sdk";

import { usePresence } from "../../hooks/usePresence";
import { useUserLookup } from "../../hooks/useUsers";
import { useServer, useServerMember } from "../../hooks/useServers";
import { useCurrentUser, useOwnStatus } from "../../hooks/useCurrentUser";
import { useUserProfile } from "../../hooks/useUserProfile";
import { profileRoleBadges, type IRoleBadge } from "../../lib/roles";
import { getUserDisplayName } from "../../lib/userNames";
import type { IUserPresence } from "../../lib/stores/userStore";

/**
 * Where a profile is being shown. Profile CSS can tell them apart through
 * `.profile[data-surface="…"]`.
 *
 * - card: the popover from clicking someone
 * - panel: the full-height column beside a direct message
 * - full: the profile dialog
 * - call: their picture and theme inside a camera-off call tile
 */
export type ProfileSurface = "card" | "panel" | "full" | "call";

/** Unsaved changes, shown in the settings preview before they are saved. */
export interface ProfileDraft {
  displayName?: string | null;
  pronouns?: string | null;
  bio?: string | null;
  avatarShape?: IAvatarShape | null;
  primaryColor?: string | null;
  accentColor?: string | null;
  customCss?: string | null;
  icon?: IMedia | null;
  banner?: IMedia | null;
  background?: IMedia | null;
}

/** Everything the profile sections draw, from wherever it came. */
export interface ProfileViewModel {
  userId: number;
  /** how the API names them */
  guid: string;
  isSelf: boolean;
  /** whether this viewer may start a conversation with them; false until the profile has arrived */
  canMessage: boolean;
  /** a server's bot: no friend requests or direct messages, which the server refuses */
  isBot: boolean;
  /** The built-in Turbo Pro Max account badge follows the public user record. */
  turbo?: boolean;
  /** The viewing context, even before server membership has loaded. */
  contextServerId: number | null;

  username: string;
  instance: string | null;
  /** the big name: a server nickname, else the display name, else the username */
  name: string;
  displayName: string | null;
  nickname: string | null;
  pronouns: string | null;
  bio: string | null;

  shape: IAvatarShape;
  icon: IMedia | null;
  banner: IMedia | null;
  background: IMedia | null;
  primaryColor: string | null;
  accentColor: string | null;
  customCss: string | null;

  /** null when their presence is not visible here */
  status: IUserPresence | null;
  memberSince: Date | null;

  /** the server the profile was opened from, when they are in it */
  server: {
    id: number;
    name: string;
    icon: IMedia | null;
    joinedAt: Date | null;
    roles: IRoleBadge[];
  } | null;

  badges: IProfileBadge[];
  mutualServers: IMutualServer[];
  mutualFriends: IUserSimple[];

  /** the full profile has arrived; until then bio, badges and mutuals are empty */
  loaded: boolean;
  error: string | null;
}

const toDate = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Put a profile together from the live user record (presence, name, pictures,
 * kept current by the socket), the fetched full profile (bio, CSS, badges,
 * mutuals), the server it was opened from, and any unsaved draft.
 */
export function useProfileViewModel(
  userId: number | null | undefined,
  options: { serverId?: number | null; draft?: ProfileDraft } = {},
): ProfileViewModel | null {
  const server = useServer(options.serverId);
  const membership = useServerMember(options.serverId, userId);
  const { getUser } = useUserLookup();
  const presence = usePresence(userId);
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const { profile, error } = useUserProfile(userId ? getUser(userId) : null);
  const { serverId, draft } = options;

  return useMemo(() => {
    if (!userId) return null;
    const known = getUser(userId) ?? profile?.user;
    if (!known) return null;

    const isSelf = currentUser?.id === userId;
    // name and pictures from the user store, which keeps whichever copy was
    // updated last (the fetched profile's among them), so a save shows as soon
    // as it is read back; status from the store too, never a fetched copy's
    const live: IUserSimple & Partial<IUserFull> = isSelf
      ? { ...known, ...presence, activeStatus: currentUserStatus }
      : {
          ...(profile?.user ?? {}),
          ...known,
          activeStatus: presence?.activeStatus,
          statusMessage: presence?.statusMessage,
          statusEmoji: presence?.statusEmoji,
          mobilePlatform: presence?.mobilePlatform,
        };

    const displayName = draft && "displayName" in draft ? (draft.displayName ?? null) : (live.displayName ?? null);
    const nickname = membership?.nickname ?? null;
    const status =
      live.activeStatus && live.activeStatus !== "offline"
        ? {
            activeStatus: live.activeStatus,
            statusMessage: live.statusMessage ?? null,
            statusEmoji: live.statusEmoji ?? null,
            mobilePlatform: live.mobilePlatform ?? null,
          }
        : live.activeStatus
          ? { activeStatus: live.activeStatus, statusMessage: null, statusEmoji: null }
          : null;

    const pick = <K extends keyof ProfileDraft>(key: K, saved: ProfileDraft[K]): ProfileDraft[K] =>
      draft && key in draft ? draft[key] : saved;

    return {
      userId,
      guid: live.guid,
      isSelf,
      canMessage: !!profile?.canMessage,
      isBot: !!live.isBot,
      turbo: !!live.turbo,
      contextServerId: serverId ?? null,
      username: live.username,
      instance: live.instance ?? null,
      name: nickname || getUserDisplayName({ ...live, displayName }),
      displayName,
      nickname,
      pronouns: pick("pronouns", profile?.pronouns ?? null) ?? null,
      bio: pick("bio", profile?.bio ?? null) ?? null,
      shape: (pick("avatarShape", live.avatarShape ?? null) ?? "circle") as IAvatarShape,
      icon: pick("icon", live.icon ?? null) ?? null,
      banner: pick("banner", live.banner ?? null) ?? null,
      background: pick("background", profile?.background ?? null) ?? null,
      primaryColor: pick("primaryColor", profile?.primaryColor ?? null) ?? null,
      accentColor: pick("accentColor", profile?.accentColor ?? null) ?? null,
      customCss: pick("customCss", profile?.customCss ?? null) ?? null,
      status,
      memberSince: toDate(live.createdAt),
      server:
        server && membership
          ? {
              id: server.id,
              name: server.name,
              icon: server.icon ?? null,
              joinedAt: toDate(membership.createdAt),
              roles: profileRoleBadges(server, membership, userId),
            }
          : null,
      badges: profile?.badges ?? [],
      mutualServers: profile?.mutualServers ?? [],
      mutualFriends: profile?.mutualFriends ?? [],
      loaded: !!profile,
      error,
    };
  }, [userId, getUser, presence, profile, error, currentUser, currentUserStatus, server, membership, serverId, draft]);
}

/** What a profile's sections can do in the place it is shown. */
export interface ProfileActions {
  /** open a server from the mutual servers list */
  openServer?: (serverId: number) => void;
  /** open someone else's profile from the mutual friends list */
  openUser?: (userId: number) => void;
  /** open the full profile, at a tab, from the card's summary */
  openFullProfile?: (tab?: ProfileTabId) => void;
}

export type ProfileTabId = "about" | "servers" | "friends";

export interface ProfileViewContextValue {
  model: ProfileViewModel;
  surface: ProfileSurface;
  actions: ProfileActions;
  initialTab?: ProfileTabId;
  playMedia: boolean;
}

export const ProfileViewContext = createContext<ProfileViewContextValue | null>(null);

export function useProfileView(): ProfileViewContextValue {
  const value = useContext(ProfileViewContext);
  if (!value) throw new Error("Profile sections must be rendered inside a ProfileView");
  return value;
}
