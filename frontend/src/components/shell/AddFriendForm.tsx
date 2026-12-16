import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle, Loader2, Search } from "lucide-react";
import { displayUserAddress, parseUserAddress, type IUserSimple } from "@refract-chat/sdk";
import { friendActions } from "../../lib/friendActions";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useUserSearch } from "../../hooks/useUserSearch";
import { UserAvatar } from "../UserAvatar";

/**
 * Ask someone to be friends: pick them from the directory as you type, or send
 * the name or address as typed. Only mounted while open, so closing it drops a
 * search still on its way back.
 */
export function AddFriendForm({ id }: { id?: string }) {
  const { addFriend, sendFriendRequest } = friendActions;
  const { federationEnabled } = useInstanceConfig();
  const [name, setName] = useState("");
  const { users, loading: searching, error: searchError, searchable } = useUserSearch(name, true);
  // bots can't be befriended, so they aren't offered
  const results = users.filter((user) => !user.isBot);
  const [showResults, setShowResults] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const clearMessage = useRef<number | undefined>(undefined);

  useEffect(() => setShowResults(!!name.trim()), [name]);
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (resultsRef.current && !resultsRef.current.contains(event.target as Node)) setShowResults(false);
    };
    document.addEventListener("mousedown", outside);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.clearTimeout(clearMessage.current);
    };
  }, []);

  const say = (tone: "error" | "success", text: string) => {
    setMessage({ tone, text });
    window.clearTimeout(clearMessage.current);
    clearMessage.current = window.setTimeout(() => setMessage(null), tone === "error" ? 5000 : 3000);
  };

  const send = async (user?: IUserSimple) => {
    if (!name.trim() && !user) return;
    setSending(true);
    setMessage(null);
    try {
      if (user) await sendFriendRequest(user);
      else await addFriend(name);
      setName("");
      setShowResults(false);
      say("success", "Friend request sent!");
    } catch (error: any) {
      say("error", error?.message || "Failed to send friend request");
    } finally {
      setSending(false);
    }
  };

  return (
    <div id={id} className="shell-add-friend">
      <h2>Add a friend</h2>
      <p>
        {federationEnabled
          ? "Add friends by their username, or by their address (username@instance) if they're on another instance."
          : "You can add friends with their username."}
      </p>
      <div className="shell-add-friend-field" ref={resultsRef}>
        <div className="shell-add-friend-row">
          <label className="shell-page-search">
            <Search size={16} />
            <input
              aria-label="Find someone to add"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onFocus={() => results.length > 0 && setShowResults(true)}
              onKeyDown={(event) => event.key === "Enter" && !showResults && void send()}
              placeholder={federationEnabled ? "Username, ID or username@instance" : "Search by user ID or username"}
              disabled={sending}
            />
            {searching && <Loader2 size={16} className="animate-spin" aria-label="Searching" />}
          </label>
          <button
            type="button"
            className="shell-page-button shell-add-friend-send"
            onClick={() => void send()}
            disabled={!name.trim() || sending}>
            {sending ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Sending…
              </>
            ) : (
              "Send friend request"
            )}
          </button>
        </div>
        {showResults && searchError && (
          <p role="alert" className="shell-add-friend-message" data-tone="error">
            {searchError}
          </p>
        )}
        {showResults && searchable && !searching && !searchError && results.length === 0 && (
          <div className="shell-add-friend-results">
            <p role="status" className="shell-add-friend-empty">
              {parseUserAddress(name.trim().replace(/^@/, ""))
                ? "No one found. People on other instances only show up if their search settings let you find them."
                : "No users found."}
            </p>
          </div>
        )}
        {showResults && results.length > 0 && (
          <div className="shell-add-friend-results">
            {results.map((user) => (
              <button
                key={user.id}
                type="button"
                className="shell-add-friend-result"
                onClick={() => {
                  setName(user.username);
                  setShowResults(false);
                  void send(user);
                }}>
                <UserAvatar user={user} size="sm" />
                <strong>{displayUserAddress(user.username, { showAscii: true })}</strong>
                {user.displayName && user.displayName !== user.username && <small>{user.displayName}</small>}
              </button>
            ))}
          </div>
        )}
      </div>
      {message && (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className="shell-add-friend-message"
          data-tone={message.tone}>
          {message.tone === "error" ? <AlertCircle size={16} /> : <CheckCircle size={16} />}
          {message.text}
        </p>
      )}
    </div>
  );
}
