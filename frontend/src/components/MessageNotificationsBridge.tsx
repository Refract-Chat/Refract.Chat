import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import { api, ChannelType, IChannel, IMessage, SocketEventType, messagePreviewText } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { useDisplayName } from "../hooks/useDisplayName";
import { usePeerSettings } from "../hooks/usePeerSettings";
import { useCurrentUser, useOwnStatus } from "../hooks/useCurrentUser";
import { useSocket } from "../contexts/SocketContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { getPrivateChannelDisplayName } from "../lib/channelNames";
import {
  ensureNotificationPermission,
  isConversationInView,
  isConversationOpen,
  isWindowFocused,
  showDesktopNotification,
  type DesktopNotification,
} from "../lib/notifications";
import { useOpenConversation } from "../hooks/useOpenConversation";
import { getStillUrl } from "../lib/media";
import { appAudio } from "../lib/audio";
import { electronAPI } from "../lib/electron";
import { canOpenInSplitView, openInSplitView } from "../lib/shell";
import { MessageToastCard } from "./MessageToastCard";
import { mentionLabel } from "../lib/mentions";
import { useServers } from "../hooks/useServers";
import { channelStore, NO_CHANNELS } from "../lib/stores/channelStore";
import { useConversations } from "../hooks/useConversations";
import { useSelectedChannelId } from "../hooks/useSelection";
import { shouldNotifyForMessage as shouldNotifyFor } from "../lib/messageAttention";
import { unreadStore } from "../lib/stores/unreadStore";

const PREVIEW_MAX_LENGTH = 400;

/**
 * How long a message toast stays up.
 *
 * Long enough to read the preview and start a reply. The timer is ours rather
 * than sonner's `duration`, because a toast you can type into must not close
 * under the caret - see `toastTimers` below. Once the reply box is in use the
 * card takes over with its own, longer idle timeout (REPLY_IDLE_MS).
 */
const TOAST_DURATION_MS = 8_000;

/** The message as preview text, or what it carries when it has none. */
function previewOf(message: IMessage, mentionName: (userId: number) => string): string {
  const content = messagePreviewText(message.content, {
    mentionLabel: (mention) => `@${mentionLabel(mention, mentionName, [])}`,
    maxLength: PREVIEW_MAX_LENGTH,
  });
  if (content) return content;
  const attachmentCount = message.media?.length ?? 0;
  if (attachmentCount > 0) return attachmentCount === 1 ? "sent an attachment" : `sent ${attachmentCount} attachments`;
  return "sent a message";
}

/**
 * Raises a toast, and an OS notification when the window is in the background,
 * for messages arriving somewhere the user is not currently looking.
 *
 * Presentation only: lib/stores/unreadStore keeps the unread counts, and this
 * decides what to show about each new message. Rendered once, near the top of
 * the tree.
 */
