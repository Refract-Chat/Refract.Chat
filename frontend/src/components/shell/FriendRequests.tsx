import { displayUserAddress } from "@refract-chat/sdk";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Loader2, MessageCircle, X } from "lucide-react";
import type { IFriendship } from "@refract-chat/sdk";
import { useFriendRequests } from "../../hooks/useFriends";
import { useUserLookup } from "../../hooks/useUsers";
import { describeRequestAge, sortRequestsNewestFirst } from "../../lib/friendRequests";
import { UserAvatar } from "../UserAvatar";
import { UserMenu } from "../UserMenu";
import { useFriendRequestActions } from "./useFriendRequestActions";
import { FederationDeliveryBadge } from "../FederationDeliveryBadge";

type Direction = "incoming" | "outgoing";
type Busy = "chat" | "accept" | "reject" | "cancel";

/** the friends home's search, where focus goes once the last request is answered */
export const FRIEND_SEARCH_ID = "shell-friend-search";
export const FRIEND_REQUESTS_ID = "shell-friend-requests";

/**
 * The requests waiting on you, newest first, and with `showSent` the ones
 * waiting on them after those. Nothing at all when there are none to show,
 * which is most of the time.
 */
export function FriendRequests({ showSent = false }: { showSent?: boolean }) {
  const { incoming: incomingRequests, outgoing: outgoingRequests } = useFriendRequests();
  const pending = useMemo(
    () => [
      ...sortRequestsNewestFirst(incomingRequests.filter((request) => request.user)).map((request) => ({
        request,
        direction: "incoming" as Direction,
      })),
      ...(showSent ? sortRequestsNewestFirst(outgoingRequests.filter((request) => request.user)) : []).map(
        (request) => ({ request, direction: "outgoing" as Direction }),
      ),
    ],
    [incomingRequests, outgoingRequests, showSent],
  );
  const section = useRef<HTMLElement>(null);
  // An answered card goes, taking the focused button with it: focus moves to
  // the card that takes its place, or on to the search once none are left.
  const leaving = useRef<{ id: number; index: number } | null>(null);
  useLayoutEffect(() => {
    const gone = leaving.current;
    if (!gone || pending.some(({ request }) => request.id === gone.id)) return;
    leaving.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const cards = section.current?.querySelectorAll<HTMLElement>(".shell-request-card");
    const next = cards?.[Math.min(gone.index, cards.length - 1)];
    (
      next?.querySelector<HTMLElement>(".shell-request-actions button") ?? document.getElementById(FRIEND_SEARCH_ID)
    )?.focus();
  }, [pending]);

  if (!pending.length) return null;
  const waiting = pending.filter((item) => item.direction === "incoming").length;
  // one list each way, in the order of `pending`, so a card's index there is its place on the page
  const group = (direction: Direction, label: ReactNode) => {
    const items = pending.flatMap((item, index) => (item.direction === direction ? [{ ...item, index }] : []));
    if (!items.length) return null;
    return (
      <>
        <h2 className="shell-friends-label">{label}</h2>
        <ul className="shell-request-grid">
          {items.map(({ request, index }) => (
            <FriendRequestCard
              key={request.id}
              request={request}
              direction={direction}
              onAnswer={(answered) => (leaving.current = answered ? { id: request.id, index } : null)}
            />
          ))}
        </ul>
      </>
    );
  };
  return (
    <section
      ref={section}
      id={FRIEND_REQUESTS_ID}
      className="shell-friend-requests"
      aria-label={waiting > 0 ? "Friend requests" : "Sent requests"}>
      {group(
        "incoming",
        <>
          Friend requests <span>{waiting} waiting on you</span>
        </>,
      )}
      {group("outgoing", "Sent requests")}
    </section>
  );
}

function FriendRequestCard({
  request,
  direction,
  onAnswer,
}: {
  request: IFriendship;
  direction: Direction;
  /** true as an answer is sent, false if it didn't go through */
  onAnswer: (answered: boolean) => void;
}) {
  const { getUser } = useUserLookup();
  const { accept, reject, cancel } = useFriendRequestActions();
  const [busy, setBusy] = useState<Busy | null>(null);
  const user = getUser(request.user.id) ?? request.user;
  const name = user.displayName || displayUserAddress(user.username);
  const age = describeRequestAge(request.createdAt);
  const run = (kind: Busy, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    onAnswer(true);
    action().then(
      // a card still here once answered (Accept & chat, on the way to the chat) is usable again
      () => setBusy(null),
      () => {
        onAnswer(false);
        setBusy(null);
      },
    );
  };
  const icon = (kind: Busy, idle: ReactNode) =>
    busy === kind ? <Loader2 size={15} className="animate-spin" aria-hidden /> : idle;
  // only Accept & chat carries words; the rest are icons named for what they do
  const iconButton = (kind: Busy, label: string, glyph: ReactNode, action: () => Promise<void>) => (
    <button
      type="button"
      className={`shell-request-icon shell-request-${kind === "accept" ? "accept" : "reject"}`}
      aria-label={label}
      title={label}
      disabled={busy !== null}
      onClick={() => run(kind, action)}>
      {icon(kind, glyph)}
    </button>
  );
  return (
    <li
      className="shell-request-card group"
      data-direction={direction}
      aria-label={`Friend request ${direction === "incoming" ? "from" : "to"} ${name}`}
      aria-busy={busy !== null || undefined}>
      <UserMenu userId={user.id} username={user.username} cardSide="bottom" cardAlign="start">
        <button type="button" className="shell-request-identity">
          <UserAvatar user={user} size="sm" />
          <span>
            <strong>{name}</strong>
            <small>
              {direction === "outgoing" ? "Request sent" : `@${displayUserAddress(user.username, { showAscii: true })}`}
              {direction === "outgoing" && (
                <FederationDeliveryBadge
                  kind="friendship"
                  id={request.id}
                  loaded={request.delivery}
                  className="ml-1 align-middle"
                />
              )}
              {age && (
                <>
                  {" · "}
                  <time dateTime={request.createdAt}>{age}</time>
                </>
              )}
            </small>
          </span>
        </button>
      </UserMenu>
      <div className="shell-request-actions">
        {direction === "incoming" ? (
          <>
            <button
              type="button"
              className="shell-request-accept-chat"
              disabled={busy !== null}
              onClick={() => run("chat", () => accept(request, true))}>
              {icon("chat", <MessageCircle size={14} aria-hidden />)}
              Accept & chat
            </button>
            {iconButton("accept", "Accept", <Check size={15} aria-hidden />, () => accept(request))}
            {iconButton("reject", "Reject", <X size={15} aria-hidden />, () => reject(request))}
          </>
        ) : (
          iconButton("cancel", "Cancel request", <X size={15} aria-hidden />, () => cancel(request))
        )}
      </div>
    </li>
  );
}
