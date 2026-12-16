import type { ReactNode } from "react";
import { displayInstanceDomain } from "@refract-chat/sdk";
import {
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  Copy,
  Crown,
  DoorOpen,
  LogOut,
  Pencil,
  Settings,
  Star,
  StarOff,
  Trash2,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";

import { serverMemberStore } from "../lib/stores/serverMemberStore";
import type { ServerRecord } from "../lib/stores/serverStore";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useNotificationSettings } from "../contexts/NotificationSettingsContext";
import { useEntranceSound } from "../hooks/useEntranceSound";
import { useServerFavourites } from "../hooks/useServerFavourites";
import { useServers } from "../hooks/useServers";
import { useServerSoundboard } from "../hooks/useServerSoundboard";
import { SoundEmoji } from "./soundboard/SoundEmoji";
import { copyToClipboard } from "../lib/clipboard";
import { moveBy } from "../lib/shell";
import { MuteMenuItems, NotificationLevelSubmenu, saveSetting } from "./NotificationMenuItems";
import { ProfileStyleMenuItem } from "./ProfileStyleMenuItem";
import { openServerAction } from "./ServerActionDialogs";
import { openServerSettings, SERVER_SETTINGS_PERMISSIONS } from "./ServerSettingsDialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { usePermissions } from "../hooks/usePermissions";
import { useServerUnread } from "../hooks/useUnread";
import { unreadActions } from "../lib/unreadActions";

/**
 * Everything you can do to a server from its icon: favourite it (which also puts
 * it on the top bar), invite people, mute it or choose what it notifies about, open its settings,
 * copy its ID, and leave - which for its owner means deleting it.
 *
 * `children` must be a single element that passes on the props it is given,
 * as radix clones the trigger with its handlers.
 */
