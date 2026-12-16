import { displayUserAddress, api, ChannelType, type ISearchMessageHit } from "@refract-chat/sdk";
import { useEffect, useRef, useState } from "react";
import { Columns2, Hash, Headphones, Loader2, MessageSquareText, Search, Users } from "lucide-react";
import { toast } from "sonner";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useMessageSearch } from "../../hooks/useMessageSearch";
import { useServers } from "../../hooks/useServers";
import { useServerChannels } from "../../hooks/useChannels";
import { useFriends } from "../../hooks/useFriends";
import { getPrivateChannelDisplayName } from "../../lib/channelNames";
import { MessageSearchSnippet } from "../MessageSearchSnippet";
import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "../ui/glass-modal";
import { ServerGlyph } from "../ServerGlyph";
import { ServerMenu } from "../ServerMenu";
import { UserAvatar } from "../UserAvatar";
import { requestComposerFocus } from "../../lib/composerFocus";
import { useShell } from "./ShellContext";
import { useShellServers } from "./useShellServers";
import { useConversations } from "../../hooks/useConversations";
import { conversationActions, type Person } from "../../lib/conversationActions";
import { useSelectedChannelId, useSelectedServerId } from "../../hooks/useSelection";

export function CommandLauncher({
  open,
  onOpenChange,
  mode = "navigate",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode?: "navigate" | "split";
}) {
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const allServers = useServers();
  const privateChannels = useConversations();
  const openServerChannels = useServerChannels(selectedServerId);
  const friendList = useFriends();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const shell = useShell();
  const choosingSplit = mode === "split";
  const [query, setQuery] = useState("");
  const [openingUserId, setOpeningUserId] = useState<number | null>(null);
  const requestVersion = useRef(0);
  // the conversation chosen here, whose message box takes the caret once this closes
  const composerAfterClose = useRef<number | null>(null);
  useEffect(() => {
    if (!open) {
      requestVersion.current++;
      setOpeningUserId(null);
      setQuery("");
    }
    return () => {
      requestVersion.current++;
    };
  }, [open]);
  const q = query.trim().toLocaleLowerCase();
  // what goes beside the open conversation may come from any server, the open one first
  const splitServers = choosingSplit
    ? [...allServers].sort((a, b) => Number(b.id === selectedServerId) - Number(a.id === selectedServerId))
    : [];
  // the open server's are already loaded, and stand in for its fetch
  const serverLists = useShellServers(
    open ? splitServers.filter((server) => server.id !== selectedServerId).map((server) => server.id) : [],
  );
  const serverChannels = choosingSplit
    ? splitServers.flatMap((server) => serverLists.channels[server.id] ?? [])
    : openServerChannels;
  const channels = [...privateChannels, ...serverChannels]
    .map((channel) => ({
      channel,
      label:
        channel.name ||
        channel.members
          ?.filter((member) => member.userId !== currentUser?.id)
          .map((member) => member.user?.displayName || member.user?.username)
          .filter(Boolean)
          .join(", ") ||
        "Conversation",
      // a channel's server goes beside its name: two servers may both have a #general
      server: channel.serverId ? allServers.find((server) => server.id === channel.serverId) : undefined,
    }))
    .filter(
      ({ channel, label, server }) =>
        (!choosingSplit || (channel.type !== ChannelType.SERVER_VOICE && channel.id !== selectedChannelId)) &&
        (label.toLocaleLowerCase().includes(q) ||
          !!server?.name.toLocaleLowerCase().includes(q) ||
          channel.members?.some((member) => member.user?.username.toLocaleLowerCase().includes(q))),
    );
  const loadingServerChannels = choosingSplit && serverLists.loading;
  const serverChannelsFailed = choosingSplit && Object.keys(serverLists.errors).length > 0;
  const directPeers = new Set(
    privateChannels.flatMap((channel) => {
      const peers = channel.members?.filter((member) => member.userId !== currentUser?.id) ?? [];
      return peers.length === 1 ? [peers[0].userId] : [];
    }),
  );
  const friends = friendList
    .map((friend) => friend.user)
    .filter(
      (user) =>
        !directPeers.has(user.id) && `${user.displayName || ""} ${user.username}`.toLocaleLowerCase().includes(q),
    );
  const servers = choosingSplit ? [] : allServers.filter((server) => server.name.toLocaleLowerCase().includes(q));
  // messages come from the server, across everything the user can read; not offered when picking a split
  const messageSearch = useMessageSearch(
    query,
    open && !choosingSplit ? "everywhere" : null,
    (term, options) => api.search.messages(term, options),
    { pageSize: 8, minLength: 2 },
  );
  const messageLocation = ({ message, channelName }: ISearchMessageHit) => {
    if (message.serverId === null || message.serverId === undefined) {
      const conversation = privateChannels.find((channel) => channel.id === message.channelId);
      return conversation ? getPrivateChannelDisplayName(conversation, currentUser?.id) : "Direct message";
    }
    const server = allServers.find((candidate) => candidate.id === message.serverId);
    return [channelName ? `#${channelName}` : null, server?.name].filter(Boolean).join(" · ");
  };
  const run = (action: () => void, typeIn: number | null = null) => {
    composerAfterClose.current = typeIn;
    action();
    onOpenChange(false);
    setQuery("");
  };
  const openFriend = async (friend: Person, split: boolean) => {
    if (openingUserId !== null) return;
    const version = ++requestVersion.current;
    setOpeningUserId(friend.id);
    try {
      const channelId = await conversationActions.getOrCreatePrivateChannel([friend]);
      if (requestVersion.current !== version) return;
      if (channelId === null) throw new Error("Conversation unavailable");
      run(() => (split ? shell.openSplit(channelId) : shell.openChannel(channelId, null)), channelId);
    } catch {
      if (requestVersion.current === version) toast.error("Could not open the conversation. Try again.");
    } finally {
      if (requestVersion.current === version) setOpeningUserId(null);
    }
  };
  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent
        className="shell-launcher sm:max-w-[620px]"
        onCloseAutoFocus={(event) => {
          const channelId = composerAfterClose.current;
          composerAfterClose.current = null;
          if (channelId === null) return;
          // instead of handing focus back to whatever opened the launcher
          event.preventDefault();
          requestComposerFocus(channelId);
        }}>
        <GlassModalHeader>
          <GlassModalTitle>{choosingSplit ? "Open in split view" : "Find your people and places"}</GlassModalTitle>
        </GlassModalHeader>
        {choosingSplit && <p className="text-sm text-muted-foreground">Choose a chat to open beside this view.</p>}
        <label className="shell-launcher-search">
          <Search size={18} />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={choosingSplit ? "Search people and channels" : "Search people, channels, servers and messages"}
            placeholder={choosingSplit ? "Search people and channels" : "Search people, channels, servers and messages"}
          />
        </label>
        <div className="shell-launcher-results">
          {channels.length > 0 && <h3>Conversations</h3>}
          {channels.map(({ channel, label, server }) => (
            <div key={channel.id} className="shell-launcher-row">
              <button
                type="button"
                aria-label={server ? `${label} in ${server.name}` : undefined}
                onClick={() =>
                  run(
                    () => (choosingSplit ? shell.openSplit(channel.id, channel) : shell.openChannel(channel.id)),
                    channel.type === ChannelType.SERVER_VOICE ? null : channel.id,
                  )
                }>
                {channel.type === ChannelType.PRIVATE ? (
                  <Users size={17} />
                ) : channel.type === ChannelType.SERVER_VOICE ? (
                  <Headphones size={17} />
                ) : (
                  <Hash size={17} />
                )}
                <span>{label}</span>
                {server && (
                  <small className="shell-launcher-server">
                    <ServerGlyph name={server.name} icon={server.icon} className="size-4 rounded text-[7px]" />
                    <span>{server.name}</span>
                  </small>
                )}
              </button>
              {!choosingSplit && channel.type !== ChannelType.SERVER_VOICE && channel.id !== selectedChannelId && (
                <button
                  type="button"
                  title="Open in split view"
                  aria-label={`Open ${label}${server ? ` from ${server.name}` : ""} in split view`}
                  onClick={() => run(() => shell.openSplit(channel.id, channel), channel.id)}>
                  <Columns2 size={16} />
                </button>
              )}
            </div>
          ))}
          {loadingServerChannels && (
            <p role="status" className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
              <Loader2 size={16} className="animate-spin" />
              Loading channels from your servers...
            </p>
          )}
          {serverChannelsFailed && !loadingServerChannels && (
            <p className="flex items-center gap-3 p-3 text-sm text-muted-foreground">
              Some servers' channels couldn't be loaded.
              <button type="button" className="underline" onClick={serverLists.retry}>
                Retry
              </button>
            </p>
          )}
          {friends.length > 0 && <h3>Friends</h3>}
          {friends.map((user) => (
            <div key={user.id} className="shell-launcher-row">
              <button
                type="button"
                disabled={openingUserId !== null}
                onClick={() => void openFriend(user, choosingSplit)}>
                <UserAvatar user={user} size="sm" />
                <span>{user.displayName || displayUserAddress(user.username)}</span>
                {openingUserId === user.id && <Loader2 size={16} className="animate-spin" />}
              </button>
              {!choosingSplit && (
                <button
                  type="button"
                  disabled={openingUserId !== null}
                  title="Open in split view"
                  aria-label={`Open ${user.displayName || user.username} in split view`}
                  onClick={() => void openFriend(user, true)}>
                  <Columns2 size={16} />
                </button>
              )}
            </div>
          ))}
          {servers.length > 0 && <h3>Servers</h3>}
          {servers.map((server) => (
            <ServerMenu key={server.id} server={server}>
              <div key={server.id} className="shell-launcher-row">
                <button type="button" onClick={() => run(() => shell.openServer(server.id))}>
                  <ServerGlyph name={server.name} icon={server.icon} className="h-7 w-7 rounded-md text-[10px]" />
                  <span>{server.name}</span>
                </button>
              </div>
            </ServerMenu>
          ))}
          {messageSearch.items.length > 0 && <h3>Messages</h3>}
          {messageSearch.items.map((hit) => (
            <div key={hit.message.id} className="shell-launcher-row">
              <button
                type="button"
                className="shell-launcher-message"
                onClick={() =>
                  run(() => shell.openMessage(hit.message.channelId, hit.message.id, hit.message.serverId ?? null))
                }>
                <MessageSquareText size={17} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {hit.message.systemType
                        ? "Server"
                        : hit.message.createdBy === null
                          ? "Deleted user"
                          : getDisplayName(hit.message.createdBy, hit.message.serverId, hit.message.author?.username)}
                    </span>
                    <span>{messageLocation(hit)}</span>
                  </div>
                  <MessageSearchSnippet
                    content={hit.message.content}
                    matches={hit.matches}
                    serverId={hit.message.serverId ?? null}
                    className="line-clamp-2 text-sm"
                  />
                </div>
              </button>
            </div>
          ))}
          {messageSearch.state === "loading" && (
            <p className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
              <Loader2 size={14} className="animate-spin" /> Searching messages…
            </p>
          )}
          {messageSearch.state === "error" && (
            <p className="px-3 py-2 text-xs text-muted-foreground">{messageSearch.error}</p>
          )}
          {!channels.length &&
            !servers.length &&
            !friends.length &&
            !messageSearch.items.length &&
            !loadingServerChannels &&
            messageSearch.state !== "loading" &&
            !messageSearch.isStale && (
              <p className="p-6 text-muted-foreground">
                {choosingSplit ? "No matching people or conversations." : "Nothing matches that yet."}
              </p>
            )}
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
