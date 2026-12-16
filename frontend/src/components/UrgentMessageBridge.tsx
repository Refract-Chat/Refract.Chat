import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { api, IMessage, SocketEventType, messagePreviewText } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { usePeerSettings } from "../hooks/usePeerSettings";
import { useCurrentUser, useIsDoNotDisturb, useOwnStatus } from "../hooks/useCurrentUser";
import { useSocket } from "../contexts/SocketContext";
import { appAudio } from "../lib/audio";
import { electronAPI } from "../lib/electron";
import {
  isConversationInView,
  isConversationOpen,
  isWindowFocused,
  showDesktopNotification,
  type DesktopNotification,
} from "../lib/notifications";
import { useOpenConversation } from "../hooks/useOpenConversation";
import { UserAvatar } from "./UserAvatar";
import { useSelectedChannelId } from "../hooks/useSelection";
import { useReadStates } from "../hooks/useUnread";
import { preventToastClickAfterSwipe, ToastDismissButton, ToastOpenButton } from "./ToastControls";

/** How often an outstanding urgent message re-announces itself. */
const REMINDER_INTERVAL_MS = 30_000;

const PREVIEW_MAX_LENGTH = 90;

function previewOf(content: string): string {
  return messagePreviewText(content, { maxLength: PREVIEW_MAX_LENGTH }) || "sent an urgent message";
}

/**
 * The banner and repeating reminder for urgent (`/!`) messages.
 *
 * What counts as outstanding is derived from the read position on the server,
 * not tracked per device: an urgent message answered on a phone must stop
 * nagging on the desktop, and a reminder must survive a reload. The list is
 * seeded once from the server and then kept current by the socket.
 *
 * The banner is deliberately not dismissable on its own. Reading the message
 * is what clears it - that is the entire point of `/!`, and a dismiss button
 * would make it just another notification.
 */
