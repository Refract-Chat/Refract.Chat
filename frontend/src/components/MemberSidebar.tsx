import { useMemo } from "react";
import { useDisplayName } from "../hooks/useDisplayName";
import { usePresenceLookup } from "../hooks/usePresence";
import { useChannelMembers } from "../hooks/useChannelMembers";
import { useServer, useServerMemberList, useServerRoles } from "../hooks/useServers";
import { cn } from "./ui/utils";
import {
  IServerRole,
  IUserFull,
  UserActiveStatusLabels,
  groupMembersByRole,
  replaceEmojiTokens,
  roleNameColor,
  type MemberGroup,
} from "@refract-chat/sdk";
import { UserAvatar } from "./UserAvatar";
import { MemberListSkeleton } from "./LoadingStates";
import { BeamSidebar } from "./beam/BeamSidebar";
import { UserMenu } from "./UserMenu";
import { UserPeerIndicators } from "./UserPeerIndicators";
import { BotBadge } from "./BotBadge";
import { FederationPill } from "./FederationPill";
import { StatusEmoji } from "./PortableEmoji";
import { onlineMobilePlatform, presenceLabel } from "../lib/presence";

interface MemberSidebarProps {
  open: boolean;
  isVoice?: boolean;
  /** the conversation shown: the users with access to it come from the channel member store */
  channelId?: number;
  /** a private conversation's own members, shown instead */
  members?: IUserFull[];
  /** set for a server channel: members are grouped under their most senior role */
  serverId?: number | null;
}

/**
 * The people in a conversation. In a server they are grouped by their most
 * senior role, each person once, with the offline ones at the end; elsewhere
 * simply online and offline.
 */
export function MemberSidebar({ open, isVoice = false, channelId, members: ownMembers, serverId }: MemberSidebarProps) {
  const getDisplayName = useDisplayName();
  const presenceOf = usePresenceLookup();
  // loaded while the sidebar is collapsed too, so the list is there when it opens
  const { members: accessible, isLoading } = useChannelMembers(ownMembers ? null : channelId, serverId);
  const members = ownMembers ?? accessible;
  const server = useServer(serverId);
  const roles = useServerRoles(serverId);
  const memberships = useServerMemberList(serverId);

  // status comes from the user store, which follows status events; the list's own is from when it loaded
  const listed = useMemo(() => {
    if (!open) return [];
    return members
      .filter((user) => user && user.username)
      .map((user) => {
        const live = presenceOf(user.id);
        return live ? { ...user, ...live } : user;
      });
  }, [open, members, presenceOf]);

  // each member's roles as the server has them now: the list's own copies can
  // carry an old name or colour
  const rolesByUserId = useMemo(() => {
    if (!open) return new Map<number, IServerRole[]>();
    const current = new Map<number, IServerRole>(roles.map((role) => [role.id, role]));
    const byUser = new Map<number, IServerRole[]>();
    memberships.forEach((membership) => {
      byUser.set(
        membership.userId,
        (membership.roles ?? []).map((role) => current.get(role.id) ?? role),
      );
    });
    return byUser;
  }, [open, memberships, roles]);

  const groups = useMemo<MemberGroup<IUserFull>[]>(() => {
    if (!open) return [];
    // by the name shown, which is a member's nickname when they have one
    const byName = (a: IUserFull, b: IUserFull) =>
      getDisplayName(a.id, serverId, a.username).localeCompare(getDisplayName(b.id, serverId, b.username), undefined, {
        sensitivity: "base",
      });
    if (server) return groupMembersByRole(listed, rolesByUserId, byName);
    return groupMembersByRole(listed, new Map(), byName);
  }, [open, server, listed, rolesByUserId, getDisplayName, serverId]);

  return (
    <div
      data-shell-divider
      aria-hidden={!open}
      className={cn(
        "flex flex-col bg-black/20 transition-[width] duration-300 ease-in-out border-white/10",
        open ? "w-60 border-l overflow-hidden" : "w-0 border-l-0 pointer-events-none",
      )}>
      <div
        data-beam-member-list
        inert={!open}
        className={cn("w-60 min-h-0 flex-1 overflow-y-auto p-3 space-y-6 custom-scrollbar", !open && "invisible")}>
        {open &&
          (isLoading ? (
            <MemberListSkeleton />
          ) : (
            groups.map((group) => (
              <div key={group.key} data-member-group={group.key}>
                <h3 className="text-xs font-bold text-white/40 uppercase tracking-wide px-2 mb-2">
                  {group.title} — {group.members.length}
                </h3>
                <div className="space-y-0.5">
                  {group.members.map((member) => (
                    <MemberItem
                      key={member.id}
                      member={member}
                      nameColor={roleNameColor(rolesByUserId.get(member.id)) ?? undefined}
                      serverId={server?.id}
                    />
                  ))}
                </div>
              </div>
            ))
          ))}
      </div>
      <BeamSidebar open={open} isVoice={isVoice} />
    </div>
  );
}

