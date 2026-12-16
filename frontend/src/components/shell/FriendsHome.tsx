import { useEffect, useMemo, useState } from "react";
import { Ban, Loader2, Search, Send, UserPlus, Users } from "lucide-react";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useBlockedUsers, useFriendRequests, useFriends } from "../../hooks/useFriends";
import { friendActions } from "../../lib/friendActions";
import { useConversationActivity } from "../../hooks/useConversationActivity";
import { usePresenceLookup } from "../../hooks/usePresence";
import { openUserSettings } from "../SettingsDialog";
import { AddFriendForm } from "./AddFriendForm";
import { ConversationRow } from "./ConversationSidebar";
import { buildFriendEntries } from "./conversations";
import { FRIEND_REQUESTS_ID, FRIEND_SEARCH_ID, FriendRequests } from "./FriendRequests";
import { PageHeading } from "./PageHeading";
import { PageEmpty } from "./ShellPages";
import { useConversations, useConversationsLoading } from "../../hooks/useConversations";
import "./pages.css";
import "./friends.css";

/**
 * The friends home: what the stage shows beside the conversation list with
 * nothing open. Requests waiting on an answer come first, then everyone.
 */
export function FriendsHome() {
  const privateChannels = useConversations();
  const isLoadingPrivateChannels = useConversationsLoading();
  const friends = useFriends();
  const blockedUsers = useBlockedUsers();
  const { outgoing: outgoingRequests } = useFriendRequests();
  const currentUser = useCurrentUser();
  const activity = useConversationActivity();
  const statusOf = usePresenceLookup();
  const [adding, setAdding] = useState(false);
  const [showSent, setShowSent] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "online">("all");
  // the socket keeps these current; this catches any it missed while away
  useEffect(() => {
    void friendActions.loadFriendRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const entries = useMemo(
    () =>
      buildFriendEntries(
        friends.map((friend) => friend.user),
        privateChannels,
        currentUser?.id,
        activity,
        statusOf,
      ),
    [friends, privateChannels, currentUser?.id, activity, statusOf],
  );
  const online = entries.filter((entry) => entry.online);
  const needle = query.trim().toLowerCase();
  const matches = (filter === "online" ? online : entries).filter(
    (entry) => entry.name.toLowerCase().includes(needle) || !!entry.user?.username.toLowerCase().includes(needle),
  );
  const sent = outgoingRequests.filter((request) => request.user).length;
  return (
    <section className="shell-page shell-friends-page">
      <PageHeading page="friends" compact>
        <div className="shell-page-actions">
          {sent > 0 && (
            <button
              type="button"
              className="shell-page-button"
              aria-expanded={showSent}
              aria-controls={FRIEND_REQUESTS_ID}
              title={showSent ? "Hide the requests you've sent" : "Show the requests you've sent"}
              onClick={() => setShowSent(!showSent)}>
              <Send size={14} />
              Sent requests
              <span className="shell-page-count">{sent}</span>
            </button>
          )}
          {blockedUsers.length > 0 && (
            <button
              type="button"
              className="shell-page-button"
              title="Manage the people you've blocked"
              onClick={() => openUserSettings("blocked")}>
              <Ban size={14} />
              Blocked
              <span className="shell-page-count">{blockedUsers.length}</span>
            </button>
          )}
          <button
            type="button"
            className="shell-page-button"
            aria-expanded={adding}
            aria-controls="shell-add-friend"
            onClick={() => setAdding(!adding)}>
            <UserPlus size={15} />
            Add friend
          </button>
        </div>
      </PageHeading>
      {adding && <AddFriendForm id="shell-add-friend" />}
      <FriendRequests showSent={showSent} />
      <div className="shell-page-toolbar shell-friends-toolbar">
        <div className="shell-page-tabs" role="group" aria-label="Friend filters">
          {(
            [
              ["all", "All friends", entries.length],
              ["online", "Online", online.length],
            ] as const
          ).map(([id, title, count]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>
              {title}
              <span>{count}</span>
            </button>
          ))}
        </div>
        <label className="shell-page-search shell-friends-search">
          <Search size={15} />
          <input
            id={FRIEND_SEARCH_ID}
            aria-label="Find a friend"
            placeholder="Find a friend..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className="shell-friend-list">
        {matches.map((entry) => (
          <ConversationRow key={entry.key} entry={entry} actions={false} />
        ))}
      </div>
      {isLoadingPrivateChannels && !entries.length && (
        <p className="shell-page-notice" role="status">
          <Loader2 size={17} className="animate-spin" />
          Loading your friends...
        </p>
      )}
      {!matches.length &&
        !(isLoadingPrivateChannels && !entries.length) &&
        (needle ? (
          <PageEmpty icon={<Search size={32} />} title="No matches yet.">
            Try another name.
          </PageEmpty>
        ) : filter === "online" && entries.length ? (
          <PageEmpty icon={<Users size={32} />} title="No one's around right now.">
            Your friends show here as soon as they come online.
          </PageEmpty>
        ) : (
          <PageEmpty icon={<Users size={32} />} title="Make yourself at home.">
            Add a friend or start a conversation to find your people here.
          </PageEmpty>
        ))}
    </section>
  );
}
