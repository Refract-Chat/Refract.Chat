import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";

import { cn } from "./ui/utils";

import {
  Settings,
  Shield,
  Users,
  Image as ImageIcon,
  Hash,
  Lock,
  Gavel,
  Link2,
  ScrollText,
  Crown,
  Award,
  AudioLines,
  Bot,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useCurrentUser } from "../hooks/useCurrentUser";
import { getAssetUrl } from "../lib/media";
import { describeRoleError } from "../lib/roles";
import { serverActions } from "../lib/serverActions";
import type { ServerRecord } from "../lib/stores/serverStore";

import {
  ChannelType,
  ServerPermission,
  toApiErrorResponse,
  MAX_SERVER_NAME_LENGTH,
  MAX_SERVER_DESCRIPTION_LENGTH,
  getServerAfkTimeout,
  getServerWelcomeChannelId,
  getServerCalendarsEnabled,
  SERVER_AFK_TIMEOUTS,
  displayInstanceDomain,
} from "@refract-chat/sdk";

import { FederationPill } from "./FederationPill";

import { ServerRolesTab } from "./roles/ServerRolesTab";
import { ServerMembersTab } from "./roles/ServerMembersTab";
import { ServerChannelsTab, type ChannelsTabSelection } from "./channels/ServerChannelsTab";
import { ServerBansTab } from "./bans/ServerBansTab";
import { ServerInvitesTab } from "./invites/ServerInvitesTab";
import { AuditLogTab } from "./audit/AuditLogTab";
import { ServerBotsTab, type OpenBotRequest } from "./bots/ServerBotsTab";
// only fetched when its tab is opened; the dialog itself is mounted for every session
const BadgeManager = lazy(() => import("./badges/BadgeManager").then((module) => ({ default: module.BadgeManager })));
const SoundboardManager = lazy(() =>
  import("./soundboard/SoundboardManager").then((module) => ({ default: module.SoundboardManager })),
);
import { openServerAction } from "./ServerActionDialogs";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { useServerChannels } from "../hooks/useChannels";
import { selectionStore } from "../lib/stores/selectionStore";
import { useCurrentServer, useSelectedServerId } from "../hooks/useSelection";
import { useServerLoad } from "../hooks/useAppStatus";
import { usePermissions } from "../hooks/usePermissions";
import { InfoHint } from "./ui/info-hint";

export type ServerSettingsTab =
  | "overview"
  | "channels"
  | "roles"
  | "members"
  | "invites"
  | "bans"
  | "badges"
  | "soundboard"
  | "bots"
  | "audit";

export interface ServerSettingsRequest {
  /** the server to open it for; the open server when left out */
  serverId?: number;
  tab?: ServerSettingsTab;
  /** with the channels tab: the channel, or category, to open straight into */
  channelId?: number | null;
  categoryId?: number | null;
  /** with the bots tab: the bot, by its user id, whose editor to open straight into */
  botUserId?: number | null;
}

let showSettings: ((request: ServerSettingsRequest) => void) | null = null;

/**
 * Open server settings from anywhere: the sidebar gear, a server's menu, a
 * channel's gear or menu. Shaped like `openModeration`, with the one dialog
 * mounted by `<ServerSettingsHost />`, so a channel's settings and the
 * server's Channels tab are the same screen rather than two to keep in step.
 */
export function openServerSettings(request: ServerSettingsRequest = {}) {
  showSettings?.(request);
}

/** permissions that give a member something to do in server settings */
export const SERVER_SETTINGS_PERMISSIONS: readonly ServerPermission[] = [
  "manage_server",
  "create_channels",
  "update_channels",
  "delete_channels",
  "create_roles",
  "update_roles",
  "delete_roles",
  "assign_roles",
  "manage_members",
  "ban_members",
  "create_invites",
  "manage_invites",
  "view_audit_log",
  "manage_badges",
  "manage_soundboard",
  "create_bots",
];

/**
 * What a server on another instance keeps to itself: badges, which don't cross
 * instances. Everything else is passed to it.
 */
const OWNER_ONLY_TABS: readonly ServerSettingsTab[] = ["badges"];

const TABS = [
  { id: "overview", label: "Overview", icon: Settings },
  { id: "channels", label: "Channels", icon: Hash },
  { id: "roles", label: "Roles", icon: Shield },
  { id: "members", label: "Members", icon: Users },
  { id: "invites", label: "Invites", icon: Link2 },
  { id: "bans", label: "Bans", icon: Gavel },
  { id: "badges", label: "Badges", icon: Award },
  { id: "soundboard", label: "Soundboard", icon: AudioLines },
  { id: "bots", label: "Bots", icon: Bot },
  { id: "audit", label: "Audit Log", icon: ScrollText },
] as const;

