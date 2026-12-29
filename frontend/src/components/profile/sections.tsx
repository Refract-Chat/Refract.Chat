import { useId, useState, type ComponentType, type CSSProperties } from "react";
import { OptionTab, OptionTabList } from "../ui/option-tabs";
import { Globe } from "lucide-react";
import { displayUserAddress, INSTANCE_BADGE_SCOPE } from "@refract-chat/sdk";

import { getAssetUrl, isVideoMedia } from "../../lib/media";
import { getUserDisplayName, getUsername } from "../../lib/userNames";
import { BadgeIcon } from "../badges/BadgeIcon";
import { isAnimatedProfileImage, ProfileMedia } from "../ProfileMedia";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { cn } from "../ui/utils";
import { UserAvatar } from "../UserAvatar";
import { TurboBadge } from "../TurboBadge";
import { FederationPill } from "../FederationPill";
import { StatusEmoji } from "../PortableEmoji";
import { MobilePlatformIcon, mobilePlatformLabel } from "../MobilePlatformIcon";
import { onlineMobilePlatform, presenceLabel } from "../../lib/presence";
import { useProfileView, type ProfileTabId } from "./model";
import { PROFILE_TABS, type ProfileSectionId } from "./layouts";

/*
 * The pieces a profile is made of. Each reads the profile from context and
 * renders one self-contained block with stable class names, so layouts.ts can
 * put any of them anywhere and profile.css (or a profile's own CSS) can style
 * them without knowing where they ended up. A section with nothing to show
 * renders nothing.
 */

const formatDate = (date: Date) =>
  date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const initials = (name: string) => name.slice(0, 2).toUpperCase();

function ProfileBanner() {
  const { model, playMedia, surface } = useProfileView();
  const media = surface === "call" && model.background ? model.background : model.banner;
  // a video banner plays over its still, which stays the CSS background
  return (
    <div className="profile-banner" role="presentation">
      {media && (isVideoMedia(media) || isAnimatedProfileImage(media)) && (
        <ProfileMedia media={media} playing={playMedia} className="profile-banner-video" />
      )}
    </div>
  );
}

function ProfileAvatar() {
  const { model, playMedia } = useProfileView();
  const url = getAssetUrl(model.icon);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const shape = `avatar-shape-${model.shape}`;
  const mobilePlatform = onlineMobilePlatform(model.status?.activeStatus, model.status?.mobilePlatform);
  const statusLabel = model.status
    ? mobilePlatform
      ? mobilePlatformLabel(mobilePlatform)
      : presenceLabel(model.status.activeStatus)
    : null;

  return (
    <div className="profile-avatar" data-shape={model.shape}>
      <span className={cn("profile-avatar-ring", shape)} />
      {model.icon && (isVideoMedia(model.icon) || isAnimatedProfileImage(model.icon)) ? (
        <ProfileMedia media={model.icon} playing={playMedia} className={cn("profile-avatar-image", shape)} />
      ) : url && failedUrl !== url ? (
        <img
          key={url}
          className={cn("profile-avatar-image", shape)}
          src={url}
          alt=""
          draggable={false}
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <span className={cn("profile-avatar-fallback", shape)} aria-hidden>
          {initials(model.name)}
        </span>
      )}
      {model.turbo && <TurboBadge />}
      {model.status && statusLabel && (
        <span
          className="profile-status-dot"
          data-status={model.status.activeStatus}
          data-mobile-platform={mobilePlatform ?? undefined}
          role="img"
          aria-label={statusLabel}
          title={statusLabel}>
          {mobilePlatform && <MobilePlatformIcon platform={mobilePlatform} />}
        </span>
      )}
    </div>
  );
}

/** the custom status, as a thought bubble beside the picture */
function ProfileStatusBubble() {
  const { model } = useProfileView();
  const status = model.status;
  if (!status || status.activeStatus === "offline" || (!status.statusMessage && !status.statusEmoji)) return null;

  return (
    <div className="profile-status-bubble">
      {status.statusEmoji && (
        <span className="profile-status-emoji">
          <StatusEmoji emoji={status.statusEmoji} />
        </span>
      )}
      {status.statusMessage && <span className="profile-status-text">{status.statusMessage}</span>}
    </div>
  );
}

