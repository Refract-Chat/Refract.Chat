import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, isApiErrorResponse, SocketEventType, type IModerationNotice } from "@refract-chat/sdk";

import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { Button } from "./ui/button";
import { useAuth } from "../contexts/AuthContext";
import { useSocket } from "../contexts/SocketContext";

/** add notices not already held, keeping oldest first */
function merge(held: IModerationNotice[], incoming: IModerationNotice[]) {
  const known = new Set(held.map((notice) => notice.id));
  const added = incoming.filter((notice) => !known.has(notice.id));
  return added.length === 0 ? held : [...held, ...added].sort((a, b) => a.id - b.id);
}

function title(notice: IModerationNotice) {
  switch (notice.action) {
    case "timeout":
      return `You were timed out in ${notice.serverName}`;
    case "voice_kick":
      return notice.channelName
        ? `You were disconnected from ${notice.channelName} in ${notice.serverName}`
        : `You were disconnected from a call in ${notice.serverName}`;
    case "ban":
      return `You were banned from ${notice.serverName}`;
  }
}

/**
 * Shows messages moderators sent this user, one at a time, until each is
 * marked as read.
 *
 * They are kept server-side until acknowledged, so fetching on sign-in picks up
 * anything sent while the user was away - including with a ban, after which the
 * server itself is gone from their list. New ones arrive over the socket.
 */
export function ModerationNoticeBridge() {
  const { user } = useAuth();
  const { socket } = useSocket();
  const [notices, setNotices] = useState<IModerationNotice[]>([]);
  const [isAcknowledging, setIsAcknowledging] = useState(false);

  const userId = user?.id ?? null;

  useEffect(() => {
    setNotices([]);
    if (userId === null) return;

    let cancelled = false;
    api.moderation
      .getNotices()
      .then((res) => {
        if (!cancelled) setNotices((held) => merge(held, res.notices ?? []));
      })
      .catch((error) => console.debug("failed to load moderation notices:", error));
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(
    () =>
      socket.on(SocketEventType.MODERATION_NOTICE, (data: { notice?: IModerationNotice }) => {
        if (data?.notice) setNotices((held) => merge(held, [data.notice!]));
      }),
    [socket],
  );

  const current = notices[0];

  const acknowledge = async () => {
    if (!current) return;
    setIsAcknowledging(true);
    try {
      await api.moderation.acknowledgeNotice(current.id);
      setNotices((held) => held.filter((notice) => notice.id !== current.id));
    } catch (error) {
      // not found means another device already marked it read
      if (isApiErrorResponse(error) && error.code === "not_found") {
        setNotices((held) => held.filter((notice) => notice.id !== current.id));
      } else {
        toast.error("Could not mark that as read. Try again.");
      }
    } finally {
      setIsAcknowledging(false);
    }
  };

  const expiresAt = current?.expiresAt ? new Date(current.expiresAt) : null;

  return (
    // it has to be marked as read to go away: no close button, escape or click outside
    <GlassModal open={!!current} onOpenChange={() => {}}>
      <GlassModalContent
        className="max-w-md [&>button:last-child]:hidden"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}>
        {current && (
          <>
            <GlassModalHeader>
              <GlassModalTitle>{title(current)}</GlassModalTitle>
            </GlassModalHeader>

            {current.action === "timeout" && expiresAt && expiresAt.getTime() > Date.now() && (
              <p className="text-sm text-foreground/60">
                Until {expiresAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}. You can still
                read, but not send messages, react, or join voice.
              </p>
            )}

            <div className="space-y-1">
              <p className="text-xs uppercase tracking-wide text-foreground/40">Message from the moderators</p>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
                <p className="text-sm break-words whitespace-pre-wrap text-foreground/80">{current.message}</p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-foreground/40">
                {notices.length > 1 ? `${notices.length - 1} more after this` : ""}
              </span>
              <Button onClick={() => void acknowledge()} disabled={isAcknowledging}>
                Mark as read
              </Button>
            </div>
          </>
        )}
      </GlassModalContent>
    </GlassModal>
  );
}
