import { useMemo, useState } from "react";
import {
  Columns2,
  CheckCheck,
  Headphones,
  Loader2,
  LogOut,
  MessageCircle,
  PanelLeftClose,
  Pencil,
  Search,
  SquarePen,
  Users,
  X,
} from "lucide-react";
import {
  displayInstanceDomain,
  api,
  type IFriendsSort,
  type IUserFull,
  toApiErrorResponse,
  UserActiveStatusLabels,
} from "@refract-chat/sdk";
import { toast } from "sonner";
import { usePresence, usePresenceLookup } from "../../hooks/usePresence";
import { onlineMobilePlatform } from "../../lib/presence";
import { useUserLookup } from "../../hooks/useUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { usePreferences } from "../../contexts/PreferencesContext";
import { useConversationActivity } from "../../hooks/useConversationActivity";
import { usePrivateCalls } from "../../hooks/usePrivateCalls";
import { requestComposerFocus } from "../../lib/composerFocus";
import { CONVERSATION_DRAG_TYPE, encodeConversationDrag } from "../../lib/shell";
import { NameDialog } from "../NameDialog";
import { NewMessageDialog } from "../NewMessageDialog";
import { LeavePrivateChannelDialog, privateChannelLeaveLabel } from "../LeavePrivateChannelDialog";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../ui/context-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { UserAvatar } from "../UserAvatar";
import { UserMenu } from "../UserMenu";
import { UserPeerIndicators } from "../UserPeerIndicators";
import { FederationPill } from "../FederationPill";
import { UnreadBadge } from "../UnreadBadge";
import { buildConversations, type ConversationEntry } from "./conversations";
import { useShell } from "./ShellContext";
import { MarkAllReadButton } from "./MarkAllReadButton";
import { useFriends, useIncomingRequestCount } from "../../hooks/useFriends";
import { useConversations, useConversationsLoading } from "../../hooks/useConversations";
import { conversationActions } from "../../lib/conversationActions";
import { useSelectedChannelId } from "../../hooks/useSelection";
import { useChannelUnread } from "../../hooks/useUnread";
import { unreadActions } from "../../lib/unreadActions";
import "./pages.css";

export function useShellConversations() {
  const privateChannels = useConversations();
  const friends = useFriends();
  const currentUser = useCurrentUser();
  const activity = useConversationActivity();
  const statusOf = usePresenceLookup();
  const { preferences, updatePreferences } = usePreferences();
  const sort = preferences.friendsSort ?? "recent";
  const entries = useMemo(
    () =>
      buildConversations(
        privateChannels,
        friends.map((friend) => friend.user),
        currentUser?.id,
        activity,
        sort,
        statusOf,
      ),
    [privateChannels, friends, currentUser?.id, activity, sort, statusOf],
  );
  return { entries, sort, setSort: (friendsSort: IFriendsSort) => updatePreferences({ friendsSort }) };
}

const SORTS: { value: IFriendsSort; label: string; short: string }[] = [
  { value: "recent", label: "Most recent chats", short: "Recent" },
  { value: "name", label: "Name", short: "Name" },
  { value: "online", label: "Online first", short: "Online" },
];