/** the single server settings dialog, opened through `openServerSettings` */
export function ServerSettingsHost() {
  const selectedServerId = useSelectedServerId();
  const { selectServer } = selectionStore;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ServerSettingsTab>("overview");
  const [selection, setSelection] = useState<ChannelsTabSelection>(null);
  const [openBot, setOpenBot] = useState<OpenBotRequest | null>(null);

  const selectedServerIdRef = useRef(selectedServerId);
  selectedServerIdRef.current = selectedServerId;

  useEffect(() => {
    showSettings = (request) => {
      if (request.serverId && request.serverId !== selectedServerIdRef.current) selectServer(request.serverId);
      setTab(request.tab ?? "overview");
      setSelection(
        request.categoryId
          ? { kind: "category", id: request.categoryId }
          : request.channelId
            ? { kind: "channel", id: request.channelId }
            : null,
      );
      // the server it is for, so a tab still showing the previous server doesn't take it
      const serverId = request.serverId ?? selectedServerIdRef.current;
      setOpenBot(request.botUserId && serverId ? { serverId, userId: request.botUserId } : null);
      setOpen(true);
    };
    return () => {
      showSettings = null;
    };
  }, [selectServer]);

  return (
    <ServerSettingsDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setOpenBot(null);
      }}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        setOpenBot(null);
      }}
      selection={selection}
      onSelectionChange={setSelection}
      openBot={openBot}
      onOpenBotHandled={() => setOpenBot(null)}
    />
  );
}

interface ServerSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: ServerSettingsTab;
  onTabChange: (tab: ServerSettingsTab) => void;
  selection: ChannelsTabSelection;
  onSelectionChange: (selection: ChannelsTabSelection) => void;
  openBot: OpenBotRequest | null;
  onOpenBotHandled: () => void;
}

