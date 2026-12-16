import { ChannelType, mostRecentUnreadConversation } from "@refract-chat/sdk";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Home, Inbox, Users } from "lucide-react";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServers } from "../../hooks/useServers";
import { useFriendIds, useIncomingRequestCount } from "../../hooks/useFriends";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { useNotificationSettings } from "../../contexts/NotificationSettingsContext";
import {
  isNewerServerUnreadSource,
  serverUnreadNotification,
  type ServerUnreadSourceVersion,
} from "../../lib/serverUnreadNotification";
import { isConversationInView, isConversationOpen } from "../../lib/notifications";
import { getPrivateChannelDisplayName } from "../../lib/channelNames.ts";
import { requestComposerFocus } from "../../lib/composerFocus";
import { latestUnread } from "../../lib/latestUnread";
import { setLatestUnreadHandler } from "../../lib/shell";
import { ServerGlyph } from "../ServerGlyph";
import { ServerMenu } from "../ServerMenu";
import { UnreadBadge } from "../UnreadBadge";
import { UserAvatar } from "../UserAvatar";
import { Tooltip, TooltipTrigger } from "../ui/tooltip";
import { useShell } from "./ShellContext";
import { FusionDock } from "./FusionDock";
import { ServerActivityAnchor, describeServerActivity, useServerActivityLookup } from "./ServerActivityBadges";
import { ServerUsersPreview } from "./ServerUsersPreview";
import { ReadContextMenu } from "./ReadContextMenu";
import { useServerChannels } from "../../hooks/useChannels";
import { useConversations } from "../../hooks/useConversations";
import { useSelectedChannelId, useSelectedServerId } from "../../hooks/useSelection";
import { useUnreadPart } from "../../hooks/useUnread";
import { unreadActions } from "../../lib/unreadActions";
import { useCalendarInvitations } from "../../hooks/useCalendarInvitations";
import { calendarInvitationStore } from "../../lib/stores/calendarInvitationStore";

interface DockItem {
  key: string;
  label: string;
  icon: ReactNode;
  action: () => void;
  active: boolean;
  count?: number;
  mentions?: number;
  server?: ServerRecord;
  description?: string;
  /** a direct message with someone whose chat is unread */
  direct?: boolean;
  serverNotification?: boolean;
  accessibleLabel?: string;
  read?: { scope: string; label: string; channelIds?: number[]; serverIds?: number[] };
}