function MemberItem({ member, nameColor, serverId }: { member: IUserFull; nameColor?: string; serverId?: number }) {
  const getDisplayName = useDisplayName();
  if (!member || !member.username) {
    return null;
  }
  const mobilePlatform = onlineMobilePlatform(member.activeStatus, member.mobilePlatform);

  return (
    <UserMenu
      userId={member.id}
      username={member.username}
      serverId={serverId}
      cardSide="left"
      cardAlign="center"
      dragToSplit
      messageOnDoubleClick>
      <div
        data-member-user-id={member.id}
        className="flex items-center gap-3 p-2 rounded-md hover:bg-white/5 cursor-pointer group transition-colors">
        <UserAvatar
          user={member}
          size="sm"
          showStatus={true}
          statusBorderClassName="border-0"
          statusClassName={cn(
            "w-3 h-3 -bottom-0.5 -right-0.5 shadow-[0_0_4px_rgba(0,0,0,0.35)]",
            member.activeStatus === "online" && "bg-emerald-500 text-emerald-500",
            member.activeStatus === "idle" && "bg-amber-500",
            member.activeStatus === "dnd" && "bg-red-500",
            member.activeStatus === "busy" && "bg-orange-500",
            member.activeStatus === "offline" && "bg-slate-500",
          )}
        />

        <div className="flex-1 min-w-0">
          <div className="flex flex-col">
            <span className="flex items-center gap-1.5 min-w-0">
              <span
                className="text-sm font-medium truncate leading-tight"
                style={nameColor ? { color: nameColor } : undefined}>
                {getDisplayName(member.id, serverId, member.username)}
              </span>
              <UserPeerIndicators userId={member.id} />
              <BotBadge isBot={member.isBot} />
            </span>
            <div className="flex items-center gap-1 min-w-0 leading-tight">
              {member.activeStatus !== "offline" && !mobilePlatform && member.statusEmoji && (
                <span className="text-[10px] shrink-0">
                  <StatusEmoji emoji={member.statusEmoji} />
                </span>
              )}
              <span
                className="text-[10px] text-white/50 truncate"
                title={
                  mobilePlatform
                    ? [replaceEmojiTokens(member.statusEmoji ?? ""), member.statusMessage].filter(Boolean).join(" ") ||
                      undefined
                    : undefined
                }>
                {member.activeStatus === "offline"
                  ? UserActiveStatusLabels.offline
                  : mobilePlatform
                    ? presenceLabel(member.activeStatus, mobilePlatform)
                    : member.statusMessage || UserActiveStatusLabels[member.activeStatus]}
              </span>
            </div>
            <FederationPill instance={member.instance} className="mt-1 max-w-full self-start text-[10px] leading-3" />
          </div>
        </div>
      </div>
    </UserMenu>
  );
}