export function ServerMenu({ server, children }: { server: ServerRecord; children: ReactNode }) {
  const { unread, mentions } = useServerUnread(server.id);
  const { markServerRead } = unreadActions;
  const { hasServerPermissionIn } = usePermissions();
  const servers = useServers();
  const currentUser = useCurrentUser();
  const { getServerSetting, isServerMuted, updateServerSetting } = useNotificationSettings();
  const favourites = useServerFavourites();
  const favourite = favourites.isFavourite(server.id);
  // the order the top bar shows, without servers since left
  const favouriteOrder = favourites.ids.filter((id) => servers.some((item) => item.id === id));
  const favouriteIndex = favouriteOrder.indexOf(server.id);
  const moveFavourite = (step: -1 | 1) => favourites.reorder(moveBy(favouriteOrder, server.id, step));

  const setting = getServerSetting(server.id);
  const muted = isServerMuted(server.id);
  const isOwner = server.createdBy === currentUser?.id;
  // a server another instance owns is changed there, which is where what is done here is passed
  const remote = !!server.instance;
  const canInvite = hasServerPermissionIn(server.id, "create_invites");
  const canOpenSettings = SERVER_SETTINGS_PERMISSIONS.some((permission) =>
    hasServerPermissionIn(server.id, permission),
  );
  const hasUnread = unread > 0 || mentions > 0;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
        {children}
      </ContextMenuTrigger>

      <ContextMenuContent className="w-60">
        {remote && (
          <>
            <ContextMenuLabel className="text-xs font-normal text-muted-foreground">
              Hosted on {displayInstanceDomain(server.instance ?? "")}
            </ContextMenuLabel>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem
          disabled={!hasUnread}
          onClick={() =>
            void markServerRead(server.id).catch(() => toast.error(`Couldn't mark ${server.name} as read.`))
          }
          className="cursor-pointer">
          <CheckCheck size={16} />
          Mark all as read
        </ContextMenuItem>
        <ContextMenuItem onClick={() => favourites.toggle(server.id)} className="cursor-pointer">
          {favourite ? <StarOff size={16} /> : <Star size={16} />}
          {favourite ? "Remove from favourites" : "Add to favourites"}
        </ContextMenuItem>
        {favourite && favouriteOrder.length > 1 && (
          <>
            <ContextMenuItem
              disabled={favouriteIndex <= 0}
              onClick={() => moveFavourite(-1)}
              className="cursor-pointer">
              <ArrowLeft size={16} />
              Move left in favourites
            </ContextMenuItem>
            <ContextMenuItem
              disabled={favouriteIndex === favouriteOrder.length - 1}
              onClick={() => moveFavourite(1)}
              className="cursor-pointer">
              <ArrowRight size={16} />
              Move right in favourites
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />

        {canInvite && (
          <>
            <ContextMenuItem
              onClick={() => openServerAction({ kind: "invite", serverId: server.id })}
              className="cursor-pointer">
              <UserPlus size={16} />
              Invite people
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}

        <MuteMenuItems
          noun="server"
          muted={muted}
          mutedUntil={setting.mutedUntil}
          onMute={(seconds) =>
            void saveSetting(updateServerSetting(server.id, { muted: true, muteDurationSeconds: seconds }))
          }
          onUnmute={() => void saveSetting(updateServerSetting(server.id, { muted: false }))}
        />

        <NotificationLevelSubmenu
          value={setting.level}
          onChange={(level) => level && void saveSetting(updateServerSetting(server.id, { level }))}
          suppression={{
            suppressEveryone: setting.suppressEveryone,
            suppressRoles: setting.suppressRoles,
            onChange: (changes) => void saveSetting(updateServerSetting(server.id, changes)),
          }}
        />

        <ContextMenuSeparator />

        <ProfileStyleMenuItem scope="server" serverId={server.id} />

        <ContextMenuSeparator />

        {currentUser && (
          <ContextMenuItem
            onClick={() =>
              openServerAction({
                kind: "nickname",
                serverId: server.id,
                userId: currentUser.id,
                userGuid: currentUser.guid,
                username: currentUser.username,
                nickname: serverMemberStore.nickname(server.id, currentUser.id) ?? null,
              })
            }
            className="cursor-pointer">
            <Pencil size={16} />
            Change nickname
          </ContextMenuItem>
        )}

        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <DoorOpen size={16} />
            Entrance sound
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-56">
            <EntranceSoundItems serverId={server.id} />
          </ContextMenuSubContent>
        </ContextMenuSub>

        {canOpenSettings && (
          <ContextMenuItem onClick={() => openServerSettings({ serverId: server.id })} className="cursor-pointer">
            <Settings size={16} />
            Server settings
          </ContextMenuItem>
        )}

        {isOwner && (
          <ContextMenuItem
            onClick={() => openServerAction({ kind: "transfer", serverId: server.id })}
            className="cursor-pointer">
            <Crown size={16} />
            Transfer ownership
          </ContextMenuItem>
        )}

        <ContextMenuItem
          onClick={() => void copyToClipboard(String(server.id), "Server ID")}
          className="cursor-pointer">
          <Copy size={16} />
          Copy server ID
        </ContextMenuItem>

        <ContextMenuSeparator />

        <ContextMenuItem
          onClick={() => openServerAction({ kind: "leave", serverId: server.id })}
          variant="destructive"
          className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
          {isOwner ? <Trash2 size={16} /> : <LogOut size={16} />}
          {isOwner ? "Leave and delete server" : "Leave server"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** the server's sounds to pick one to play on joining its voice channels; mounted only while the submenu is open */
function EntranceSoundItems({ serverId }: { serverId: number }) {
  const { sounds, error, reload } = useServerSoundboard(serverId);
  const [soundId, setSoundId] = useEntranceSound(serverId);
  const availableSoundId = sounds?.some((sound) => sound.id === soundId) ? soundId : null;

  return (
    <>
      <ContextMenuLabel className="text-xs font-normal text-muted-foreground">
        Plays for everyone when you join a voice channel here, where you can use the soundboard
      </ContextMenuLabel>
      <ContextMenuSeparator />
      {error && <ContextMenuLabel className="text-xs font-normal text-red-400">{error}</ContextMenuLabel>}
      {error && (
        <ContextMenuItem
          onSelect={(event) => {
            event.preventDefault();
            reload();
          }}>
          Retry loading sounds
        </ContextMenuItem>
      )}
      {!sounds && !error && <ContextMenuLabel className="text-xs font-normal">Loading sounds...</ContextMenuLabel>}
      <ContextMenuRadioGroup
        value={String((sounds ? availableSoundId : soundId) ?? "none")}
        onValueChange={(value) => setSoundId(value === "none" ? null : Number(value))}>
        <ContextMenuRadioItem value="none">None</ContextMenuRadioItem>
        {sounds?.map((sound) => (
          <ContextMenuRadioItem key={sound.id} value={String(sound.id)}>
            <span className="truncate">
              {sound.emoji && (
                <>
                  <SoundEmoji emoji={sound.emoji} />{" "}
                </>
              )}
              {sound.name}
            </span>
          </ContextMenuRadioItem>
        ))}
      </ContextMenuRadioGroup>
      {sounds?.length === 0 && (
        <ContextMenuLabel className="text-xs font-normal text-muted-foreground">
          This server has no sounds yet.
        </ContextMenuLabel>
      )}
    </>
  );
}