export function UrgentMessageBridge() {
  const { socket } = useSocket();
  const channelReadStateByChannel = useReadStates();
  const selectedChannelId = useSelectedChannelId();
  const { getUser } = useUserLookup();
  const { isPeerMuted } = usePeerSettings();
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const isDoNotDisturb = useIsDoNotDisturb();
  const openConversation = useOpenConversation();

  const [pending, setPending] = useState<IMessage[]>([]);
  const reminderToasts = useRef(new Set<string | number>());
  const reminderNotifications = useRef(new Map<number, DesktopNotification>());
  useEffect(() => {
    if (currentUserStatus !== "dnd" && pending.length > 0) return;
    reminderToasts.current.forEach((id) => toast.dismiss(id));
    reminderToasts.current.clear();
    reminderNotifications.current.forEach((notification) => notification.close());
    reminderNotifications.current.clear();
  }, [currentUserStatus, pending.length]);

  const latestRef = useRef({ currentUser, openConversation, isPeerMuted, getUser, selectedChannelId });
  latestRef.current = { currentUser, openConversation, isPeerMuted, getUser, selectedChannelId };

  // seed from the server, so a reload does not lose an outstanding reminder
  useEffect(() => {
    if (!currentUser?.id) {
      setPending([]);
      return;
    }

    let cancelled = false;

    api.message
      .getPendingUrgent()
      .then((response) => {
        if (cancelled) return;
        setPending(
          (response.messages ?? []).filter(
            (message) =>
              !message.systemType && (message.createdBy === null || !latestRef.current.isPeerMuted(message.createdBy)),
          ),
        );
      })
      .catch((error) => {
        // a missing reminder is not worth breaking the app over; new urgent
        // messages arriving over the socket still register
        console.debug("failed to load pending urgent messages", error);
      });

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  // new urgent messages as they arrive
  useEffect(() => {
    if (!currentUser?.id) return;

    const unsubscribe = socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (data: any) => {
      const message = data?.message as IMessage | undefined;
      if (!message?.isUrgent || message.systemType) return;

      const { currentUser: user, isPeerMuted: muted } = latestRef.current;

      // your own urgent message is not a reminder for you
      if (Number(message.createdBy) === Number(user?.id)) return;
      if (message.createdBy !== null && muted(message.createdBy)) return;

      setPending((prev) => (prev.some((item) => item.id === message.id) ? prev : [message, ...prev]));
    });

    return unsubscribe;
  }, [socket, currentUser?.id]);

  /**
   * Drop anything the read position has overtaken.
   *
   * Driven by read state rather than by "the channel is open", so a message
   * that arrives while you are scrolled up in that same channel keeps nagging
   * until you have actually reached it.
   */
  useEffect(() => {
    setPending((prev) => {
      const next = prev.filter((message) => {
        const readState = channelReadStateByChannel[message.channelId];
        if (!readState) return true;

        const readAtMs = Date.parse(readState.lastReadAt);
        if (!Number.isFinite(readAtMs)) return true;

        return Number(message.createdAt) > readAtMs;
      });

      return next.length === prev.length ? prev : next;
    });
  }, [channelReadStateByChannel]);

  // the repeating reminder
  useEffect(() => {
    if (pending.length === 0 || currentUserStatus === "dnd") return;

    const announce = () => {
      const message = pending[0];
      if (!message || isDoNotDisturb()) return;
      // the conversation is on screen: no sound or popup while the user is in
      // it. It stays outstanding, and reminds again if they leave it unread.
      if (isConversationInView(message.channelId, latestRef.current.selectedChannelId)) return;

      const author =
        message.author ?? (message.createdBy === null ? undefined : latestRef.current.getUser(message.createdBy));
      const authorName = author?.username ?? "Someone";

      appAudio.play("danger", { interrupt: true });

      if (!isConversationOpen(message.channelId, latestRef.current.selectedChannelId)) {
        const toastId = toast.custom(
          (id) => (
            <div
              onClickCapture={preventToastClickAfterSwipe}
              className="relative w-full min-w-0 rounded-xl border border-red-500/50 bg-popover/95 text-popover-foreground shadow-lg ring-1 ring-red-500/30 glass-menu">
              <ToastOpenButton
                aria-label={`Open urgent conversation from ${authorName}`}
                onClick={() => {
                  reminderToasts.current.delete(id);
                  toast.dismiss(id);
                  void latestRef.current.openConversation(message.channelId);
                }}
                className="relative flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-xl p-4 pr-11 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <AlertTriangle size={18} className="relative mt-0.5 shrink-0 text-red-400" aria-hidden />
                <span className="relative min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">Urgent from {authorName}</span>
                  <span className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm text-foreground/70 [overflow-wrap:anywhere]">
                    {previewOf(message.content)}
                  </span>
                </span>
              </ToastOpenButton>
              <ToastDismissButton
                onDismiss={() => {
                  reminderToasts.current.delete(id);
                  toast.dismiss(id);
                }}
              />
            </div>
          ),
          {
            duration: 6000,
            onDismiss: ({ id }) => {
              reminderToasts.current.delete(id);
            },
            onAutoClose: ({ id }) => {
              reminderToasts.current.delete(id);
            },
          },
        );
        reminderToasts.current.add(toastId);
      }

      if (!isWindowFocused()) {
        reminderNotifications.current.get(message.channelId)?.close();
        const notification = showDesktopNotification({
          title: `Urgent from ${authorName}`,
          body: previewOf(message.content),
          tag: `urgent-${message.channelId}`,
          requireInteraction: true,
          onClick: () => {
            void latestRef.current.openConversation(message.channelId);
          },
        });
        if (notification) reminderNotifications.current.set(message.channelId, notification);
      }
    };

    const interval = setInterval(announce, REMINDER_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [pending, currentUserStatus, isDoNotDisturb]);

  if (pending.length === 0 || currentUserStatus === "dnd") return null;

  const newest = pending[0];
  const author = newest.author ?? (newest.createdBy === null ? undefined : getUser(newest.createdBy));
  const authorName = author?.username ?? "Someone";

  return (
    // in electron the h-8 title bar owns the top of the window, and anything
    // laid over it stops being a drag handle
    <div
      className={`pointer-events-none fixed inset-x-0 z-50 flex justify-center p-2 ${
        electronAPI.isElectron() ? "top-8" : "top-0"
      }`}>
      <button
        type="button"
        onClick={() => {
          void openConversation(newest.channelId);
        }}
        className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border border-red-500/50 bg-red-950/90 px-3 py-2 text-left shadow-lg ring-1 ring-red-500/30 glass-menu transition-colors hover:bg-red-900/90">
        <AlertTriangle size={16} className="shrink-0 text-red-400" />

        <UserAvatar
          userId={newest.createdBy}
          name={authorName}
          size="sm"
          className="shrink-0"
          avatarClassName="w-7 h-7 border border-red-400/40"
        />

        <div className="min-w-0">
          <div className="truncate text-xs font-semibold text-red-100">
            Urgent from {authorName}
            {pending.length > 1 && (
              <span className="ml-1.5 font-normal text-red-300/80">+{pending.length - 1} more</span>
            )}
          </div>
          <div className="truncate text-xs text-red-200/70">{previewOf(newest.content)}</div>
        </div>

        <span className="ml-1 shrink-0 rounded bg-red-500/20 px-2 py-1 text-[11px] font-medium text-red-100">Read</span>
      </button>
    </div>
  );
}