function ServerSettingsDialog({
  open,
  onOpenChange,
  tab,
  onTabChange,
  selection,
  onSelectionChange,
  openBot,
  onOpenBotHandled,
}: ServerSettingsDialogProps) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const currentUser = useCurrentUser();

  const canManageServer = hasServerPermission("manage_server");
  // the channels tab is also where a channel's access list and overrides live
  const canManageChannels =
    hasServerPermission("create_channels") ||
    hasServerPermission("update_channels") ||
    hasServerPermission("delete_channels") ||
    hasServerPermission("update_roles");
  // everyone may look at the roles; changing them is checked role by role
  const canSeeRoles =
    hasServerPermission("create_roles") ||
    hasServerPermission("update_roles") ||
    hasServerPermission("delete_roles") ||
    hasServerPermission("assign_roles");
  const canManageMembers = hasServerPermission("assign_roles") || hasServerPermission("manage_members");
  const canUseInvites = hasServerPermission("create_invites") || hasServerPermission("manage_invites");
  const canManageBans = hasServerPermission("ban_members");
  const canViewAudit = hasServerPermission("view_audit_log");
  const canManageBadges = hasServerPermission("manage_badges");
  const canManageSoundboard = hasServerPermission("manage_soundboard");

  const isTabDisabled = (tabId: ServerSettingsTab) => {
    if (tabId === "channels") return !canManageChannels;
    if (tabId === "roles") return !canSeeRoles;
    if (tabId === "members") return !canManageMembers;
    if (tabId === "invites") return !canUseInvites;
    if (tabId === "bans") return !canManageBans;
    if (tabId === "audit") return !canViewAudit;
    if (tabId === "badges") return !canManageBadges;
    if (tabId === "soundboard") return !canManageSoundboard;
    if (tabId === "bots") return !hasServerPermission("create_bots");
    return false;
  };

  if (!currentServer) return null;

  const remote = currentServer.instance ?? null;
  const tabs = TABS.filter((item) => !remote || !OWNER_ONLY_TABS.includes(item.id));
  // opened on a tab this member cannot use - their roles changed, say - or one this server keeps to its own instance
  const activeTab = isTabDisabled(tab) || !tabs.some((item) => item.id === tab) ? "overview" : tab;

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="max-w-4xl h-[80vh] p-0 gap-0 overflow-hidden flex sm:max-w-[1100px]">
        {/* Sidebar */}
        <div className="w-60 shrink-0 bg-foreground/5 border-r border-foreground/10 flex flex-col p-4">
          <GlassModalHeader className="mb-6 px-2">
            <GlassModalTitle className="text-xl">Server Settings</GlassModalTitle>
            <GlassModalDescription>{currentServer.name}</GlassModalDescription>
            {remote ? (
              <div className="mt-2 flex items-center">
                <FederationPill instance={remote} expanded focusable={false} />
                <InfoHint id="server-settings-remote">
                  This server is on {displayInstanceDomain(remote)}. What you change here is carried out there, as your
                  roles in it allow. Its badges are managed on {displayInstanceDomain(remote)} itself.
                </InfoHint>
              </div>
            ) : null}
          </GlassModalHeader>

          <nav className="space-y-1">
            {tabs.map((item) => (
              <button
                key={item.id}
                disabled={isTabDisabled(item.id)}
                onClick={() => onTabChange(item.id)}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
                  activeTab === item.id
                    ? "bg-foreground/20 text-foreground shadow-sm"
                    : "text-foreground/60 hover:text-foreground hover:bg-foreground/10",
                  isTabDisabled(item.id) &&
                    "opacity-40 cursor-not-allowed hover:bg-transparent hover:text-foreground/60",
                )}>
                <item.icon size={18} />
                {item.label}
              </button>
            ))}
          </nav>
        </div>

        {/* Content Area */}
        <div className="flex-1 min-w-0 overflow-y-auto p-8 custom-scrollbar">
          {/* wider where there is a side-by-side editor: a channel's access, a bot's profile and its preview */}
          <div className={cn("mx-auto", ["channels", "bots"].includes(activeTab) ? "max-w-4xl" : "max-w-2xl")}>
            <h2 className="text-2xl font-bold text-foreground mb-6">
              {TABS.find((item) => item.id === activeTab)?.label}
            </h2>

            {activeTab === "overview" && (
              <ServerOverview
                key={currentServer.id}
                server={currentServer}
                onSave={(updates) => serverActions.updateServer(currentServer.id, updates)}
                onUploadIcon={(file) => serverActions.uploadServerIcon(currentServer.id, file)}
                onUploadBanner={(file) => serverActions.uploadServerBanner(currentServer.id, file)}
                canManageServer={canManageServer}
                isOwner={currentServer.createdBy === currentUser?.id}
              />
            )}
            {activeTab === "channels" && <ServerChannelsTab selection={selection} onSelect={onSelectionChange} />}
            {activeTab === "roles" && <ServerRolesTab />}
            {activeTab === "members" && <ServerMembersTab />}
            {activeTab === "invites" && <ServerInvitesTab />}
            {activeTab === "bans" && <ServerBansTab />}
            {activeTab === "badges" && (
              <Suspense fallback={<p className="text-sm text-foreground/50">Loading badges…</p>}>
                <BadgeManager key={currentServer.id} scope={{ kind: "server", serverId: currentServer.id }} />
              </Suspense>
            )}
            {activeTab === "soundboard" && (
              <Suspense fallback={<p className="text-sm text-foreground/50">Loading sounds…</p>}>
                <SoundboardManager key={currentServer.id} serverId={currentServer.id} />
              </Suspense>
            )}
            {activeTab === "audit" && <AuditLogTab />}
            {open && activeTab === "bots" && (
              <ServerBotsTab key={currentServer.id} openBot={openBot} onOpenBotHandled={onOpenBotHandled} />
            )}
          </div>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}