export function MessageNotificationsBridge(): null {
  const openConversation = useOpenConversation();
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const selectedChannelId = useSelectedChannelId();
  const privateChannels = useConversations();
  const servers = useServers();
  const { getUser } = useUserLookup();
  const getDisplayName = useDisplayName();
  const { isPeerMuted, peerSettings } = usePeerSettings();
  const currentUser = useCurrentUser();
  // the same test the sound and the badge use (lib/messageAttention), with this user's settings now
  const shouldNotifyForMessage = useCallback(
    (message: IMessage) => shouldNotifyFor(message, currentUser, unreadStore.notificationSettings()),
    [currentUser],
  );
  const currentUserStatus = useOwnStatus();

  // read inside the socket handler, which must not be re-subscribed on every
  // preference, channel-list or selection change
  const latestRef = useRef({
    currentUser,
    servers,
    privateChannels,
    selectedChannelId,
    preferences,
    openConversation,
    getUser,
    getDisplayName,
    isPeerMuted,
    shouldNotifyForMessage,
  });
  latestRef.current = {
    currentUser,
    servers,
    privateChannels,
    selectedChannelId,
    preferences,
    openConversation,
    getUser,
    getDisplayName,
    isPeerMuted,
    shouldNotifyForMessage,
  };

  const activeToasts = useRef(new Map<string | number, number | null>());
  const desktopNotifications = useRef(
    new Map<number, { authorId: number | null; notification: DesktopNotification }>(),
  );

  /**
   * Auto-close timers for the message toasts.
   *
   * Sonner's own `duration` cannot be stopped once the toast is up, and these
   * toasts hold a reply box: a timer that fires while someone is typing would
   * take the half-written reply with it. So the toast is raised with an
   * infinite duration and closed from here instead - paused while the pointer
   * is over it, and handed to the card's idle timeout once the reply box is in
   * use.
   */
  const toastTimers = useRef(new Map<string | number, ReturnType<typeof setTimeout>>());

  /**
   * Toasts whose reply box is in use; the card times those out itself when idle.
   *
   * Distinct from simply having no timer, which is also true of a toast merely
   * paused under the pointer - that one has to start counting again on the way
   * out, and this one must leave the countdown to the card.
   */
  const stickyToasts = useRef(new Set<string | number>());

  const clearToastTimer = useCallback((id: string | number) => {
    const timer = toastTimers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
  }, []);

  const startToastTimer = useCallback(
    (id: string | number) => {
      if (stickyToasts.current.has(id)) return;

      clearToastTimer(id);
      toastTimers.current.set(
        id,
        setTimeout(() => {
          toastTimers.current.delete(id);
          toast.dismiss(id);
        }, TOAST_DURATION_MS),
      );
    },
    [clearToastTimer],
  );

  const forgetToast = useCallback(
    (id: string | number) => {
      clearToastTimer(id);
      stickyToasts.current.delete(id);
      activeToasts.current.delete(id);
    },
    [clearToastTimer],
  );

  useEffect(() => {
    activeToasts.current.forEach((authorId, id) => {
      if (currentUserStatus === "dnd" || (authorId !== null && isPeerMuted(authorId))) {
        forgetToast(id);
        toast.dismiss(id);
      }
    });
    desktopNotifications.current.forEach(({ authorId, notification }, channelId) => {
      if (currentUserStatus === "dnd" || (authorId !== null && isPeerMuted(authorId))) {
        notification.close();
        desktopNotifications.current.delete(channelId);
      }
    });
  }, [peerSettings, isPeerMuted, currentUserStatus]);

  useEffect(
    () => () => {
      toastTimers.current.forEach((timer) => clearTimeout(timer));
      toastTimers.current.clear();
      stickyToasts.current.clear();
      activeToasts.current.forEach((_author, id) => toast.dismiss(id));
      activeToasts.current.clear();
      desktopNotifications.current.forEach(({ notification }) => notification.close());
      desktopNotifications.current.clear();
    },
    [currentUser?.id],
  );

  const desktopEnabled = preferences.enableDesktopNotifications ?? true;

  // ask once, and only if the user actually wants OS notifications
  useEffect(() => {
    if (!desktopEnabled) return;
    void ensureNotificationPermission();
  }, [desktopEnabled]);

  useEffect(() => {
    if (!currentUser?.id) return;

    let active = true;
    // a server's channels, from lib/stores/channelStore, which keeps them current once read
    const loadChannels = async (serverId: number) => {
      const held = channelStore.get(serverId);
      if (held.loaded) return held.channels;
      try {
        return (await channelStore.load(serverId)).channels;
      } catch {
        return NO_CHANNELS;
      }
    };

    const unsubscribe = socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, async (data: any) => {
      const message = data?.message as IMessage | undefined;
      if (!message) return;

      const {
        currentUser: user,
        servers: joinedServers,
        privateChannels: dms,
        selectedChannelId: openChannelId,
        getUser: lookupUser,
        getDisplayName: displayNameOf,
        shouldNotifyForMessage: shouldNotify,
      } = latestRef.current;

      if (!user?.id) return;
      if (!shouldNotify(message)) return;
      const authorId = message.createdBy ?? message.author?.id ?? null;

      const channelId = Number(message.channelId);
      if (!Number.isFinite(channelId)) return;

      // nothing to announce about a conversation already on screen - the open
      // one or a split view's - unless the window is in the background and the
      // user cannot see it
      if (isConversationInView(channelId, openChannelId)) return;
      appAudio.play("danger", { interrupt: true });

      let channel: IChannel | undefined = dms.find((item) => item.id === channelId) || channelStore.channel(channelId);

      // Not every server's channels are held. Resolve the source before
      // presenting its toast, without changing which server is open.
      if (!channel && message.serverId !== null) {
        const serverIds = typeof message.serverId === "number" ? [message.serverId] : joinedServers.map((s) => s.id);
        for (const serverId of serverIds) {
          channel = (await loadChannels(serverId)).find((item) => item.id === channelId);
          if (channel || !active) break;
        }
      }
      // A lookup may finish after a mute, navigation or account change.
      if (
        !active ||
        latestRef.current.currentUser?.id !== user.id ||
        !latestRef.current.shouldNotifyForMessage(message) ||
        isConversationInView(channelId, latestRef.current.selectedChannelId)
      )
        return;

      const sourceServerId = channel?.serverId ?? message.serverId ?? null;
      const isDirectMessage = sourceServerId === null && (!!channel || message.serverId === null);

      // a server channel is named with its server: "#general" alone does not
      // say which of several servers' #general it was
      const serverName = latestRef.current.servers.find((s) => s.id === sourceServerId)?.name;
      const channelLabel = !channel
        ? sourceServerId !== null
          ? `${serverName ?? "Server"} · #channel-${channelId}`
          : "Conversation"
        : isDirectMessage
          ? getPrivateChannelDisplayName(channel, user.id)
          : serverName
            ? `${serverName} · #${channel.name}`
            : `#${channel.name}`;

      const author = message.author ?? (message.createdBy ? lookupUser(message.createdBy) : undefined);
      // a server message names the author as that server knows them
      const authorName = message.systemType
        ? "Server"
        : author
          ? displayNameOf(author.id, sourceServerId, author.username)
          : "Someone";

      const title = channelLabel && !isDirectMessage ? `${authorName} in ${channelLabel}` : authorName;
      const body = previewOf(message, (userId) => displayNameOf(userId, sourceServerId, `user-${userId}`));
      const prefs = latestRef.current.preferences;

      // the desktop app flashes its taskbar button and tray icon; it ignores
      // this while the window is focused, and so does this check
      if ((prefs.flashOnNotification ?? true) && !isWindowFocused()) electronAPI.flashWindow();

      const open = () => {
        void latestRef.current.openConversation(channelId, channel);
      };

      // An in-app toast would cover a conversation already open in a pane,
      // even when the app is unfocused. Desktop alerts can still bring the
      // user back to the app while it is in the background.
      if (
        (prefs.enableToastNotifications ?? true) &&
        !isConversationOpen(channelId, latestRef.current.selectedChannelId)
      ) {
        // beside whatever is on screen, for a conversation the split view takes: a text
        // channel or direct message, with a shell there to open it
        const splitChannel =
          channel && channel.type !== ChannelType.SERVER_VOICE && canOpenInSplitView() ? channel : null;

        const sendReply = async (content: string, mediaIds?: number[]) => {
          // posted straight to the originating channel, with no pending copy:
          // the CHANNEL_MESSAGE_ADDED echo adds it to that channel's messages
          // (lib/stores/messageStore) wherever they are shown.
          await api.message.sendMessage({ channelId, content, mediaIds });
        };

        const toastId = toast.custom(
          (id) => (
            <div
              className="w-full"
              onMouseEnter={() => clearToastTimer(id)}
              // startToastTimer is a no-op once the toast is sticky
              onMouseLeave={() => startToastTimer(id)}>
              <MessageToastCard
                authorId={author?.id}
                authorName={authorName}
                channel={channel ?? null}
                channelLabel={channelLabel && !isDirectMessage ? channelLabel : null}
                preview={body}
                onOpen={() => {
                  toast.dismiss(id);
                  open();
                }}
                onOpenSplit={
                  splitChannel
                    ? () => {
                        forgetToast(id);
                        toast.dismiss(id);
                        openInSplitView(channelId, splitChannel);
                      }
                    : undefined
                }
                onReply={sendReply}
                onEngage={() => {
                  stickyToasts.current.add(id);
                  clearToastTimer(id);
                }}
                onDisengage={() => {
                  stickyToasts.current.delete(id);
                  startToastTimer(id);
                }}
                onDismiss={() => {
                  forgetToast(id);
                  toast.dismiss(id);
                }}
              />
            </div>
          ),
          {
            // closing is driven by our own timer, see `toastTimers`
            duration: Infinity,
            onDismiss: (item) => forgetToast(item.id),
            onAutoClose: (item) => forgetToast(item.id),
          },
        );

        activeToasts.current.set(toastId, authorId);
        startToastTimer(toastId);
      }

      // an OS notification while the window is focused would duplicate the
      // toast the user can already see
      if ((prefs.enableDesktopNotifications ?? true) && !isWindowFocused()) {
        desktopNotifications.current.get(channelId)?.notification.close();
        const notification = showDesktopNotification({
          title,
          body,
          // a video picture's still: a notification can only show an image
          icon: getStillUrl(author?.icon ?? null) || undefined,
          // one notification per conversation, replaced as messages arrive,
          // rather than a queue the user has to dismiss one by one
          tag: `channel-${channelId}`,
          onClick: open,
        });
        if (notification) {
          desktopNotifications.current.set(channelId, { authorId, notification });
          notification.addEventListener("close", () => {
            if (desktopNotifications.current.get(channelId)?.notification === notification) {
              desktopNotifications.current.delete(channelId);
            }
          });
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [socket, currentUser?.id]);

  return null;
}
