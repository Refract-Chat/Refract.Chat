import { useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCheck,
  Grid2X2,
  Hash,
  Headphones,
  Inbox,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Star,
} from "lucide-react";
import {
  ChannelType,
  arrangeServerChannels,
  flattenChannelLayout,
  serverVoiceUsers,
  type IChannel,
  type IChannelCategory,
  type IChannelLiveUser,
} from "@refract-chat/sdk";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useNotificationSettings } from "../../contexts/NotificationSettingsContext";
import { useLiveChannels } from "../../hooks/useLiveChannels";
import { useServerFavourites } from "../../hooks/useServerFavourites";
import { useServers } from "../../hooks/useServers";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { getAssetUrl } from "../../lib/media";
import { ServerGlyph } from "../ServerGlyph";
import { FederationPill } from "../FederationPill";
import { ServerMenu } from "../ServerMenu";
import { UserAvatar } from "../UserAvatar";
import { UnreadBadge } from "../UnreadBadge";
import { useShell } from "./ShellContext";
import { ServerActivityAnchor } from "./ServerActivityBadges";
import { ConversationRow, useShellConversations } from "./ConversationSidebar";
import { useShellServers } from "./useShellServers";
import { requestComposerFocus } from "../../lib/composerFocus";
import { PageHeading } from "./PageHeading";
import { MarkAllReadButton } from "./MarkAllReadButton";
import { CalendarInvitations } from "../calendar/CalendarInvitations";
import { useCalendarInvitations } from "../../hooks/useCalendarInvitations";
import { calendarInvitationStore } from "../../lib/stores/calendarInvitationStore";
import { useConversationsLoading } from "../../hooks/useConversations";
import { useStartupStatus } from "../../hooks/useAppStatus";
import { appStore } from "../../lib/stores/appStore";
import { useUnreadPart } from "../../hooks/useUnread";
import "./pages.css";

function BackHome() {
  const { goHome } = useShell();
  return (
    <button type="button" className="shell-page-back" onClick={goHome}>
      <ArrowLeft size={14} />
      Back home
    </button>
  );
}

export function PageEmpty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="shell-page-empty">
      {icon}
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}

export function ShellInbox() {
  const calendarInvitations = useCalendarInvitations();
  const { entries } = useShellConversations();
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const isLoadingPrivateChannels = useConversationsLoading();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const incoming = entries.filter(
    (entry) => entry.isInbox && (!unreadOnly || !!(entry.channel && unreadByChannel[entry.channel.id])),
  );
  return (
    <section className="shell-page shell-inbox-page">
      <BackHome />
      <PageHeading page="inbox">
        <MarkAllReadButton
          channelIds={entries.filter((entry) => entry.isInbox && entry.channel).map((entry) => entry.channel!.id)}
          label="Mark all inbox conversations as read"
          extraUnreadCount={calendarInvitations.unreadCount}
          onMarkExtraRead={() => calendarInvitationStore.markRead()}
        />
      </PageHeading>
      <div className="shell-page-tabs">
        <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
          All messages
        </button>
        <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
          Unread
        </button>
      </div>
      <div className="shell-friend-list">
        {incoming.map((entry) => (
          <ConversationRow key={entry.key} entry={entry} />
        ))}
      </div>
      <CalendarInvitations unreadOnly={unreadOnly} />
      {isLoadingPrivateChannels && (
        <p className="shell-page-notice" role="status">
          <Loader2 size={17} className="animate-spin" />
          Loading your inbox...
        </p>
      )}
      {!isLoadingPrivateChannels &&
        !calendarInvitations.loading &&
        !calendarInvitations.error &&
        !incoming.length &&
        !calendarInvitations.invitations.some((item) => !unreadOnly || !item.readAt) && (
          <PageEmpty icon={<Inbox size={32} />} title="All quiet here.">
            {unreadOnly
              ? "You're caught up with new conversations."
              : "Event invitations and messages from people you haven't added as friends will appear here."}
          </PageEmpty>
        )}
    </section>
  );
}