function ServerOverview({
  server,
  onSave,
  onUploadIcon,
  onUploadBanner,
  canManageServer,
  isOwner,
}: {
  server: ServerRecord;
  onSave: (updates: {
    name: string;
    description: string | null;
    afkTimeoutSeconds: number;
    welcomeChannelId?: number | null;
    calendarsEnabled?: boolean;
  }) => Promise<void>;
  onUploadIcon: (file: File) => Promise<void>;
  onUploadBanner: (file: File) => Promise<void>;
  canManageServer: boolean;
  isOwner: boolean;
}) {
  const { loading: isLoadingServerData } = useServerLoad();
  const canChangePictures = canManageServer;
  const serverChannels = useServerChannels(server.id);
  const welcomeChannels = serverChannels.filter(
    (channel) => channel.serverId === server.id && channel.type === ChannelType.SERVER_TEXT,
  );
  const iconInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);
  const iconUrl = getAssetUrl(server.icon);
  const bannerUrl = getAssetUrl(server.banner);
  const initials = server.name.slice(0, 2).toUpperCase();

  // edited here and saved together; the inputs used to write straight to the
  // server on every keystroke, through a save that did nothing
  const [name, setName] = useState(server.name);
  const [description, setDescription] = useState(server.description ?? "");
  const [afkTimeoutSeconds, setAfkTimeoutSeconds] = useState(() => getServerAfkTimeout(server.config));
  const [welcomeChannelId, setWelcomeChannelId] = useState(() => getServerWelcomeChannelId(server.config));
  const [calendarsEnabled, setCalendarsEnabled] = useState(() => getServerCalendarsEnabled(server.config));
  const [isSaving, setIsSaving] = useState(false);
  const welcomeChannelUnavailable =
    welcomeChannelId !== null && !welcomeChannels.some((channel) => channel.id === welcomeChannelId);
  const welcomeChannelChanged = welcomeChannelId !== getServerWelcomeChannelId(server.config);
  const invalidWelcomeDraft = welcomeChannelChanged && welcomeChannelUnavailable;

  const isDirty =
    name.trim() !== server.name ||
    description.trim() !== (server.description ?? "") ||
    afkTimeoutSeconds !== getServerAfkTimeout(server.config) ||
    calendarsEnabled !== getServerCalendarsEnabled(server.config) ||
    welcomeChannelChanged;

  const reset = () => {
    setName(server.name);
    setDescription(server.description ?? "");
    setAfkTimeoutSeconds(getServerAfkTimeout(server.config));
    setWelcomeChannelId(getServerWelcomeChannelId(server.config));
    setCalendarsEnabled(getServerCalendarsEnabled(server.config));
  };

  const save = async () => {
    if (!canManageServer || isSaving || isLoadingServerData || invalidWelcomeDraft || !name.trim()) return;
    setIsSaving(true);
    try {
      await onSave({
        name: name.trim(),
        description: description.trim() || null,
        afkTimeoutSeconds,
        calendarsEnabled,
        ...(welcomeChannelChanged ? { welcomeChannelId } : {}),
      });
      toast.success("Server details saved");
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't save the server details."));
    } finally {
      setIsSaving(false);
    }
  };

  const upload = async (file: File | undefined, send: (file: File) => Promise<void>, what: string) => {
    if (!canChangePictures || !file) return;
    try {
      await send(file);
    } catch (error) {
      console.error(`Failed to upload ${what}:`, error);
      toast.error(toApiErrorResponse(error).message || `Couldn't upload the ${what}. Try again.`);
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex gap-8">
        {/* Icon Upload */}
        <div className="flex flex-col items-center gap-2">
          <div
            className={cn(
              "w-24 h-24 rounded-full flex items-center justify-center text-3xl font-bold text-foreground shadow-lg relative group overflow-hidden border-2 border-foreground/10 transition-colors bg-indigo-500",
              canChangePictures && "cursor-pointer hover:border-foreground/30",
            )}
            onClick={() => {
              if (canChangePictures) {
                iconInputRef.current?.click();
              }
            }}>
            {iconUrl ? <img src={iconUrl} alt={server.name} className="w-full h-full object-cover" /> : initials}
            {canChangePictures ? (
              <div className="absolute inset-0 bg-foreground/5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <ImageIcon size={24} className="text-foreground" />
              </div>
            ) : null}
          </div>
          <span className="text-xs text-foreground/50 uppercase tracking-wider font-semibold">Server Icon</span>
          <p className="text-[10px] text-foreground/30 max-w-[100px] text-center">Minimum Size: 512x512</p>
          <input
            type="file"
            ref={iconInputRef}
            className="hidden"
            accept="image/*"
            onChange={(event) => void upload(event.target.files?.[0], onUploadIcon, "icon")}
          />
        </div>

        {/* Details */}
        <div className="flex-1 space-y-4">
          <div className="space-y-2">
            <label htmlFor="server-name" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Server Name
            </label>
            <input
              id="server-name"
              value={name}
              maxLength={MAX_SERVER_NAME_LENGTH}
              disabled={!canManageServer}
              onChange={(event) => setName(event.target.value)}
              className="w-full bg-foreground/5 border border-foreground/10 rounded-md px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all disabled:opacity-60"
            />
          </div>
          <div className="space-y-2">
            <label
              htmlFor="server-description"
              className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Description
            </label>
            <textarea
              id="server-description"
              value={description}
              maxLength={MAX_SERVER_DESCRIPTION_LENGTH}
              disabled={!canManageServer}
              onChange={(event) => setDescription(event.target.value)}
              className="w-full bg-foreground/5 border border-foreground/10 rounded-md px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all min-h-[80px] disabled:opacity-60"
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center">
              <label
                htmlFor="server-welcome-channel"
                className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
                Welcome channel
              </label>
              <InfoHint id="server-welcome-description">
                Post a welcome message here when someone joins this server.
              </InfoHint>
            </div>
            <select
              id="server-welcome-channel"
              value={welcomeChannelUnavailable ? "unavailable" : (welcomeChannelId ?? "")}
              disabled={!canManageServer || isSaving || isLoadingServerData}
              onChange={(event) => setWelcomeChannelId(event.target.value ? Number(event.target.value) : null)}
              aria-describedby={
                welcomeChannelUnavailable && !isLoadingServerData
                  ? "server-welcome-description server-welcome-unavailable"
                  : "server-welcome-description"
              }
              className="w-full bg-background border border-foreground/10 rounded-md px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-60">
              <option value="">Disabled</option>
              {welcomeChannelUnavailable && (
                <option value="unavailable" disabled>
                  {isLoadingServerData ? "Loading channels..." : "Unavailable channel"}
                </option>
              )}
              {welcomeChannels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </select>
            {/* what is wrong stays in view; what the setting does is behind its icon */}
            {welcomeChannelUnavailable && !isLoadingServerData ? (
              <p id="server-welcome-unavailable" className="text-xs text-amber-400/90">
                The selected channel is unavailable. Choose another channel or select Disabled.
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center">
                <label htmlFor="server-calendar-enabled" className="text-sm font-medium">
                  Enable calendar and events
                </label>
                <InfoHint id="server-calendar-description">
                  Show this server's calendar above its channels. Assign event permissions in Roles. Turning this off
                  hides the calendar and pauses reminders; saved events are kept.
                </InfoHint>
              </div>
              <Switch
                id="server-calendar-enabled"
                checked={calendarsEnabled}
                disabled={!canManageServer || isSaving}
                onCheckedChange={setCalendarsEnabled}
                aria-describedby="server-calendar-description"
              />
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex items-center">
              <label
                htmlFor="server-afk-timeout"
                className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
                Voice AFK timer
              </label>
              <InfoHint id="server-afk-description">
                Show a crossed-out keyboard beside voice members after this long without keyboard, pointer or voice
                activity in Refract. Activity clears the icon. Members stay in their voice channel.
              </InfoHint>
            </div>
            <select
              id="server-afk-timeout"
              value={afkTimeoutSeconds}
              disabled={!canManageServer}
              onChange={(event) => setAfkTimeoutSeconds(Number(event.target.value))}
              aria-describedby="server-afk-description"
              className="w-full bg-background border border-foreground/10 rounded-md px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-60">
              {SERVER_AFK_TIMEOUTS.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds === 0 ? "Off" : seconds === 60 ? "1 minute" : `${seconds / 60} minutes`}
                </option>
              ))}
            </select>
          </div>
          {canManageServer && isDirty ? (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={reset} disabled={isSaving}>
                Reset
              </Button>
              <Button
                size="sm"
                onClick={() => void save()}
                disabled={isSaving || isLoadingServerData || invalidWelcomeDraft || !name.trim()}
                className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
                {isSaving ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="h-px bg-foreground/10" />

      {/* Banner */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider">Server Banner</h3>
          <p className="text-[10px] text-foreground/30">Recommended Size: 1920x1080 (16:9)</p>
        </div>
        <div className="aspect-video w-full rounded-xl overflow-hidden relative border border-foreground/10 group">
          {bannerUrl ? (
            <img src={bannerUrl} alt="Server Banner" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full bg-foreground/5 flex items-center justify-center text-foreground/30">
              No Banner Set
            </div>
          )}
          <div className="absolute inset-0 bg-foreground/5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              onClick={() => bannerInputRef.current?.click()}
              disabled={!canManageServer}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 px-4 py-2 rounded-lg transition-opacity font-medium text-sm flex items-center gap-2">
              <ImageIcon size={16} /> Change Banner
            </button>
          </div>
        </div>
        <input
          type="file"
          ref={bannerInputRef}
          className="hidden"
          accept="image/*"
          onChange={(event) => void upload(event.target.files?.[0], onUploadBanner, "banner")}
        />
      </div>

      {isOwner ? (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-foreground/10 bg-foreground/5 p-4">
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Crown size={14} className="text-yellow-400" /> Ownership
              <InfoHint className="ml-0">
                You own this server. Hand it to another member to keep it going without you; you keep the Admin role.
              </InfoHint>
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => openServerAction({ kind: "transfer", serverId: server.id })}>
            Transfer ownership
          </Button>
        </div>
      ) : null}

      {!canManageServer ? (
        <Alert className="bg-foreground/5 border-foreground/10 text-foreground/90">
          <Lock className="text-foreground/70" />
          <AlertTitle>Read Only</AlertTitle>
          <AlertDescription>
            You can view server settings but need the Manage Server permission to edit details or media.
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
