import { useEffect, useMemo, useRef, useState } from "react";
import { ChannelType, api, arrangeServerChannels, type IChannel } from "@refract-chat/sdk";
import { BellOff, ChevronDown, Hash, Headphones, Lock, Plus, Settings } from "lucide-react";
import { toast } from "sonner";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useLivekit } from "../../contexts/LivekitContext";
import { useNotificationSettings } from "../../contexts/NotificationSettingsContext";
import { useChannelLayoutDrag } from "../../hooks/useChannelLayoutDrag";
import { useCollapsedCategories } from "../../hooks/useCollapsedCategories";
import { ChannelMenu } from "../channels/ChannelMenus";
import { AddChannelDialog } from "../AddChannelDialog";
import { UnreadBadge } from "../UnreadBadge";
import { openServerSettings, SERVER_SETTINGS_PERMISSIONS } from "../ServerSettingsDialog";
import { CONVERSATION_DRAG_TYPE, encodeConversationDrag } from "../../lib/shell";
import { requestComposerFocus } from "../../lib/composerFocus";
import { useShell } from "./ShellContext";
import { VoiceChannelEntry } from "./VoiceChannelEntry";
import { FusionServerHeader } from "./FusionServerHeader";
import { ChannelListSkeleton } from "../LoadingStates";
import { useServerCategories, useServerChannels } from "../../hooks/useChannels";
import { channelActions } from "../../lib/channelActions";
import { useSelectedChannelId, useCurrentServer } from "../../hooks/useSelection";
import { useServerLoad } from "../../hooks/useAppStatus";
import { usePermissions } from "../../hooks/usePermissions";
import { useUnreadPart } from "../../hooks/useUnread";

/**
 * The open server's channels as Server Settings -> Channels arranges them:
 * the ones in no category first, then each category with its channels, text
 * and voice together in the order set there. Members who may edit channels
 * drag channels and whole categories to new places here too.
 */