async function markReadItems(ids: number[], markRead: (id: number) => Promise<void>) {
  let failed = false;
  for (const id of ids) {
    try {
      await markRead(id);
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Some messages could not be marked as read.");
}

// one direct message at a time: the most recent, so the dock stays short
const MAX_DIRECT_ITEMS = 1;
// the dock's count pills, a size under the default corner badge
const DOCK_BADGE = "h-4 min-w-4 px-[3px] text-[9px]";

/**
 * The server the dock offers: the one whose voice channel the user is in, as
 * the way back to it from anywhere else, to the text channel last read there.
 * Null outside a call, and in a private call, which belongs to no server.
 * Voice channels are not remembered: reselecting one can rejoin the call.
 */
function useDockServer() {
  const { voiceServerId } = useShell();
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const serverChannels = useServerChannels(selectedServerId);
  const servers = useServers();
  // by server, since the call's server can be left to browse others and come back to
  const [lastRead, setLastRead] = useState<Record<number, number>>({});
  useEffect(() => {
    if (selectedServerId === null) return;
    const channel = serverChannels.find((item) => item.id === selectedChannelId && item.serverId === selectedServerId);
    if (!channel || channel.type === ChannelType.SERVER_VOICE) return;
    setLastRead((previous) =>
      previous[selectedServerId] === channel.id ? previous : { ...previous, [selectedServerId]: channel.id },
    );
  }, [selectedServerId, selectedChannelId, serverChannels]);
  const server = servers.find((item) => item.id === voiceServerId);
  return server ? { server, channelId: lastRead[server.id] ?? null } : null;
}

export function ShellNavigation() {
  const shell = useShell();
  const privateUnreadCount = useUnreadPart("privateUnreadCount");
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const mentionsByChannel = useUnreadPart("mentionsByChannel");
  const unreadByServer = useUnreadPart("unreadByServer");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const unreadServerSources = useUnreadPart("unreadServerSources");
  const serverUnreadActivityByChannel = useUnreadPart("serverUnreadActivityByChannel");
  const { markChannelRead, markServerRead } = unreadActions;
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const servers = useServers();
  const privateChannels = useConversations();
  const serverChannels = useServerChannels(selectedServerId);
  const incomingRequestCount = useIncomingRequestCount();
  const currentUser = useCurrentUser();
  const { isChannelMuted } = useNotificationSettings();
  const accountKey = currentUser ? `${currentUser.id}/${currentUser.guid}` : null;
  const [dismissedServerSnapshot, setDismissedServerSnapshot] = useState<{
    accountKey: string | null;
    sources: Record<string, ServerUnreadSourceVersion>;
    activityVersions: Record<number, number>;
    dismissedAtByServer: Record<number, number>;
  } | null>(null);
  useEffect(() => setDismissedServerSnapshot(null), [accountKey]);
  const openFriends = () => {
    const latest = mostRecentUnreadConversation(privateChannels, unreadByChannel, mentionsByChannel);
    if (latest) {
      shell.openChannel(latest.id, null);
      requestComposerFocus(latest.id);
    } else shell.goFriends();
  };
  const dockServer = useDockServer();
  const activityOf = useServerActivityLookup();
  const inDM = shell.page === "conversation" && selectedServerId === null;
  const inServer = shell.page === "conversation" && dockServer !== null && selectedServerId === dockServer.server.id;
  // The chat on screen is already being read, so it never gets a button, even for a message that arrives
  // as it is open. The newest other direct message with unread messages or mentions gets one, as
  // mostRecentUnreadConversation orders them. Reading a chat clears its count, so its button leaves on its own.
  const openDirectId = inDM ? (shell.primaryChannelId ?? null) : null;
  const unreadDirects = privateChannels
    .filter(
      (channel) =>
        !channel.hiddenAt &&
        channel.id !== openDirectId &&
        channel.members?.length === 2 &&
        ((unreadByChannel[channel.id] ?? 0) > 0 || (mentionsByChannel[channel.id] ?? 0) > 0),
    )
    .sort((a, b) => (Date.parse(b.lastMessageAt ?? "") || 0) - (Date.parse(a.lastMessageAt ?? "") || 0) || b.id - a.id)
    .slice(0, MAX_DIRECT_ITEMS);
  const directItems: DockItem[] = unreadDirects.flatMap((channel) => {
    const peer = channel.members?.find((member) => member.userId !== currentUser?.id);
    if (!peer) return [];
    const name = getPrivateChannelDisplayName(channel, currentUser?.id);
    return [
      {
        key: `direct-${channel.id}`,
        label: name,
        icon: (
          <UserAvatar user={peer.user} userId={peer.userId} name={name} size="sm" avatarClassName="size-5 text-[8px]" />
        ),
        action: () => {
          shell.openChannel(channel.id, null);
          requestComposerFocus(channel.id);
        },
        active: shell.page === "conversation" && shell.primaryChannelId === channel.id,
        count: unreadByChannel[channel.id] ?? 0,
        mentions: mentionsByChannel[channel.id] ?? 0,
        direct: true,
        read: { scope: name, label: "Mark all as read", channelIds: [channel.id] },
      },
    ];
  });
  // the chat on screen and the docked chat show their own counts, so Friends leaves those messages out
  const shownUnread =
    (openDirectId === null ? 0 : (unreadByChannel[openDirectId] ?? 0)) +
    directItems.reduce((total, item) => total + (item.count ?? 0), 0);
  const notificationInput = {
    sources: unreadServerSources,
    loadedChannels: serverChannels,
    unreadByChannel,
    mentionsByChannel,
    unreadByServer,
    mentionsByServer,
    isMuted: (channelId: number, serverId: number) => isChannelMuted(channelId, serverId),
  };
  const notification = serverUnreadNotification({ ...notificationInput, servers });
  const connectedNotification = dockServer
    ? serverUnreadNotification({ ...notificationInput, servers: [dockServer.server] })
    : null;
  const otherNotification = dockServer
    ? serverUnreadNotification({
        ...notificationInput,
        servers: servers.filter((server) => server.id !== dockServer.server.id),
      })
    : notification;
  const dismissServerNotifications = (
    serverIds = [...new Set(notification?.unreadSources.map((source) => source.serverId) ?? [])],
  ) => {
    if (!notification) return;
    const serverSet = new Set(serverIds);
    const sources: Record<string, ServerUnreadSourceVersion> = Object.fromEntries(
      Object.entries(notification.sourceVersions).filter(([key]) => serverSet.has(Number(key.split("/")[0]))),
    );
    // Read channels can retain earlier arrival activity; baseline those too so a
    // stale unread summary cannot revive an event that predates this dismissal.
    // A channel read elsewhere may already be gone from the sources (a refresh drops
    // it), so its arrival is its baseline: the dismissal time cannot stand in for a
    // message timestamp from a server clock that runs ahead.
    const activityVersions: Record<number, number> = {};
    for (const [id, activity] of Object.entries(serverUnreadActivityByChannel)) {
      if (!serverSet.has(activity.serverId)) continue;
      activityVersions[Number(id)] = activity.version;
      const key = `${activity.serverId}/${id}`;
      if (isNewerServerUnreadSource(activity, sources[key]))
        sources[key] = { at: activity.at, messageId: activity.messageId };
    }
    const at = Date.now();
    setDismissedServerSnapshot((previous) => {
      const before = previous?.accountKey === accountKey ? previous : null;
      return {
        accountKey,
        sources: { ...before?.sources, ...sources },
        activityVersions: { ...before?.activityVersions, ...activityVersions },
        dismissedAtByServer: {
          ...before?.dismissedAtByServer,
          ...Object.fromEntries(serverIds.map((id) => [id, at])),
        },
      };
    });
  };
  const dismissal = dismissedServerSnapshot?.accountKey === accountKey ? dismissedServerSnapshot : null;
  const isNotificationVisible = (item: typeof notification) =>
    item?.unreadSources.some((source) => {
      const dismissedAt = dismissal?.dismissedAtByServer[source.serverId];
      if (!dismissal || dismissedAt === undefined) return true;
      if (source.channelId !== null && isConversationInView(source.channelId, selectedChannelId)) return false;
      const activity = source.channelId === null ? undefined : serverUnreadActivityByChannel[source.channelId];
      if (activity && activity.version > (dismissal.activityVersions[source.channelId!] ?? 0)) {
        if (activity.notify) return true;
        // Eligibility was captured at arrival, before a same-turn navigation can
        // move away from a message already on screen or change its mute setting.
        if (source.at <= activity.at) return false;
      }
      // Read summaries can change MAX(id) at the same timestamp. Only an actually
      // newer timestamp restores a snapshot from API data; live events use versions.
      return source.at > (dismissal.sources[source.key]?.at ?? dismissedAt);
    });
  const openNotification = (item: NonNullable<typeof notification>) => {
    // Dismiss only this group before asynchronous navigation/read updates.
    dismissServerNotifications([...new Set(item.unreadSources.map((source) => source.serverId))]);
    if (item.channelId === null) shell.openServer(item.server.id);
    else {
      shell.openChannel(item.channelId, item.server.id);
      requestComposerFocus(item.channelId);
    }
  };
  // Messages already on screen must not revive the dismissed snapshot if navigation
  // moves away before their read acknowledgement comes back.
  useEffect(() => {
    if (!notification) return;
    setDismissedServerSnapshot((previous) => {
      if (!previous || previous.accountKey !== accountKey) return previous;
      let sources = previous.sources;
      let activityVersions = previous.activityVersions;
      for (const source of notification.unreadSources) {
        if (
          previous.dismissedAtByServer[source.serverId] === undefined ||
          source.channelId === null ||
          !isConversationInView(source.channelId, selectedChannelId)
        )
          continue;
        if (isNewerServerUnreadSource(source, sources[source.key])) {
          if (sources === previous.sources) sources = { ...sources };
          sources[source.key] = source;
        }
        const activity = serverUnreadActivityByChannel[source.channelId];
        if (activity && activity.version > (activityVersions[source.channelId] ?? 0)) {
          if (activityVersions === previous.activityVersions) activityVersions = { ...activityVersions };
          activityVersions[source.channelId] = activity.version;
        }
      }
      return sources === previous.sources && activityVersions === previous.activityVersions
        ? previous
        : { ...previous, sources, activityVersions };
    });
  }, [notification, accountKey, selectedChannelId, serverUnreadActivityByChannel]);
  // The desktop app's notifications key (lib/shell): what the dock's newest unread button would open, direct
  // messages and groups before servers (lib/latestUnread). It reads only by opening, and with nothing unread
  // it does nothing; the window has already come forward. Run from a ref, so it is registered once.
  const openLatestUnread = useRef(() => {});
  openLatestUnread.current = () => {
    const latest = latestUnread({
      ...notificationInput,
      servers,
      conversations: privateChannels,
      onScreen: (channelId) => isConversationOpen(channelId, selectedChannelId),
      callServerId: dockServer?.server.id ?? null,
    });
    if (latest?.kind === "conversation") {
      shell.openChannel(latest.channelId, null);
      requestComposerFocus(latest.channelId);
    } else if (latest) openNotification(latest.notification);
  };
  useEffect(() => setLatestUnreadHandler(() => openLatestUnread.current()), []);
  const connectedUnread = isNotificationVisible(connectedNotification) ? connectedNotification : null;
  const unreadServerItems: DockItem[] =
    otherNotification && isNotificationVisible(otherNotification)
      ? [
          {
            key: "server-notifications",
            label: otherNotification.server.name,
            icon: (
              <ServerActivityAnchor serverId={otherNotification.server.id}>
                <ServerGlyph
                  name={otherNotification.server.name}
                  icon={otherNotification.server.icon}
                  className="shell-dock-server-glyph size-5 text-[8px]"
                />
              </ServerActivityAnchor>
            ),
            action: () => openNotification(otherNotification),
            active: false,
            server: otherNotification.server,
            serverNotification: true,
            accessibleLabel: `Server notifications, ${otherNotification.unread} unread across ${otherNotification.serverCount} ${otherNotification.serverCount === 1 ? "server" : "servers"}. Latest in ${otherNotification.server.name}`,
            description: `${otherNotification.unread} unread across ${otherNotification.serverCount} ${otherNotification.serverCount === 1 ? "server" : "servers"}. Latest in ${otherNotification.server.name}`,
            count: otherNotification.unread,
            mentions: otherNotification.mentions,
            read: {
              scope: "All servers with unread messages",
              label: "Mark all server notifications as read",
              serverIds: [...new Set(otherNotification.unreadSources.map((source) => source.serverId))],
            },
          },
        ]
      : [];
  const items: DockItem[] = [
    {
      key: "home",
      label: "Home",
      icon: <Home size={19} aria-hidden />,
      action: shell.goHome,
      active: shell.page === "home",
      read: {
        scope: "All servers",
        label: "Mark all servers as read",
        serverIds: [...new Set(notification?.unreadSources.map((source) => source.serverId) ?? [])],
      },
    },
    {
      key: "friends",
      label: "Friends",
      icon: <Users size={19} aria-hidden />,
      action: openFriends,
      active: shell.page === "friends" || inDM,
      count: incomingRequestCount + privateUnreadCount - shownUnread,
      read: {
        scope: "Direct messages and groups",
        label: "Mark all conversations as read",
        channelIds: privateChannels
          .filter(
            (channel) =>
              !channel.hiddenAt && ((unreadByChannel[channel.id] ?? 0) > 0 || (mentionsByChannel[channel.id] ?? 0) > 0),
          )
          .map((channel) => channel.id),
      },
    },
    // the call's server sits after Friends for as long as the call lasts
    ...(dockServer
      ? [
          {
            // keyed by server so a different one pops in afresh
            key: `server-${dockServer.server.id}`,
            label: dockServer.server.name,
            icon: (
              <ServerActivityAnchor serverId={dockServer.server.id}>
                <ServerGlyph
                  name={dockServer.server.name}
                  icon={dockServer.server.icon}
                  className="shell-dock-server-glyph size-5 text-[8px]"
                />
              </ServerActivityAnchor>
            ),
            description: [
              describeServerActivity(activityOf(dockServer.server.id)),
              connectedUnread && `${connectedUnread.unread} unread`,
            ]
              .filter(Boolean)
              .join(" · "),
            count: connectedUnread?.unread,
            mentions: connectedUnread?.mentions,
            action: () =>
              connectedUnread
                ? openNotification(connectedUnread)
                : inServer || dockServer.channelId === null
                  ? shell.openServer(dockServer.server.id)
                  : shell.openChannel(dockServer.channelId, dockServer.server.id),
            active: inServer,
            server: dockServer.server,
          },
        ]
      : []),
  ];
  const dockItems = [...items, ...unreadServerItems, ...directItems];
  return (
    <FusionDock>
      {dockItems.map(
        ({
          key,
          label,
          icon,
          action,
          active,
          count,
          mentions,
          server,
          description,
          direct,
          serverNotification,
          accessibleLabel,
          read,
        }) => {
          const button = (
            <button
              key={key}
              type="button"
              onClick={action}
              aria-current={active ? "page" : undefined}
              aria-label={accessibleLabel ?? (direct ? `Direct message from ${label}` : label)}
              title={accessibleLabel ?? (direct ? `Direct message from ${label}` : label)}
              data-dock-server={!!server || undefined}
              data-dock-server-notification={serverNotification || undefined}
              data-dock-direct={direct || undefined}>
              {icon}
              <span className="shell-dock-label">{label}</span>
              <UnreadBadge count={count ?? 0} mentions={mentions ?? 0} placement="corner" className={DOCK_BADGE} />
            </button>
          );
          const item = read ? (
            <ReadContextMenu
              key={key}
              scope={read.scope}
              label={read.label}
              disabled={!(read.channelIds?.length || read.serverIds?.length)}
              onMarkRead={async () => {
                if (read.serverIds) dismissServerNotifications(read.serverIds);
                try {
                  if (read.serverIds) await markReadItems(read.serverIds, markServerRead);
                  else await markReadItems(read.channelIds ?? [], markChannelRead);
                } catch (error) {
                  if (read.serverIds) setDismissedServerSnapshot(null);
                  throw error;
                }
              }}>
              {server ? <TooltipTrigger asChild>{button}</TooltipTrigger> : button}
            </ReadContextMenu>
          ) : server ? (
            <ServerMenu server={server}>
              <TooltipTrigger asChild>{button}</TooltipTrigger>
            </ServerMenu>
          ) : (
            button
          );
          return server ? (
            <Tooltip key={key} delayDuration={250}>
              {item}
              <ServerUsersPreview server={server} side="top" description={description} />
            </Tooltip>
          ) : (
            item
          );
        },
      )}
    </FusionDock>
  );
}

export function InboxButton() {
  const invitations = useCalendarInvitations();
  const shell = useShell();
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const { markChannelRead } = unreadActions;
  const privateChannels = useConversations();
  const currentUser = useCurrentUser();
  const friendIds = useFriendIds();
  const inbox = privateChannels.filter(
    (channel) =>
      channel.messagingRefusal !== "messaging_blocked" &&
      !channel.hiddenAt &&
      channel.members?.some((member) => member.userId !== currentUser?.id && !friendIds.has(member.userId)),
  );
  const messageUnread = inbox.reduce((count, channel) => count + (unreadByChannel[channel.id] ?? 0), 0);
  const unread = messageUnread + invitations.unreadCount;
  const unreadLabel = invitations.unreadCount
    ? `${messageUnread} unread messages, ${invitations.unreadCount} unread event invitations`
    : `${unread} unread messages`;
  const unreadIds = inbox.filter((channel) => (unreadByChannel[channel.id] ?? 0) > 0).map((channel) => channel.id);
  return (
    <ReadContextMenu
      scope="Your inbox"
      label="Mark all inbox conversations as read"
      disabled={!unreadIds.length && !invitations.unreadCount}
      onMarkRead={async () => {
        await markReadItems(unreadIds, markChannelRead);
        if (invitations.unreadCount) await calendarInvitationStore.markRead();
      }}>
      <button
        type="button"
        className="shell-icon-button relative"
        onClick={shell.goInbox}
        aria-label="Inbox"
        title={unread ? `Inbox · ${unreadLabel}` : "Inbox"}
        aria-current={shell.page === "inbox" ? "page" : undefined}>
        <Inbox size={18} />
        <UnreadBadge count={unread} label={unreadLabel} placement="corner" />
      </button>
    </ReadContextMenu>
  );
}
