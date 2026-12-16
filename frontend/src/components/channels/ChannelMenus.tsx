import type { ReactNode } from "react";
import { CheckCheck, Columns2, Copy, CopyPlus, Settings, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { ChannelType, IChannel } from "@refract-chat/sdk";

import { useNotificationSettings } from "../../contexts/NotificationSettingsContext";
import { copyToClipboard } from "../../lib/clipboard";
import { openInSplitView } from "../../lib/shell";
import { MuteMenuItems, NotificationLevelSubmenu, saveSetting } from "../NotificationMenuItems";
import { openServerAction } from "../ServerActionDialogs";
import { openServerSettings } from "../ServerSettingsDialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../ui/context-menu";
import { useSelectedChannelId } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";
import { useChannelUnread } from "../../hooks/useUnread";
import { unreadActions } from "../../lib/unreadActions";

/**
 * Whether the member can open a channel's settings: to edit it, or to change
 * who can see it and what roles may do there. Deleting alone is on the menu.
 */
export function useCanOpenChannelSettings() {
  const { hasServerPermission } = usePermissions();
  return hasServerPermission("update_channels") || hasServerPermission("update_roles");
}

/**
 * Right-click on a channel: mute it and choose what it notifies about (text
 * channels; voice channels have no messages), open its settings, invite
 * people, delete it, and copy its ID.
 *
 * `children` is the row, which must pass on the props radix gives it.
 */
export function ChannelMenu({ channel, children }: { channel: IChannel; children: ReactNode }) {
  const { unread, mentions } = useChannelUnread(channel.id);
  const { markChannelRead } = unreadActions;
  const { hasServerPermission } = usePermissions();
  const selectedChannelId = useSelectedChannelId();
  const { getServerSetting, getChannelSetting, isServerMuted, isChannelMuted, updateChannelSetting } =
    useNotificationSettings();
  const canOpenSettings = useCanOpenChannelSettings();

  const serverId = channel.serverId;
  const isText = channel.type === ChannelType.SERVER_TEXT;
  const serverSetting = getServerSetting(serverId);
  const channelSetting = getChannelSetting(channel.id, serverId);
  const serverMuted = isServerMuted(serverId);
  const ownMute = channelSetting.muted && isChannelMuted(channel.id, null);
  const hasUnread = unread > 0 || mentions > 0;

  const canInvite = hasServerPermission("create_invites");
  const canDelete = hasServerPermission("delete_channels");
  const canDuplicate = hasServerPermission("create_channels");

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>

      <ContextMenuContent className="w-60">
        {isText && (
          <>
            <ContextMenuItem
              disabled={!hasUnread}
              onClick={() =>
                void markChannelRead(channel.id).catch(() => toast.error(`Couldn't mark #${channel.name} as read.`))
              }
              className="cursor-pointer">
              <CheckCheck size={16} />
              Mark all as read
            </ContextMenuItem>
            {selectedChannelId !== null && selectedChannelId !== channel.id && (
              <ContextMenuItem onClick={() => openInSplitView(channel.id)} className="cursor-pointer">
                <Columns2 size={16} />
                Open in split view
              </ContextMenuItem>
            )}
            <MuteMenuItems
              noun="channel"
              muted={ownMute}
              mutedUntil={channelSetting.mutedUntil}
              mutedBy={serverMuted ? "The server is muted too" : undefined}
              onMute={(seconds) =>
                void saveSetting(updateChannelSetting(channel.id, { muted: true, muteDurationSeconds: seconds }))
              }
              onUnmute={() => void saveSetting(updateChannelSetting(channel.id, { muted: false }))}
            />
            <NotificationLevelSubmenu
              value={channelSetting.level}
              serverLevel={serverSetting.level}
              onChange={(level) => void saveSetting(updateChannelSetting(channel.id, { level }))}
            />
            <ContextMenuSeparator />
          </>
        )}

        {canOpenSettings && (
          <ContextMenuItem
            onClick={() => openServerSettings({ serverId, tab: "channels", channelId: channel.id })}
            className="cursor-pointer">
            <Settings size={16} />
            Channel settings
          </ContextMenuItem>
        )}

        {canInvite && (
          <ContextMenuItem onClick={() => openServerAction({ kind: "invite", serverId })} className="cursor-pointer">
            <UserPlus size={16} />
            Invite people
          </ContextMenuItem>
        )}

        {canDuplicate && (
          <ContextMenuItem
            onClick={() =>
              openServerAction({ kind: "duplicateChannel", channelId: channel.id, name: channel.name ?? "" })
            }
            className="cursor-pointer">
            <CopyPlus size={16} />
            Duplicate channel
          </ContextMenuItem>
        )}

        <ContextMenuItem
          onClick={() => void copyToClipboard(String(channel.id), "Channel ID")}
          className="cursor-pointer">
          <Copy size={16} />
          Copy channel ID
        </ContextMenuItem>

        {canDelete && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onClick={() =>
                openServerAction({ kind: "deleteChannel", channelId: channel.id, name: channel.name ?? "" })
              }
              variant="destructive"
              className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
              <Trash2 size={16} />
              Delete channel
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
