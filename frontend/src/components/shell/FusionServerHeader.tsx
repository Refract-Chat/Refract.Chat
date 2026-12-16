import { useState, type CSSProperties } from "react";
import { displayInstanceDomain } from "@refract-chat/sdk";
import {
  CheckCheck,
  ChevronDown,
  Copy,
  Grid2X2,
  LogOut,
  PanelLeftClose,
  Settings,
  Star,
  StarOff,
  Trash2,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerFavourites } from "../../hooks/useServerFavourites";
import { useServerMemberList } from "../../hooks/useServers";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { copyToClipboard } from "../../lib/clipboard";
import { getAssetUrl } from "../../lib/media";
import { CalendarSidebarEntry } from "../calendar/CalendarSidebarEntry";
import { ServerGlyph } from "../ServerGlyph";
import { ServerMenu } from "../ServerMenu";
import { openServerAction } from "../ServerActionDialogs";
import { openServerSettings, SERVER_SETTINGS_PERMISSIONS } from "../ServerSettingsDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useShell } from "./ShellContext";
import { usePermissions } from "../../hooks/usePermissions";
import { useServerUnread } from "../../hooks/useUnread";
import { unreadActions } from "../../lib/unreadActions";

/** Keep the server's artwork above its name, with controls available by mouse or keyboard. */
export function FusionServerHeader({ server, onCollapse }: { server: ServerRecord; onCollapse?: () => void }) {
  const { markServerRead } = unreadActions;
  const serverUnread = useServerUnread(server.id);
  const { hasServerPermissionIn } = usePermissions();
  const memberCount = useServerMemberList(server.id).length;
  const currentUser = useCurrentUser();
  const { goHome } = useShell();
  const favourites = useServerFavourites();
  const banner = getAssetUrl(server.banner);
  const [failedBanner, setFailedBanner] = useState<string | null>(null);
  const showBanner = !!banner && banner !== failedBanner;
  // a server another instance owns is changed there, which is where what is done here is passed:
  // a member from here has whatever their roles there allow
  const remote = !!server.instance;
  const canManage = SERVER_SETTINGS_PERMISSIONS.some((permission) => hasServerPermissionIn(server.id, permission));
  const canInvite = hasServerPermissionIn(server.id, "create_invites");
  const isOwner = currentUser?.id === server.createdBy;
  // the same favourites the Home page stars; they are also pinned beside the command bar
  const favourite = favourites.isFavourite(server.id);
  const unread = serverUnread.unread > 0 || serverUnread.mentions > 0;

  return (
    <div
      className="fusion-server-header"
      style={{ "--server-color": server.color || "var(--primary)" } as CSSProperties}>
      <div className="fusion-server-banner" data-has-banner={showBanner}>
        {showBanner ? (
          <img src={banner} alt={`${server.name} server banner`} onError={() => setFailedBanner(banner)} />
        ) : (
          <div className="fusion-server-banner-fallback" aria-hidden="true">
            <ServerGlyph name={server.name} icon={server.icon} className="h-14 w-14 rounded-xl text-xl" />
          </div>
        )}
        {onCollapse && (
          <button
            type="button"
            data-sidebar-collapse
            className="shell-icon-button fusion-server-collapse"
            aria-label="Collapse channels"
            title="Hide sidebar"
            aria-expanded={true}
            aria-controls="shell-channels"
            onClick={onCollapse}>
            <PanelLeftClose size={17} />
          </button>
        )}
      </div>
      <DropdownMenu>
        <ServerMenu server={server}>
          <DropdownMenuTrigger asChild>
            <button type="button" className="fusion-server-name" aria-label={`${server.name} server actions`}>
              {server.icon && <ServerGlyph name={server.name} icon={server.icon} className="h-10 w-10" />}
              <span className="fusion-server-details">
                <strong>{server.name}</strong>
                <small>
                  {memberCount} members{remote ? ` · on ${displayInstanceDomain(server.instance ?? "")}` : ""}
                </small>
              </span>
              <ChevronDown size={16} aria-hidden />
            </button>
          </DropdownMenuTrigger>
        </ServerMenu>
        <DropdownMenuContent align="start" className="w-60" aria-label={`${server.name} actions`}>
          <DropdownMenuItem
            disabled={!unread}
            onSelect={() =>
              void markServerRead(server.id).catch(() => toast.error(`Couldn't mark ${server.name} as read.`))
            }>
            <CheckCheck size={16} /> Mark all as read
          </DropdownMenuItem>
          {canInvite && (
            <DropdownMenuItem onSelect={() => openServerAction({ kind: "invite", serverId: server.id })}>
              <UserPlus size={16} /> Invite people
            </DropdownMenuItem>
          )}
          {canManage && (
            <DropdownMenuItem onSelect={() => openServerSettings({ serverId: server.id })}>
              <Settings size={16} /> Server settings
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => void copyToClipboard(String(server.id), "Server ID")}>
            <Copy size={16} /> Copy server ID
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => favourites.toggle(server.id)}>
            {favourite ? <StarOff size={16} /> : <Star size={16} />}
            {favourite ? "Remove from favourites" : "Add to favourites"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={goHome}>
            <Grid2X2 size={16} /> All your servers
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => openServerAction({ kind: "leave", serverId: server.id })}>
            {isOwner ? <Trash2 size={16} /> : <LogOut size={16} />}
            {isOwner ? "Leave and delete server" : "Leave server"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CalendarSidebarEntry server={server} />
    </div>
  );
}