/** A compact trigger beside the search, opening the same menu the rest of the app uses. */
export function ConversationSort({ value, onChange }: { value: IFriendsSort; onChange: (sort: IFriendsSort) => void }) {
  const current = SORTS.find((sort) => sort.value === value) ?? SORTS[0];
  return (
    <Select value={current.value} onValueChange={(next) => onChange(next as IFriendsSort)}>
      <SelectTrigger
        size="sm"
        aria-label="Sort conversations"
        title={`Sorted by ${current.label.toLowerCase()}`}
        className="shell-conversation-sort">
        <SelectValue>{current.short}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {SORTS.map((sort) => (
          <SelectItem key={sort.value} value={sort.value}>
            {sort.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Take a conversation out of the lists, with a moment to take it back. It
 * returns by itself when someone writes in it; blocking is what stops that.
 */
export function useHideConversation() {
  const selectedChannelId = useSelectedChannelId();
  const { setPrivateChannelHidden } = conversationActions;
  const { goFriends } = useShell();
  return (entry: ConversationEntry) => {
    const channelId = entry.channel?.id;
    if (channelId === undefined) return;
    setPrivateChannelHidden(channelId, true).then(
      () =>
        toast(`Conversation with ${entry.name} hidden`, {
          description: "Your messages are kept. Open the chat or receive a new message to bring it back.",
          action: {
            label: "Undo",
            onClick: () =>
              void setPrivateChannelHidden(channelId, false).catch(() =>
                toast.error("Could not bring the conversation back. Try again."),
              ),
          },
        }),
      () => toast.error("Could not hide the conversation. Try again."),
    );
    if (selectedChannelId === channelId) goFriends();
  };
}

export function ConversationRow({
  entry,
  compact = false,
  actions = true,
}: {
  entry: ConversationEntry;
  compact?: boolean;
  /**
   * Split view and hiding, each where it can be done. Off on the friends home,
   * which lists friends whether or not their chat is hidden.
   */
  actions?: boolean;
}) {
  const badges = useChannelUnread(entry.channel?.id);
  const { markChannelRead } = unreadActions;
  const selectedChannelId = useSelectedChannelId();
  const { getOrCreatePrivateChannel } = conversationActions;
  const { getUser } = useUserLookup();
  const hideConversation = useHideConversation();
  const { page, openChannel, openSplit } = useShell();
  const { isChannelInCall, isUserInCall } = usePrivateCalls();
  const [opening, setOpening] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const user = entry.user ? (getUser(entry.user.id) ?? entry.user) : undefined;
  // their live status; the entry's own copy is from when the list loaded
  const presence = usePresence(entry.user?.id) ?? (user as Partial<IUserFull> | undefined);
  const selected = !!entry.channel && selectedChannelId === entry.channel.id;
  const inCall = entry.user ? isUserInCall(entry.user.id) : !!entry.channel && isChannelInCall(entry.channel.id);
  const activeStatus = presence?.activeStatus;
  const customStatus = activeStatus !== "offline" ? presence?.statusMessage : null;
  const status = onlineMobilePlatform(activeStatus, presence?.mobilePlatform) ? "Online - Mobile" : customStatus;
  const subtitle =
    entry.channel?.messagingRefusal === "messaging_blocked"
      ? "Messaging unavailable"
      : entry.channel?.messagingRefusal === "messaging_not_allowed"
        ? "Not friends"
        : inCall
          ? "In a call"
          : status ||
            (activeStatus
              ? UserActiveStatusLabels[activeStatus]
              : entry.user
                ? "Direct message"
                : `${entry.memberCount} ${entry.memberCount === 1 ? "member" : "members"}`);
  // only offered where it can be done: beside a conversation that is open, or on a chat to hide
  const splittable = actions && page === "conversation";
  const hidable = actions && !!entry.channel;
  const conversationItems = entry.channel && (
    <>
      {!entry.user && (
        <ContextMenuItem onSelect={() => void open(true)}>
          <Columns2 size={16} /> Open in split view
        </ContextMenuItem>
      )}
      <ContextMenuItem
        disabled={!(badges.unread || badges.mentions)}
        onSelect={() =>
          void markChannelRead(entry.channel!.id).catch(() => toast.error("Could not mark the conversation as read."))
        }>
        <CheckCheck size={16} /> Mark all as read
      </ContextMenuItem>
      {actions && (
        <>
          {!entry.channel.instance && (
            <ContextMenuItem onSelect={() => setRenaming(true)}>
              <Pencil size={16} /> Rename conversation
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => hideConversation(entry)}>
            <X size={16} /> Hide conversation
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setLeaving(true)} variant="destructive">
            <LogOut size={16} /> {privateChannelLeaveLabel(entry.memberCount)}
          </ContextMenuItem>
        </>
      )}
    </>
  );
  const open = async (split = false) => {
    if (opening) return;
    setOpening(true);
    try {
      const channelId = entry.channel?.id ?? (entry.user ? await getOrCreatePrivateChannel([entry.user]) : null);
      if (channelId !== null && channelId !== undefined) {
        if (split) openSplit(channelId);
        else openChannel(channelId, null);
        requestComposerFocus(channelId);
      }
    } catch {
      toast.error("Could not open the conversation. Try again.");
    } finally {
      setOpening(false);
    }
  };
  const row = (
    <button
      type="button"
      className={`shell-conversation-row${compact ? " shell-conversation-compact" : ""}`}
      aria-current={selected ? "page" : undefined}
      disabled={opening}
      onClick={(event) => void open(event.shiftKey)}
      draggable
      onDragStart={(event) => {
        if (entry.channel || entry.user)
          event.dataTransfer.setData(
            CONVERSATION_DRAG_TYPE,
            encodeConversationDrag(
              entry.channel
                ? { kind: "channel", channelId: entry.channel.id }
                : { kind: "user", userId: entry.user!.id, userGuid: entry.user!.guid },
            ),
          );
        event.dataTransfer.effectAllowed = "copy";
      }}>
      {user ? (
        <UserAvatar user={user} size={compact ? "sm" : "md"} showStatus activeStatus={activeStatus} />
      ) : (
        <span className="shell-group-avatar">
          <Users size={compact ? 17 : 21} />
        </span>
      )}
      <span className="shell-conversation-copy">
        <strong>
          {entry.name}
          {inCall && <Headphones size={12} aria-label="In a call" />}
          {entry.user && <UserPeerIndicators userId={entry.user.id} />}
        </strong>
        <small title={customStatus || undefined}>{subtitle}</small>
        <FederationPill instance={user?.instance} focusable={false} className="mt-1 max-w-full text-[10px] leading-3" />
      </span>
      {!compact && entry.lastActivity > 0 && (
        <time className="shell-conversation-time" dateTime={new Date(entry.lastActivity).toISOString()}>
          {new Date(entry.lastActivity).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
        </time>
      )}
      {entry.channel && <UnreadBadge count={selected ? 0 : badges.unread} mentions={selected ? 0 : badges.mentions} />}
      {opening ? (
        <Loader2 size={16} className="animate-spin" />
      ) : (
        !compact && <MessageCircle size={17} className="shell-row-action" />
      )}
    </button>
  );
  return (
    <div className={`shell-conversation-wrapper${compact ? " shell-conversation-wrapper-compact" : ""}`}>
      {entry.user ? (
        <UserMenu
          userId={entry.user.id}
          username={entry.user.username}
          card={false}
          onMessage={() => void open()}
          conversationItems={conversationItems}>
          {row}
        </UserMenu>
      ) : conversationItems ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          <ContextMenuContent>{conversationItems}</ContextMenuContent>
        </ContextMenu>
      ) : (
        row
      )}
      {renaming && entry.channel && (
        <NameDialog
          open={renaming}
          onOpenChange={setRenaming}
          title="Rename conversation"
          label="Conversation name"
          initialValue={entry.channel.name ?? ""}
          placeholder={entry.name}
          description="Everyone sees this name. Leave blank to use participant names."
          confirmText="Save"
          maxLength={128}
          allowEmpty
          onSubmit={async (name) => {
            await api.channel.renamePrivateChannel(entry.channel!.id, name);
          }}
        />
      )}
      {leaving && entry.channel && (
        <LeavePrivateChannelDialog channel={entry.channel} name={entry.name} open={leaving} onOpenChange={setLeaving} />
      )}
      {/* over the row's end while it is pointed at, rather than taking room from its name */}
      {(splittable || hidable) && (
        <div className="shell-conversation-actions">
          {splittable && (
            <button
              type="button"
              className="shell-conversation-split"
              aria-label={`Open ${entry.name} in split view`}
              title="Open in split view"
              disabled={opening}
              onClick={() => void open(true)}>
              <Columns2 size={14} />
            </button>
          )}
          {hidable && (
            <button
              type="button"
              className="shell-conversation-split shell-conversation-remove"
              aria-label={`Hide conversation with ${entry.name}`}
              title="Hide conversation"
              disabled={opening}
              onClick={() => hideConversation(entry)}>
              <X size={15} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function NewConversationButton() {
  const [open, setOpen] = useState(false);
  const { getOrCreatePrivateChannel } = conversationActions;
  const shell = useShell();
  return (
    <>
      <button type="button" className="shell-new-message" onClick={() => setOpen(true)}>
        <SquarePen size={15} aria-hidden />
        New message
      </button>
      <NewMessageDialog
        open={open}
        onOpenChange={setOpen}
        onStart={async (people, message) => {
          let channelId: number | null;
          try {
            channelId = await getOrCreatePrivateChannel(people);
          } catch (error) {
            const { code, message: reason } = toApiErrorResponse(error);
            toast.error(
              code === "insufficient_permissions"
                ? "Groups are for friends: everyone in one has to be your friend."
                : reason || "Could not start the conversation. Try again.",
            );
            throw error;
          }
          if (channelId === null) return;
          if (message) {
            try {
              await api.message.sendMessage({ channelId, content: message });
            } catch (error) {
              toast.error(toApiErrorResponse(error).message || "Your message wasn't sent. Try again.");
              throw error;
            }
          }
          shell.openChannel(channelId, null);
          requestComposerFocus(channelId);
        }}
      />
    </>
  );
}

/**
 * The way back to the friends home from a conversation: a row like the ones
 * below it, at the head of the list as the place nothing is open. Requests
 * waiting on you are counted here as well as shown on the home itself.
 */
function FriendsHomeRow() {
  const waiting = useIncomingRequestCount();
  const { page, goFriends } = useShell();
  const label = `${waiting} friend request${waiting === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      className="shell-friends-home-row"
      aria-current={page === "friends" ? "page" : undefined}
      onClick={goFriends}>
      <span className="shell-friends-home-icon">
        <Users size={15} aria-hidden />
      </span>
      Friends Home
      {waiting > 0 && (
        // keyed by the count, so each new one pops in
        <span key={waiting} className="shell-request-pill" aria-label={label} title={label}>
          {waiting > 99 ? "99+" : waiting}
        </span>
      )}
    </button>
  );
}

export function ConversationSidebar({ onCollapse }: { onCollapse?: () => void }) {
  const { entries, sort, setSort } = useShellConversations();
  const isLoadingPrivateChannels = useConversationsLoading();
  const privateChannels = useConversations();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = entries.filter((entry) =>
    [
      entry.name,
      entry.user?.username,
      entry.user?.instance,
      entry.user?.instance && displayInstanceDomain(entry.user.instance),
    ].some((value) => value?.toLowerCase().includes(needle)),
  );
  return (
    <aside className="shell-conversation-sidebar" aria-label="Friends and conversations">
      <div className="shell-conversation-sidebar-heading">
        <FriendsHomeRow />
        <MarkAllReadButton
          channelIds={privateChannels.filter((channel) => !channel.hiddenAt).map((channel) => channel.id)}
          label="Mark all conversations as read"
          compact
        />
        {onCollapse && (
          <button
            type="button"
            data-sidebar-collapse
            className="shell-icon-button"
            aria-label="Collapse channels"
            title="Hide sidebar"
            aria-expanded={true}
            aria-controls="shell-channels"
            onClick={onCollapse}>
            <PanelLeftClose size={17} />
          </button>
        )}
      </div>
      <NewConversationButton />
      <div className="shell-conversation-sidebar-filters">
        <label className="shell-page-search">
          <Search size={15} />
          <input
            aria-label="Find friends and conversations"
            placeholder="Find your people..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ConversationSort value={sort} onChange={setSort} />
      </div>
      <div className="shell-conversation-sidebar-list">
        {isLoadingPrivateChannels && (
          <p className="shell-page-notice" role="status">
            <Loader2 size={16} className="animate-spin" />
            Loading conversations...
          </p>
        )}
        {matches.map((entry) => (
          <ConversationRow entry={entry} compact key={entry.key} />
        ))}
        {!isLoadingPrivateChannels && matches.length === 0 && (
          <p className="shell-page-notice">
            {query ? "No matching conversations." : "Your conversations will appear here."}
          </p>
        )}
      </div>
    </aside>
  );
}
