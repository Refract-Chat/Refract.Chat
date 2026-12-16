import { useMemo } from "react";
import {
  Ban,
  Copy,
  CornerUpLeft,
  Fingerprint,
  Forward,
  Link,
  Pencil,
  Pin,
  PinOff,
  RotateCw,
  Trash2,
  User,
  UserX,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { IMessage } from "@refract-chat/sdk";

import { messageActions } from "../lib/messageActions";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { copyToClipboard } from "../lib/clipboard";
import { messageLinkUrl } from "../lib/messageLinks";
import { openModeration } from "./ModerationDialogs";
import { useMessagingRefusal } from "../hooks/useConversations";
import { useCurrentServer } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";
import { reportFailure } from "../lib/reportFailure";

export type MessageActionId =
  | "reply"
  | "forward"
  | "copy"
  | "copyLink"
  | "copyId"
  | "edit"
  | "pin"
  | "delete"
  | "resendQueued"
  | "discardQueued"
  | "profile"
  | "kick"
  | "ban";

export type MessageAction = {
  id: MessageActionId;
  label: string;
  icon: LucideIcon;
  /** takes the click, so an action can read modifier keys off it */
  onSelect: (event: { shiftKey: boolean }) => void;
  /** shown in red, and separated from the rest */
  destructive?: boolean;
  /** whether the compact hover toolbar offers it */
  inToolbar?: boolean;
};

export interface MessageActionHandlers {
  onReply: (message: IMessage) => void;
  onForward: (message: IMessage) => void;
  onEdit: (message: IMessage) => void;
  /** `skipConfirm` is set by a shift-click, which deletes without asking */
  onDelete: (message: IMessage, skipConfirm: boolean) => void;
  onOpenProfile: (userId: number) => void;
}

/**
 * The actions available on one message.
 *
 * Built once and shared by the hover toolbar and the right-click menu, so the
 * two can never offer different things - the toolbar just renders the subset
 * flagged `inToolbar` as icon buttons.
 */
export function useMessageActions(
  message: IMessage,
  isPinned: boolean,
  handlers: MessageActionHandlers,
): MessageAction[] {
  const { hasChannelPermission, hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const messagingBlocked = !!useMessagingRefusal(message.channelId);
  const currentUser = useCurrentUser();

  return useMemo(() => {
    const channelId = message.channelId;
    const authorId = message.createdBy;
    const isOwn = message.createdBy === currentUser?.id;

    // a message still in flight has no server id to act on
    const isSettled = !message.isPending && !message.isFailed;

    const canSend = hasChannelPermission("send_messages", channelId);
    const canManageMessages = hasChannelPermission("manage_messages", channelId);
    const canManagePins = hasChannelPermission("manage_pins", channelId);
    const canModerate =
      hasServerPermission("manage_members") && !!currentServer && currentServer.createdBy !== message.createdBy;
    // nobody can ban the owner, so do not offer it
    const canBan =
      hasServerPermission("ban_members") && !!currentServer && currentServer.createdBy !== message.createdBy;

    // the author may always remove their own; moderators may remove anyone's
    const canDelete = isOwn || canManageMessages;

    const actions: MessageAction[] = [];

    if (message.content?.trim() && !message.invite && !message.inviteServerId && !message.poll) {
      actions.push({
        id: "copy",
        label: "Copy message",
        icon: Copy,
        onSelect: () => {
          void copyToClipboard(message.content, "Message");
        },
      });
    }

    // a link opens the message only for someone who can already read it (lib/messageLinks), so
    // sharing one gives nothing away
    if (isSettled && message.guid) {
      actions.push({
        id: "copyLink",
        label: "Copy Message Link",
        icon: Link,
        onSelect: () => {
          void copyToClipboard(messageLinkUrl(message.guid), "Message link");
        },
      });
    }

    if (isSettled && canSend && !message.systemType) {
      actions.push({
        id: "reply",
        label: "Reply",
        icon: CornerUpLeft,
        onSelect: () => handlers.onReply(message),
        inToolbar: true,
      });
    }

    if (isSettled) {
      actions.push({
        id: "forward",
        label: "Forward",
        icon: Forward,
        onSelect: () => handlers.onForward(message),
        inToolbar: true,
      });
    }

    // editing is not gated on send_messages - you may still fix a typo in a
    // server channel you have since lost posting rights in - but in a blocked
    // conversation an edit would be new words reaching the other person. An
    // invite's or poll's text only stands in for its card, so there is nothing to edit.
    if (isSettled && isOwn && !messagingBlocked && !message.inviteServerId && !message.poll) {
      actions.push({
        id: "edit",
        label: "Edit Message",
        icon: Pencil,
        onSelect: () => handlers.onEdit(message),
        inToolbar: true,
      });
    }

    if (isSettled && canManagePins) {
      actions.push({
        id: "pin",
        label: isPinned ? "Unpin Message" : "Pin Message",
        icon: isPinned ? PinOff : Pin,
        onSelect: () => {
          void (isPinned
            ? messageActions.unpin(message.channelId, message.id)
            : messageActions.pin(message.channelId, message.id));
        },
        inToolbar: true,
      });
    }

    if (authorId !== null && !message.systemType)
      actions.push({
        id: "profile",
        label: "View Profile",
        icon: User,
        onSelect: () => handlers.onOpenProfile(authorId),
      });

    // the GUID names it on every instance holding a copy, for reports and bots
    if (isSettled && message.guid) {
      actions.push({
        id: "copyId",
        label: "Copy Message ID",
        icon: Fingerprint,
        onSelect: () => {
          void copyToClipboard(message.guid, "Message ID");
        },
      });
    }

    if (isSettled && canDelete) {
      actions.push({
        id: "delete",
        label: "Delete Message",
        icon: Trash2,
        onSelect: (event) => handlers.onDelete(message, event.shiftKey),
        destructive: true,
        inToolbar: true,
      });
    }

    // One our instance holds for another that can't be reached, or gave up on: it is in no channel
    // yet, so there is nothing to delete, only its sending to try again or call off
    const queued = message.queued;
    if (queued) {
      if (queued.state === "failed" && queued.nonce) {
        actions.push({
          id: "resendQueued",
          label: "Send Again",
          icon: RotateCw,
          onSelect: () => {
            void messageActions
              .resendQueued(channelId, message)
              .catch((error) => reportFailure(error, "Couldn't send that message."));
          },
          inToolbar: true,
        });
      }
      actions.push({
        id: "discardQueued",
        label: queued.state === "failed" ? "Discard Message" : "Cancel Sending",
        icon: Trash2,
        onSelect: () => {
          void messageActions
            .discardQueued(channelId, message)
            .catch((error) => reportFailure(error, "Couldn't discard that message."));
        },
        destructive: true,
        inToolbar: true,
      });
    }

    const authorGuid = message.author?.guid;
    if (canModerate && !isOwn && authorId !== null && authorGuid && !message.systemType) {
      actions.push({
        id: "kick",
        label: "Kick User",
        icon: UserX,
        onSelect: () =>
          openModeration({
            kind: "kick",
            serverId: currentServer!.id,
            userId: authorId,
            userGuid: authorGuid,
            username: message.author?.username ?? "this user",
          }),
        destructive: true,
      });
    }

    if (canBan && !isOwn && authorId !== null && authorGuid && !message.systemType) {
      actions.push({
        id: "ban",
        label: "Ban User",
        icon: Ban,
        // asks first, and offers to send them a message
        onSelect: () =>
          openModeration({
            kind: "ban",
            serverId: currentServer.id,
            userId: authorId,
            userGuid: authorGuid,
            username: message.author?.username ?? "this user",
          }),
        destructive: true,
      });
    }

    return actions;
  }, [
    message,
    currentUser?.id,
    isPinned,
    hasChannelPermission,
    hasServerPermission,
    messagingBlocked,
    currentServer,
    handlers,
  ]);
}