/** who is in a voice room, as overlapping faces with the rest counted after them */
function VoiceFaces({ users, serverId }: { users: IChannelLiveUser[]; serverId: number }) {
  const getDisplayName = useDisplayName();
  if (!users.length) return null;
  const shown = users.slice(0, 4);
  const names = users.map((user) => getDisplayName(user.id, serverId, user.username));
  return (
    <span className="shell-voice-faces" title={names.join(", ")} aria-label={`In voice: ${names.join(", ")}`}>
      {shown.map((user) => (
        <UserAvatar
          key={user.id}
          userId={user.id}
          name={user.username}
          size="sm"
          avatarClassName="h-6 w-6 text-[9px]"
        />
      ))}
      {users.length > shown.length && <small>+{users.length - shown.length}</small>}
    </span>
  );
}

/** how many active channels a server's card lists before counting the rest */
const MAX_CARD_CHANNELS = 8;

function ServerCard({
  server,
  channels,
  categories,
  error,
  retry,
}: {
  server: ServerRecord;
  channels?: readonly IChannel[];
  categories?: readonly IChannelCategory[];
  error?: boolean;
  retry: () => void;
}) {
  const { openServer, openChannel } = useShell();
  const unreadByServer = useUnreadPart("unreadByServer");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const mentionsByChannel = useUnreadPart("mentionsByChannel");
  const liveChannels = useLiveChannels();
  const { isChannelMuted } = useNotificationSettings();
  const favourites = useServerFavourites();
  const favourite = favourites.isFavourite(server.id);
  const users = serverVoiceUsers(
    liveChannels,
    server.id,
    channels?.map((channel) => channel.id),
  );
  // only the rooms with something going on, laid out as the server's sidebar has them; a muted
  // room stays out unless someone mentioned you there
  const active = (channels ?? []).filter((channel) => {
    const mentions = mentionsByChannel[channel.id] ?? 0;
    const unread = unreadByChannel[channel.id] ?? 0;
    const inVoice = liveChannels[channel.id]?.users?.length ?? 0;
    if (isChannelMuted(channel.id, server.id)) return mentions > 0;
    return mentions > 0 || unread > 0 || inVoice > 0;
  });
  const arranged = arrangeServerChannels(active, categories ?? []);
  const listed = new Set(
    flattenChannelLayout(arranged)
      .slice(0, MAX_CARD_CHANNELS)
      .map((channel) => channel.id),
  );
  const sections = arranged
    .map((section) => ({ ...section, channels: section.channels.filter((channel) => listed.has(channel.id)) }))
    .filter((section) => section.channels.length > 0);
  const unlisted = active.length - listed.size;
  const banner = getAssetUrl(server.banner);
  return (
    <ServerMenu server={server}>
      <article
        className="shell-server-card shell-server-detailed"
        style={{ "--server-color": server.color || "var(--primary)" } as CSSProperties}>
        {/* the banner sits behind the name instead of above it, so the card stays short */}
        <div className="shell-server-backdrop" aria-hidden="true">
          {banner && <img src={banner} alt="" />}
        </div>
        <button type="button" className="shell-server-entry" onClick={() => openServer(server.id)}>
          <ServerActivityAnchor serverId={server.id} size="md">
            <ServerGlyph name={server.name} icon={server.icon} className="shell-server-badge h-12 w-12 text-base" />
          </ServerActivityAnchor>
          <span>
            <strong>{server.name}</strong>
            <FederationPill instance={server.instance} focusable={false} className="mt-1" />
            <small>{users.length ? `${users.length} in voice` : server.description || "Your usual place"}</small>
          </span>
          <ArrowUpRight size={16} />
        </button>
        <div className="shell-server-summary">
          <span>{unreadByServer[server.id] ? `${unreadByServer[server.id]} new messages` : "All caught up"}</span>
          <UnreadBadge count={0} mentions={mentionsByServer[server.id] ?? 0} />
          <button
            type="button"
            className="shell-server-favourite"
            aria-label={favourite ? `Remove ${server.name} from favourites` : `Add ${server.name} to favourites`}
            title={favourite ? "Remove from favourites" : "Add to favourites"}
            aria-pressed={favourite}
            onClick={() => favourites.toggle(server.id)}>
            <Star size={14} fill={favourite ? "currentColor" : "none"} aria-hidden />
          </button>
        </div>
        <div className="shell-server-channel-groups">
          {!channels && !error && (
            <p className="shell-page-notice" role="status">
              <Loader2 size={14} className="animate-spin" />
              Loading rooms...
            </p>
          )}
          {error && (
            <button type="button" className="shell-page-back" onClick={retry}>
              <RefreshCw size={13} />
              Retry loading rooms
            </button>
          )}
          {channels && (
            <>
              {sections.map(({ category, channels: inCategory }, index) => (
                <div className="shell-server-channel-group" key={category?.id ?? "uncategorised"}>
                  {category && <h3>{category.name}</h3>}
                  {inCategory.map((channel) => (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => {
                        openChannel(channel.id, server.id);
                        if (channel.type !== ChannelType.SERVER_VOICE) requestComposerFocus(channel.id);
                      }}>
                      {channel.type === ChannelType.SERVER_VOICE ? <Headphones size={14} /> : <Hash size={14} />}
                      <span>{channel.name}</span>
                      {channel.type === ChannelType.SERVER_VOICE ? (
                        <VoiceFaces users={liveChannels[channel.id]?.users ?? []} serverId={server.id} />
                      ) : (
                        <UnreadBadge
                          count={unreadByChannel[channel.id] ?? 0}
                          mentions={mentionsByChannel[channel.id] ?? 0}
                        />
                      )}
                    </button>
                  ))}
                  {index === sections.length - 1 && unlisted > 0 && (
                    <small className="shell-channel-quiet">+{unlisted} more active</small>
                  )}
                </div>
              ))}
              {!sections.length && (
                <div className="shell-server-channel-group">
                  <small className="shell-channel-quiet">All quiet right now</small>
                </div>
              )}
            </>
          )}
        </div>
      </article>
    </ServerMenu>
  );
}

