import type { ProfileSurface, ProfileTabId, ProfileViewModel } from "./model";

/**
 * What goes where on each kind of profile.
 *
 * A layout is a list of regions, each rendered as `.profile-<region>` holding
 * its sections in order. Moving a section, dropping one, or adding a region is
 * a change here; how regions and sections look is profile.css. Section ids
 * name the components in sections.tsx.
 */
export type ProfileSectionId =
  | "banner"
  | "avatar"
  | "statusBubble"
  | "identity"
  | "badges"
  | "bio"
  | "memberSince"
  | "roles"
  | "mutualSummary"
  | "mutualServers"
  | "mutualFriends"
  | "tabs";

export interface ProfileRegion {
  /** becomes the `profile-<id>` class, e.g. `profile-header` */
  id: string;
  sections: ProfileSectionId[];
}

export type ProfileLayout = ProfileRegion[];

export const PROFILE_LAYOUTS: Record<ProfileSurface, ProfileLayout> = {
  call: [{ id: "header", sections: ["banner", "avatar"] }],
  card: [
    { id: "header", sections: ["banner", "avatar", "statusBubble"] },
    { id: "body", sections: ["identity", "badges", "bio", "memberSince", "roles", "mutualSummary"] },
  ],
  panel: [
    { id: "header", sections: ["banner", "avatar", "statusBubble"] },
    {
      id: "body",
      sections: ["identity", "badges", "bio", "memberSince", "roles", "mutualServers", "mutualFriends"],
    },
  ],
  full: [
    { id: "header", sections: ["banner", "avatar", "statusBubble"] },
    { id: "body", sections: ["identity", "badges", "tabs"] },
  ],
};

export interface ProfileTab {
  id: ProfileTabId;
  label: (model: ProfileViewModel) => string;
  sections: ProfileSectionId[];
}

/** the full profile's tabs; the mutual ones are left out of your own profile */
export const PROFILE_TABS: ProfileTab[] = [
  { id: "about", label: () => "About me", sections: ["bio", "memberSince", "roles"] },
  {
    id: "servers",
    label: (model) => (model.loaded ? `Mutual servers (${model.mutualServers.length})` : "Mutual servers"),
    sections: ["mutualServers"],
  },
  {
    id: "friends",
    label: (model) => (model.loaded ? `Mutual friends (${model.mutualFriends.length})` : "Mutual friends"),
    sections: ["mutualFriends"],
  },
];