function ProfileIdentity() {
  const { model, surface } = useProfileView();
  const Heading = surface === "full" ? "h2" : "h3";
  return (
    <div className="profile-identity">
      <Heading className="profile-display-name">{model.name}</Heading>
      <div className="profile-handle">
        <span className="profile-username" title={displayUserAddress(model.username, { showAscii: true })}>
          {getUsername(model)}
        </span>
        {model.pronouns && (
          <>
            <span className="profile-handle-separator" aria-hidden>
              •
            </span>
            <span className="profile-pronouns">{model.pronouns}</span>
          </>
        )}
      </div>
      <FederationPill instance={model.instance} className="profile-federation mt-1" />
    </div>
  );
}

/**
 * The badges, each with a tooltip saying what it is and where it is from. The
 * tooltip is drawn outside the profile, so a profile's CSS cannot restyle it
 * into saying something else.
 */
function ProfileBadges() {
  const { model } = useProfileView();
  if (model.badges.length === 0 && !model.turbo) return null;

  return (
    <ul className="profile-badges" aria-label="Badges">
      {model.turbo && (
        <li className="profile-badge" data-badge-scope="turbo">
          <TurboBadge overlay={false} />
        </li>
      )}
      {model.badges.map((badge) => {
        const instance = badge.serverId === INSTANCE_BADGE_SCOPE;
        return (
          <li
            key={badge.badgeId}
            className="profile-badge"
            data-badge-id={badge.badgeId}
            data-badge-scope={instance ? "instance" : "server"}
            style={badge.color ? ({ "--profile-badge-color": badge.color } as CSSProperties) : undefined}>
            <Tooltip delayDuration={150}>
              <TooltipTrigger asChild>
                <span className="profile-badge-trigger" role="img" tabIndex={0} aria-label={badge.name}>
                  <BadgeIcon badge={badge} />
                </span>
              </TooltipTrigger>
              <TooltipContent
                side="top"
                className="max-w-64 border border-border bg-popover text-popover-foreground text-left">
                <p className="font-semibold">{badge.name}</p>
                {badge.description && <p className="text-muted-foreground">{badge.description}</p>}
                {badge.reason && <p className="mt-1 italic">{badge.reason}</p>}
                <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                  {instance ? "Instance badge" : `From ${badge.serverName ?? "a server"}`}
                </p>
              </TooltipContent>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

function ProfileBio() {
  const { model } = useProfileView();
  if (!model.bio) return null;
  return (
    <section className="profile-section profile-bio">
      <h4 className="profile-section-title">About me</h4>
      <p className="profile-bio-text">{model.bio}</p>
    </section>
  );
}

function ProfileMemberSince() {
  const { model } = useProfileView();
  if (!model.memberSince && !model.server?.joinedAt) return null;
  const serverIcon = getAssetUrl(model.server?.icon ?? null);

  return (
    <section className="profile-section profile-member-since">
      <h4 className="profile-section-title">Member since</h4>
      <div className="profile-member-since-dates">
        {model.memberSince && (
          <span className="profile-member-since-date" data-scope="instance" title="Joined this instance">
            <Globe size={14} aria-hidden />
            {formatDate(model.memberSince)}
          </span>
        )}
        {model.server?.joinedAt && (
          <span className="profile-member-since-date" data-scope="server" title={`Joined ${model.server.name}`}>
            {serverIcon ? (
              <img src={serverIcon} alt="" className="h-3.5 w-3.5 rounded object-cover" />
            ) : (
              <span aria-hidden className="text-[10px] font-semibold">
                {model.server.name.slice(0, 1).toUpperCase()}
              </span>
            )}
            {formatDate(model.server.joinedAt)}
          </span>
        )}
      </div>
    </section>
  );
}

function ProfileRoles() {
  const { model } = useProfileView();
  const roles = model.server?.roles ?? [];
  if (roles.length === 0) return null;
  return (
    <section className="profile-section profile-roles">
      <h4 className="profile-section-title">Roles</h4>
      <ul className="profile-roles-list">
        {roles.map((role) => (
          <li key={role.name} className="profile-role" style={{ "--profile-role-color": role.color } as CSSProperties}>
            <span className="profile-role-dot" aria-hidden />
            {role.name}
          </li>
        ))}
      </ul>
    </section>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "2 mutual servers  1 mutual friend", each opening the full profile at its own list */
function ProfileMutualSummary() {
  const { model, actions } = useProfileView();
  if (model.isSelf || !model.loaded) return null;
  const servers = model.mutualServers.length;
  const friends = model.mutualFriends.length;
  if (servers === 0 && friends === 0) return null;

  return (
    <div className="profile-mutual-summary">
      {servers > 0 && (
        <button
          type="button"
          className="profile-mutual-link"
          data-tab="servers"
          onClick={() => actions.openFullProfile?.("servers")}>
          {plural(servers, "mutual server", "mutual servers")}
        </button>
      )}
      {friends > 0 && (
        <button
          type="button"
          className="profile-mutual-link"
          data-tab="friends"
          onClick={() => actions.openFullProfile?.("friends")}>
          {plural(friends, "mutual friend", "mutual friends")}
        </button>
      )}
    </div>
  );
}

function ProfileMutualServers() {
  const { model, actions } = useProfileView();
  if (model.isSelf || !model.loaded) return null;
  return (
    <section className="profile-section profile-mutual-servers">
      <h4 className="profile-section-title">Mutual servers — {model.mutualServers.length}</h4>
      {model.mutualServers.length === 0 ? (
        <p className="profile-empty">No servers in common.</p>
      ) : (
        <ul className="profile-mutual-list">
          {model.mutualServers.map((server) => {
            const icon = getAssetUrl(server.icon);
            return (
              <li key={server.id}>
                <button type="button" className="profile-mutual-item" onClick={() => actions.openServer?.(server.id)}>
                  {icon ? (
                    <img src={icon} alt="" className="profile-mutual-icon" />
                  ) : (
                    <span className="profile-mutual-icon" aria-hidden>
                      {server.name.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="profile-mutual-name">{server.name}</span>
                    {server.nickname && <span className="profile-mutual-detail">as {server.nickname}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ProfileMutualFriends() {
  const { model, actions } = useProfileView();
  if (model.isSelf || !model.loaded) return null;
  return (
    <section className="profile-section profile-mutual-friends">
      <h4 className="profile-section-title">Mutual friends — {model.mutualFriends.length}</h4>
      {model.mutualFriends.length === 0 ? (
        <p className="profile-empty">No friends in common.</p>
      ) : (
        <ul className="profile-mutual-list">
          {model.mutualFriends.map((friend) => (
            <li key={friend.id}>
              <button type="button" className="profile-mutual-item" onClick={() => actions.openUser?.(friend.id)}>
                <UserAvatar user={friend} size="sm" />
                <span className="flex min-w-0 flex-col">
                  <span className="profile-mutual-name" title={displayUserAddress(friend.username)}>
                    {getUserDisplayName(friend)}
                  </span>
                  {friend.displayName && <span className="profile-mutual-detail">{getUsername(friend)}</span>}
                  <FederationPill instance={friend.instance} focusable={false} className="mt-1" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** the full profile's tabs: about, and what you have in common */
function ProfileTabs() {
  const tabId = useId();
  const { model, initialTab } = useProfileView();
  const tabs = PROFILE_TABS.filter((tab) => tab.id === "about" || !model.isSelf);
  const [selected, setSelected] = useState<ProfileTabId>(
    tabs.some((tab) => tab.id === initialTab) ? initialTab! : "about",
  );
  const current = tabs.find((tab) => tab.id === selected) ?? tabs[0];

  return (
    <div className="profile-section profile-tabs-section">
      {tabs.length > 1 && (
        <OptionTabList aria-label="Profile details" className="profile-tabs">
          {tabs.map((tab) => (
            <OptionTab
              key={tab.id}
              id={`${tabId}-tab-${tab.id}`}
              aria-controls={`${tabId}-panel-${tab.id}`}
              data-tab={tab.id}
              selected={tab.id === current.id}
              className="profile-tab"
              onClick={() => setSelected(tab.id)}>
              {tab.label(model)}
            </OptionTab>
          ))}
        </OptionTabList>
      )}
      <div
        role={tabs.length > 1 ? "tabpanel" : undefined}
        id={`${tabId}-panel-${current.id}`}
        aria-labelledby={tabs.length > 1 ? `${tabId}-tab-${current.id}` : undefined}
        className="profile-tab-panel"
        data-tab={current.id}>
        {current.sections.map((id) => (
          <ProfileSection key={id} id={id} />
        ))}
      </div>
    </div>
  );
}

export const PROFILE_SECTIONS: Record<ProfileSectionId, ComponentType> = {
  banner: ProfileBanner,
  avatar: ProfileAvatar,
  statusBubble: ProfileStatusBubble,
  identity: ProfileIdentity,
  badges: ProfileBadges,
  bio: ProfileBio,
  memberSince: ProfileMemberSince,
  roles: ProfileRoles,
  mutualSummary: ProfileMutualSummary,
  mutualServers: ProfileMutualServers,
  mutualFriends: ProfileMutualFriends,
  tabs: ProfileTabs,
};

export function ProfileSection({ id }: { id: ProfileSectionId }) {
  const Section = PROFILE_SECTIONS[id];
  return <Section />;
}