type ServerFilter = "all" | "active" | "unread";

const SERVER_FILTERS: { id: ServerFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "unread", label: "Unread" },
];

/** what each filter shows when nothing passes it */
const EMPTY_FILTER: Record<ServerFilter, { icon: ReactNode; title: string; body: string }> = {
  all: {
    icon: <Grid2X2 size={32} />,
    title: "Find your people.",
    body: "Join a server with an invite, or create a place of your own.",
  },
  active: {
    icon: <Headphones size={32} />,
    title: "Nobody's in voice.",
    body: "When people jump into a voice channel, their server shows up here.",
  },
  unread: {
    icon: <CheckCheck size={32} />,
    title: "You're all caught up.",
    body: "Servers with new messages or mentions show up here.",
  },
};

export function ShellServers() {
  const unreadByServer = useUnreadPart("unreadByServer");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const { loading: isLoadingInitialData, error: initialDataError } = useStartupStatus();
  const retryInitialDataLoad = appStore.startup.retry;
  const servers = useServers();
  const { usersCanCreateServers } = useInstanceConfig();
  const currentUser = useCurrentUser();
  const liveChannels = useLiveChannels();
  const { createServer, joinServer } = useShell();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ServerFilter>("all");
  const { ids: favouriteIds } = useServerFavourites();
  // Active is a server with someone in its voice rooms; Unread, one with a badge, so
  // what a server's mute settings keep off its badge keeps it off this list too
  const voiceCounts = new Map(servers.map((server) => [server.id, serverVoiceUsers(liveChannels, server.id).length]));
  const inVoice = (server: ServerRecord) => voiceCounts.get(server.id) ?? 0;
  const unread = (server: ServerRecord) => unreadByServer[server.id] ?? 0;
  const mentions = (server: ServerRecord) => mentionsByServer[server.id] ?? 0;
  const passes: Record<ServerFilter, (server: ServerRecord) => boolean> = {
    all: () => true,
    active: (server) => inVoice(server) > 0,
    unread: (server) => unread(server) > 0 || mentions(server) > 0,
  };
  const count = (id: ServerFilter) => servers.filter(passes[id]).length;
  const matchesSearch = (server: ServerRecord) =>
    `${server.name} ${server.description || ""}`.toLowerCase().includes(query.trim().toLowerCase());
  // the filter's servers, busiest first: the most people in voice, or the most mentions and
  // then messages; sort is stable, so the rest keep their own order
  const shown = (list: ServerRecord[]) => {
    const kept = list.filter((server) => passes[filter](server) && matchesSearch(server));
    if (filter === "active") return kept.sort((a, b) => inVoice(b) - inVoice(a));
    if (filter === "unread") return kept.sort((a, b) => mentions(b) - mentions(a) || unread(b) - unread(a));
    return kept;
  };
  const favourites = favouriteIds
    .map((id) => servers.find((server) => server.id === id))
    .filter((server): server is ServerRecord => !!server);
  const matchingFavourites = shown(favourites);
  const matching = shown(servers.filter((server) => !favouriteIds.includes(server.id)));
  // All keeps the favourites in view even when empty, to say how to add some; a filter shows only what passes
  const showFavourites = filter === "all" || matchingFavourites.length > 0;
  // with every server starred, the favourites are the whole list and there is nothing "more" to show
  const allFavourited = servers.every((server) => favouriteIds.includes(server.id));
  const showOthers = filter === "all" ? !allFavourited : matching.length > 0;
  const previews = useShellServers([...matchingFavourites, ...matching].map((server) => server.id));
  // matches the server's check: instance MOD/ADMIN can always create servers
  const canCreateServers =
    usersCanCreateServers || currentUser?.instanceRole === "ADMIN" || currentUser?.instanceRole === "MOD";
  const empty = EMPTY_FILTER[filter];
  const name = currentUser?.displayName || currentUser?.username;
  return (
    <section className="shell-page shell-servers-page">
      <header className="shell-page-heading" data-page-heading="home">
        <h1 className="shell-home-greeting">{name ? `Sup ${name}` : "Sup"}</h1>
        <div className="shell-page-actions">
          <MarkAllReadButton serverIds={servers.map((server) => server.id)} label="Mark all servers as read" />
          <button type="button" className="shell-page-button" onClick={joinServer}>
            <Plus size={16} />
            Join server
          </button>
          {canCreateServers && (
            <button type="button" className="shell-page-button" onClick={createServer}>
              <Grid2X2 size={16} />
              Create server
            </button>
          )}
        </div>
      </header>
      <div className="shell-page-toolbar">
        <div className="shell-page-tabs" role="group" aria-label="Server filters">
          {SERVER_FILTERS.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {label}
              <span>{count(id)}</span>
            </button>
          ))}
        </div>
        <label className="shell-page-search">
          <Search size={17} />
          <input
            aria-label="Find a server"
            placeholder="Search servers"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {initialDataError && (
        <div role="alert" className="shell-page-notice">
          {initialDataError}
          <button type="button" className="shell-page-button" onClick={() => void retryInitialDataLoad()}>
            Try again
          </button>
        </div>
      )}
      {isLoadingInitialData && (
        <p className="shell-page-notice" role="status">
          <Loader2 size={17} className="animate-spin" />
          Loading servers...
        </p>
      )}
      {showFavourites && (
        <section className="shell-server-section shell-server-favourites" aria-label="Favourite servers">
          <div className="shell-section-heading">
            <h2>
              <Star size={17} aria-hidden /> Favourites
            </h2>
            <span className="shell-page-count">{matchingFavourites.length}</span>
          </div>
          {matchingFavourites.length > 0 ? (
            <div className="shell-server-grid">
              {matchingFavourites.map((server) => (
                <ServerCard
                  key={server.id}
                  server={server}
                  channels={previews.channels[server.id]}
                  categories={previews.categories[server.id]}
                  error={previews.errors[server.id]}
                  retry={previews.retry}
                />
              ))}
            </div>
          ) : (
            <div className="shell-favourites-empty">
              <Star size={22} aria-hidden />
              <div>
                <strong>
                  {favourites.length && query.trim()
                    ? "No favourites match that search."
                    : "Keep your regular spots up here."}
                </strong>
                <p>
                  {favourites.length && query.trim()
                    ? "Try another name or clear the search."
                    : "Hit the star on a server to add it to your favourites."}
                </p>
              </div>
            </div>
          )}
        </section>
      )}
      {showOthers && (
        <section className="shell-server-section" aria-label="Other servers">
          <div className="shell-section-heading">
            <h2>{showFavourites ? "More servers" : "Servers"}</h2>
          </div>
          <div className="shell-server-grid">
            {matching.map((server) => (
              <ServerCard
                key={server.id}
                server={server}
                channels={previews.channels[server.id]}
                categories={previews.categories[server.id]}
                error={previews.errors[server.id]}
                retry={previews.retry}
              />
            ))}
          </div>
        </section>
      )}
      {!isLoadingInitialData && !matching.length && !matchingFavourites.length && (
        <PageEmpty
          icon={query ? <Search size={32} /> : empty.icon}
          title={query ? "No servers by that name." : empty.title}>
          {query ? "Try a different search." : empty.body}
        </PageEmpty>
      )}
    </section>
  );
}