export function ChannelLists({ onCollapse }: { onCollapse?: () => void }) {
  const shell = useShell();
  const { isChannelMuted } = useNotificationSettings();
  const { connectedChannelId } = useLivekit();
  // badges for every channel listed
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const mentionsByChannel = useUnreadPart("mentionsByChannel");
  const { hasServerPermission, hasChannelPermission } = usePermissions();
  const selectedChannelId = useSelectedChannelId();
  const currentServer = useCurrentServer();
  const { loading: isLoadingServerData } = useServerLoad();
  const serverChannels = useServerChannels(currentServer?.id);
  const serverCategories = useServerCategories(currentServer?.id);
  const { createChannel } = channelActions;
  const currentUser = useCurrentUser();
  const [adding, setAdding] = useState<{ categoryId: number | null } | null>(null);
  const [draggedMember, setDraggedMember] = useState<{ userId: number; userGuid: string; channelId: number } | null>(
    null,
  );
  const [dropChannelId, setDropChannelId] = useState<number | null>(null);
  const [movingMember, setMovingMember] = useState<number | null>(null);

  const sections = useMemo(
    () => arrangeServerChannels(serverChannels, serverCategories),
    [serverChannels, serverCategories],
  );
  const collapsed = useCollapsedCategories(
    currentUser?.id ?? null,
    currentServer?.id ?? null,
    serverCategories.map((category) => category.id),
  );
  // a collapsed category still shows where you are and what wants reading
  const showsCollapsed = (channel: IChannel) =>
    channel.id === selectedChannelId ||
    channel.id === connectedChannelId ||
    (mentionsByChannel[channel.id] ?? 0) > 0 ||
    (channel.type === ChannelType.SERVER_TEXT &&
      (unreadByChannel[channel.id] ?? 0) > 0 &&
      !isChannelMuted(channel.id, channel.serverId));
  const shown = sections.map((section) => ({
    ...section,
    channels: section.channels.filter(
      (channel) =>
        hasChannelPermission("view_channel", channel.id) &&
        (!section.category || !collapsed.isCollapsed(section.category.id) || showsCollapsed(channel)),
    ),
  }));

  // another instance's server too: what is arranged here is passed to it, under the member's roles there
  const canCreate = hasServerPermission("create_channels");
  const canManage = SERVER_SETTINGS_PERMISSIONS.some((permission) => hasServerPermission(permission));
  const canReorder = hasServerPermission("update_channels");
  const layout = useChannelLayoutDrag({
    enabled: canReorder,
    sections,
    shown,
    // somewhere a channel was put should not hide it
    onMovedInto: (categoryId) => {
      if (categoryId !== null && collapsed.isCollapsed(categoryId)) collapsed.toggle(categoryId);
    },
  });
  // Only a layout that finished loading may stay visible during its next refresh.
  const readyServerId = useRef<number | null>(null);
  const hasCurrentSections =
    !!currentServer &&
    (serverChannels.length > 0 || serverCategories.length > 0) &&
    serverChannels.every((channel) => channel.serverId === currentServer.id) &&
    serverCategories.every((category) => category.serverId === currentServer.id);
  useEffect(() => {
    if (!isLoadingServerData && hasCurrentSections && currentServer) readyServerId.current = currentServer.id;
  }, [isLoadingServerData, hasCurrentSections, currentServer]);
  if (!currentServer) return null;

  const canDropMember = (target: IChannel) => {
    const source = serverChannels.find((channel) => channel.id === draggedMember?.channelId);
    return (
      !!source &&
      source.type === ChannelType.SERVER_VOICE &&
      target.type === ChannelType.SERVER_VOICE &&
      source.serverId === target.serverId &&
      source.id !== target.id &&
      hasChannelPermission("move_members", source.id) &&
      hasChannelPermission("move_members", target.id) &&
      hasChannelPermission("connect", target.id)
    );
  };
  const renderChannel = (channel: IChannel, voiceCount = 0) => {
    const isVoice = channel.type === ChannelType.SERVER_VOICE;
    const muted = isChannelMuted(channel.id, channel.serverId);
    const Icon = isVoice ? Headphones : Hash;
    const row = layout.channelRow(channel);
    return (
      <ChannelMenu key={channel.id} channel={channel}>
        <button
          type="button"
          {...row}
          // a text channel also drags beside the open conversation; a voice channel only to a new place
          draggable={!isVoice || canReorder}
          onDragStart={(event) => {
            if (!isVoice) {
              event.dataTransfer.setData(
                CONVERSATION_DRAG_TYPE,
                encodeConversationDrag({ kind: "channel", channelId: channel.id }),
              );
            }
            row.onDragStart(event);
            event.dataTransfer.effectAllowed = canReorder ? (isVoice ? "move" : "copyMove") : "copy";
          }}
          onClick={(event) => {
            if (isVoice) return shell.openChannel(channel.id);
            if (event.shiftKey) shell.openSplit(channel.id);
            else shell.openChannel(channel.id);
            // ready to type, as when a DM is opened from the friends list
            requestComposerFocus(channel.id);
          }}
          className="shell-channel"
          data-channel-id={channel.id}
          data-voice-channel-id={isVoice ? channel.id : undefined}
          data-voice-drop-active={dropChannelId === channel.id || undefined}
          onDragOver={(event) => {
            if (row.onDragOver(event)) return;
            if (!canDropMember(channel) || movingMember !== null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropChannelId(channel.id);
          }}
          onDragLeave={() => setDropChannelId(null)}
          onDrop={async (event) => {
            if (row.onDrop(event)) return;
            if (!draggedMember || !canDropMember(channel) || movingMember !== null) return;
            event.preventDefault();
            event.stopPropagation();
            const member = draggedMember;
            setDraggedMember(null);
            setDropChannelId(null);
            setMovingMember(member.userId);
            try {
              await api.live.moveMember(member.channelId, channel.id, member.userGuid);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not move this member.");
            } finally {
              setMovingMember(null);
            }
          }}
          aria-current={selectedChannelId === channel.id ? "page" : undefined}
          title={channel.name ?? undefined}>
          <Icon size={16} />
          <span className="shell-channel-name">{channel.name}</span>
          {channel.isPrivate && <Lock size={11} />}
          {channel.isNsfw && <small aria-label="18+ channel">18+</small>}
          {muted && <BellOff size={12} aria-label="Muted" />}
          {isVoice ? (
            channel.userLimit ? (
              <small title={`Up to ${channel.userLimit} people at once`}>
                {voiceCount}/{channel.userLimit}
              </small>
            ) : (
              <small>{voiceCount || ""}</small>
            )
          ) : (
            <UnreadBadge
              count={selectedChannelId === channel.id || muted ? 0 : (unreadByChannel[channel.id] ?? 0)}
              mentions={selectedChannelId === channel.id ? 0 : (mentionsByChannel[channel.id] ?? 0)}
            />
          )}
        </button>
      </ChannelMenu>
    );
  };
  const renderEntry = (channel: IChannel) =>
    channel.type === ChannelType.SERVER_VOICE ? (
      <VoiceChannelEntry
        key={channel.id}
        channel={channel}
        onMemberDragStart={setDraggedMember}
        onMemberDragEnd={() => {
          setDraggedMember(null);
          setDropChannelId(null);
        }}
        movingMember={movingMember}>
        {(count) => renderChannel(channel, count)}
      </VoiceChannelEntry>
    ) : (
      renderChannel(channel)
    );

  const [loose, ...categorised] = shown;
  return (
    <aside className="shell-channel-sidebar" aria-label="Channels" data-channel-layout="">
      <FusionServerHeader server={currentServer} onCollapse={onCollapse} />
      {isLoadingServerData && !(readyServerId.current === currentServer.id && hasCurrentSections) ? (
        <ChannelListSkeleton />
      ) : (
        <>
          {loose.channels.length > 0 ? (
            <div className="shell-channel-list shell-channel-loose">{loose.channels.map(renderEntry)}</div>
          ) : layout.channelDragging && categorised.length > 0 ? (
            // With every channel in a category, somewhere to take one out, shown only while a channel
            // is dragged. It pushes the list down; it appears a frame after the drag starts, since
            // changing the page during dragstart can cancel the drag.
            <div
              className="shell-channel-drop-zone"
              title="Drop a channel here to move it out of its category"
              {...layout.intoSection(null)}>
              Uncategorised
            </div>
          ) : null}
          {categorised.map(({ category, channels }) => {
            const isCollapsed = collapsed.isCollapsed(category!.id);
            return (
              <div
                key={category!.id}
                className="shell-channel-category"
                role="group"
                aria-label={category!.name}
                {...layout.categoryBlock(category!)}>
                <div className="shell-channel-category-header" {...layout.categoryHeader(category!)}>
                  <h2>
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      aria-keyshortcuts={canReorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                      onClick={() => collapsed.toggle(category!.id)}>
                      <ChevronDown size={12} aria-hidden="true" />
                      <span>{category!.name}</span>
                      {category!.isPrivate && <Lock size={10} aria-label="Private" />}
                    </button>
                  </h2>
                  {canCreate && (
                    <button
                      type="button"
                      onClick={() => setAdding({ categoryId: category!.id })}
                      aria-label={`Create a channel in ${category!.name}`}
                      title="Add channel">
                      <Plus size={13} />
                    </button>
                  )}
                </div>
                <div className="shell-channel-list">{channels.map(renderEntry)}</div>
              </div>
            );
          })}
        </>
      )}
      {(canCreate || canManage) && (
        <div className="shell-channel-actions">
          {canCreate && (
            <button type="button" onClick={() => setAdding({ categoryId: null })} aria-label="Add channel">
              <Plus size={14} />
              Add channel
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => openServerSettings({ serverId: currentServer.id, tab: "channels" })}
              aria-label="Manage channels">
              <Settings size={14} />
              Manage channels
            </button>
          )}
        </div>
      )}
      <AddChannelDialog
        open={adding !== null}
        onOpenChange={(open) => !open && setAdding(null)}
        categoryName={serverCategories.find((category) => category.id === adding?.categoryId)?.name}
        onCreateChannel={(name, type, access) =>
          createChannel(currentServer.id, adding?.categoryId ?? null, name, type, access)
        }
      />
    </aside>
  );
}
