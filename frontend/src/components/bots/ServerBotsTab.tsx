import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Bot, ArrowLeft, Copy, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  BOT_ALLOWED_SERVER_PERMISSIONS,
  BOT_ALLOWED_CHANNEL_PERMISSIONS,
  BOT_CHANNEL_PERMISSION_KEYS,
  channelPermissionLabel,
  channelPermissions,
  displayInstanceDomain,
  parsePermissionMask,
  serverPermissions,
  type ICreateServerBot,
  type IServerBot,
  type IServerRole,
  type IServerBotLimits,
  type IServerBotPreview,
  type ServerBotStatus,
  USERNAME_PATTERN,
  usernameFromName,
} from "@refract-chat/sdk";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useRoleAuthority } from "../../hooks/useRoleAuthority";
import { useServerRoles } from "../../hooks/useServers";
import { useUserLookup } from "../../hooks/useUsers";
import { copyToClipboard } from "../../lib/clipboard";
import { describeRoleError, roleMasks } from "../../lib/roles";
import { Button } from "../ui/button";
import { HoldToConfirmButton } from "../HoldToConfirmButton";
import { getAssetUrl } from "../../lib/media";
import { forgetManagedBots } from "../../lib/managedBots";
import { instanceWebUrl } from "../../lib/federationInstances";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

// loaded only when a bot's profile is opened: it brings the whole profile editor
const ProfileSettings = lazy(() =>
  import("../settings/ProfileSettings").then((module) => ({ default: module.ProfileSettings })),
);

const fieldClass = "w-full rounded-md border border-foreground/15 bg-foreground/5 px-3 py-2 text-sm";
const formatTime = (value: number | null) => (value == null ? "Never" : new Date(value).toLocaleString());
const STATUS_LABELS: Record<ServerBotStatus, string> = {
  active: "Active",
  disabled: "Disabled",
  suspended: "Suspended",
  expired: "Token expired",
  missing_token: "Needs token",
};
const AVATAR_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.avif";

/** A bot to open the tab at, such as one chosen from its right-click menu. */
export interface OpenBotRequest {
  serverId: number;
  userId: number;
}

/** Mounted only while the Bots settings tab is open, keyed by server. Secrets never enter shared state. */
export function ServerBotsTab({
  openBot,
  onOpenBotHandled,
}: {
  /** opens that bot's editor once the list has loaded */
  openBot?: OpenBotRequest | null;
  onOpenBotHandled?: () => void;
} = {}) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const roles = useServerRoles(currentServer?.id);
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const [bots, setBots] = useState<IServerBot[] | null>(null);
  const [limits, setLimits] = useState<IServerBotLimits | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [editing, setEditing] = useState<IServerBot | "new" | null>(null);
  const [styling, setStyling] = useState<IServerBot | null>(null);
  const [issued, setIssued] = useState<{ name: string; token: string; expiresAt: number | null } | null>(null);
  const [confirmation, setConfirmation] = useState<{ kind: "rotate" | "remove"; bot: IServerBot } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(false);
  const serverId = currentServer!.id;
  // a server on another instance keeps its bots there: this one only passes on what is asked
  const remote = currentServer?.instance ?? null;
  const manageAll = currentServer?.createdBy === currentUser?.id || hasServerPermission("server_admin");

  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    api.bots
      .list(serverId)
      .then(({ bots, limits }) => {
        if (!cancelled) {
          setBots(bots);
          setLimits(limits);
        }
      })
      .catch((error) => {
        if (!cancelled) setError(describeRoleError(error, "Couldn't load bots."));
      });
    return () => {
      cancelled = true;
      alive.current = false;
    };
  }, [serverId, refreshVersion]);

  // asked for one bot: its editor, once the list shows it is one this person manages
  useEffect(() => {
    if (!openBot || openBot.serverId !== serverId || bots === null) return;
    const bot = bots.find((entry) => entry.userId === openBot.userId);
    if (bot) setEditing(bot);
    else setError("That bot isn't one you manage, or it has been removed.");
    onOpenBotHandled?.();
  }, [openBot, serverId, bots, onOpenBotHandled]);

  const atLimit = !limits || limits.server.used >= limits.server.max || limits.creator.used >= limits.creator.max;

  const save = async (input: ICreateServerBot, avatar: File | null) => {
    setBusy(true);
    setError(null);
    try {
      if (editing === "new") {
        const { bot: created, token } = await api.bots.create(serverId, input);
        forgetManagedBots(serverId);
        if (!alive.current) return;
        let bot = created;
        if (avatar) {
          try {
            bot = (await api.bots.uploadAvatar(serverId, bot.id, avatar, avatar.name)).bot;
          } catch {
            if (alive.current)
              toast.error(
                "Bot created, but its avatar could not be uploaded. Copy your token, then retry from the bot card.",
              );
          }
        }
        if (!alive.current) return;
        setBots((previous) => [...(previous ?? []), bot]);
        setLimits(
          (previous) =>
            previous && {
              server: { ...previous.server, used: previous.server.used + 1 },
              creator: { ...previous.creator, used: previous.creator.used + 1 },
            },
        );
        setIssued({ name: bot.name, token, expiresAt: bot.expiresAt });
      } else if (editing) {
        const { bot } = await api.bots.update(serverId, editing.id, input);
        if (!alive.current) return;
        setBots((previous) => previous!.map((entry) => (entry.id === bot.id ? bot : entry)));
        toast.success(
          bot.enabled && bot.expiresAt === null
            ? "Bot access updated. Regenerate a token to connect it."
            : "Bot access updated",
        );
      }
      setEditing(null);
    } catch (error) {
      if (alive.current) setError(describeRoleError(error, "Couldn't save the bot."));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const changeAvatar = async (bot: IServerBot, file: File | null) => {
    setBusy(true);
    setError(null);
    try {
      const result = file
        ? await api.bots.uploadAvatar(serverId, bot.id, file, file.name)
        : await api.bots.removeAvatar(serverId, bot.id);
      if (alive.current) setBots((previous) => previous!.map((entry) => (entry.id === bot.id ? result.bot : entry)));
    } catch (error) {
      if (alive.current) setError(describeRoleError(error, "Couldn't update the bot avatar."));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const toggle = async (bot: IServerBot) => {
    setBusy(true);
    setError(null);
    try {
      const response = await api.bots.update(serverId, bot.id, { enabled: !bot.enabled });
      if (!alive.current) return;
      setBots((previous) => previous!.map((entry) => (entry.id === bot.id ? response.bot : entry)));
      toast.success(bot.enabled ? "Bot disabled and token revoked" : "Bot enabled. Regenerate a token to connect it.");
    } catch (error) {
      if (alive.current) setError(describeRoleError(error, "Couldn't change the bot's status."));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const confirm = async () => {
    if (!confirmation || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { bot, kind } = confirmation;
      if (kind === "rotate") {
        const response = await api.bots.rotateToken(serverId, bot.id);
        if (!alive.current) return;
        setBots((previous) => previous!.map((entry) => (entry.id === bot.id ? response.bot : entry)));
        setIssued({ name: response.bot.name, token: response.token, expiresAt: response.bot.expiresAt });
      } else {
        await api.bots.remove(serverId, bot.id);
        forgetManagedBots(serverId);
        if (!alive.current) return;
        setBots((previous) => previous!.filter((entry) => entry.id !== bot.id));
        setLimits(
          (previous) =>
            previous && {
              server: { ...previous.server, used: Math.max(0, previous.server.used - 1) },
              creator: {
                ...previous.creator,
                used: Math.max(0, previous.creator.used - (bot.createdBy === currentUser?.id ? 1 : 0)),
              },
            },
        );
      }
      setConfirmation(null);
    } catch (error) {
      if (alive.current) setError(describeRoleError(error, "Couldn't complete that action."));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (issued)
    return (
      <div className="space-y-4">
        <h3 className="text-lg font-semibold">Token for {issued.name}</h3>
        <p className="text-sm text-foreground/70">
          Copy this token now. It is shown once and disappears when you leave this screen. Store it in your bot's secret
          manager.
        </p>
        <textarea
          aria-label="New bot token"
          readOnly
          value={issued.token}
          autoComplete="off"
          spellCheck={false}
          className={`${fieldClass} h-28 font-mono break-all`}
        />
        <p className="text-xs text-foreground/60">
          Expires {formatTime(issued.expiresAt)}. Use it with the SDK's setToken method to connect to this server.
        </p>
        {remote && (
          <p role="note" className="text-sm text-amber-400">
            This bot lives on {displayInstanceDomain(remote)}, where this server is. Connect it to{" "}
            <span className="font-mono">{instanceWebUrl(remote)}</span>, not to this instance: its token works only
            there.
          </p>
        )}
        <div className="flex gap-2">
          <Button onClick={() => void copyToClipboard(issued.token, "Bot token")}>
            <Copy size={14} /> Copy token
          </Button>
          <Button variant="outline" onClick={() => setIssued(null)}>
            Done
          </Button>
        </div>
      </div>
    );

  if (styling)
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setStyling(null)} aria-label="Back to bots">
            <ArrowLeft size={16} />
          </Button>
          <h3 className="text-lg font-semibold">{styling.name}'s profile</h3>
        </div>
        <Suspense fallback={<p className="text-sm text-foreground/50">Loading the profile editor…</p>}>
          <ProfileSettings
            bot={styling}
            onBotSaved={(bot) => setBots((previous) => previous!.map((entry) => (entry.id === bot.id ? bot : entry)))}
          />
        </Suspense>
      </div>
    );

  if (editing)
    return (
      <BotEditor
        key={editing === "new" ? "new" : editing.id}
        bot={editing === "new" ? undefined : editing}
        roles={roles}
        serverId={serverId}
        instance={remote}
        busy={busy}
        error={error}
        onSave={save}
        onClose={() => {
          setEditing(null);
          setError(null);
        }}
      />
    );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center">
          <h3 className="text-sm font-medium text-foreground">Bots</h3>
          <InfoHint>
            Bots have their own identity and can only access this server.{" "}
            {manageAll ? "You can manage every bot here." : "You can create bots and manage the ones you created."}
          </InfoHint>
        </div>
        <Button
          size="sm"
          disabled={busy || bots === null || atLimit}
          onClick={() => {
            setError(null);
            setEditing("new");
          }}>
          <Plus size={14} /> Create bot
        </Button>
      </div>
      {limits && (
        <p className="text-xs text-foreground/60">
          Server bots: {limits.server.used}/{limits.server.max}. Your bots: {limits.creator.used}/{limits.creator.max}.
          {atLimit ? " Remove a bot before creating another." : ""}
        </p>
      )}
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setError(null);
          setRefreshVersion((version) => version + 1);
        }}>
        Refresh bot status
      </Button>
      <p className="text-xs text-foreground/50">
        Access is suspended if the person who approved it loses authority. A server administrator can review access and
        regenerate the token to approve it again.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {confirmation ? (
        <div
          role="alertdialog"
          aria-label={confirmation.kind === "rotate" ? "Regenerate bot token" : "Remove bot"}
          className={`space-y-3 rounded-lg border p-4 ${confirmation.kind === "remove" ? "border-red-500/40" : "border-amber-500/40"}`}>
          <p className="text-sm">
            {confirmation.kind === "rotate"
              ? `Regenerate the token for ${confirmation.bot.name}? The previous token stops working immediately.`
              : `Remove ${confirmation.bot.name}? Its access and token will be revoked. Its message history remains.`}
          </p>
          <div className="flex gap-2">
            {confirmation.kind === "remove" ? (
              <HoldToConfirmButton key={confirmation.bot.id} disabled={busy} onConfirm={() => void confirm()}>
                {busy ? "Removing…" : "Hold to remove bot"}
              </HoldToConfirmButton>
            ) : (
              <Button disabled={busy} onClick={() => void confirm()}>
                {busy ? "Working…" : "Regenerate token"}
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {bots === null ? (
        <p className="text-sm text-foreground/50">{error ? "Bots are unavailable." : "Loading bots…"}</p>
      ) : bots.length === 0 ? (
        <p className="py-8 text-center text-foreground/50">No bots yet.</p>
      ) : (
        bots.map((bot) => {
          const canManage = manageAll || bot.createdBy === currentUser?.id;
          return (
            <article key={bot.id} className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-4">
              <div className="flex items-center gap-2">
                {bot.icon ? (
                  <img
                    src={getAssetUrl(bot.icon) ?? undefined}
                    alt=""
                    className="h-10 w-10 rounded-full object-cover"
                  />
                ) : (
                  <Bot size={18} />
                )}
                <h3 className="font-semibold">{bot.name}</h3>
                <span className="text-xs text-foreground/60">@{bot.username}</span>
                <span className="text-xs text-foreground/50">{STATUS_LABELS[bot.status]}</span>
              </div>
              {bot.statusReason && <p className="text-sm text-amber-400">{bot.statusReason}</p>}
              {bot.description && <p className="text-sm text-foreground/70">{bot.description}</p>}
              <p className="text-xs text-foreground/60">
                Roles:{" "}
                {bot.roleIds.map((id) => roles.find((role) => role.id === id)?.name ?? "Removed role").join(", ") ||
                  "None"}
              </p>
              <dl className="grid grid-cols-2 gap-2 text-xs text-foreground/50">
                <div>
                  <dt>Access approved by</dt>
                  <dd>
                    {bot.authorizedBy === currentUser?.id
                      ? "You"
                      : (bot.authorizedByName ?? `Member ${bot.authorizedBy}`)}
                  </dd>
                </div>
                <div>
                  <dt>Created by</dt>
                  <dd>
                    {bot.createdBy === currentUser?.id
                      ? "You"
                      : (getUser(bot.createdBy)?.username ?? `Member ${bot.createdBy}`)}
                  </dd>
                </div>
                <div>
                  <dt>Last used</dt>
                  <dd>{formatTime(bot.lastUsedAt)}</dd>
                </div>
                <div>
                  <dt>Token expires</dt>
                  <dd>{bot.expiresAt == null ? "No active token" : formatTime(bot.expiresAt)}</dd>
                </div>
              </dl>
              {bot.enabled && bot.expiresAt === null && (
                <p role="status" className="text-sm text-amber-400">
                  No active token. Regenerate a token to connect this bot.
                </p>
              )}
              {canManage && (
                <div className="flex flex-wrap gap-2">
                  <AvatarUploadButton
                    label={bot.icon ? "Update avatar" : "Upload avatar"}
                    inputLabel={`Upload avatar for ${bot.name}`}
                    disabled={busy || !!confirmation}
                    onChange={(file) => void changeAvatar(bot, file)}
                  />
                  {bot.icon && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !!confirmation}
                      onClick={() => void changeAvatar(bot, null)}>
                      Remove avatar
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!confirmation}
                    onClick={() => {
                      setError(null);
                      setEditing(bot);
                    }}>
                    Edit access
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!confirmation}
                    onClick={() => {
                      setError(null);
                      setStyling(bot);
                    }}>
                    Edit profile
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!confirmation}
                    onClick={() => void toggle(bot)}>
                    {bot.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || !!confirmation || !bot.enabled}
                    onClick={() => setConfirmation({ kind: "rotate", bot })}>
                    <RefreshCw size={12} /> Regenerate token
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy || !!confirmation}
                    onClick={() => setConfirmation({ kind: "remove", bot })}>
                    Remove
                  </Button>
                </div>
              )}
            </article>
          );
        })
      )}
    </div>
  );
}

const STEPS = ["Identity", "Roles", "Privileges", "Review"];

function BotEditor({
  bot,
  roles,
  serverId,
  instance,
  busy,
  error,
  onSave,
  onClose,
}: {
  bot?: IServerBot;
  roles: readonly IServerRole[];
  serverId: number;
  /** the instance the server is on, when it isn't this one: the bot's account, and so its handle, is there */
  instance: string | null;
  busy: boolean;
  error: string | null;
  onSave: (input: ICreateServerBot, avatar: File | null) => Promise<void>;
  onClose: () => void;
}) {
  const authority = useRoleAuthority();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(bot?.name ?? "");
  // a new bot's handle follows its name until one is typed; an existing bot keeps its own
  const [typedHandle, setTypedHandle] = useState<string | null>(bot ? bot.username : null);
  const handle = typedHandle === null ? usernameFromName(name) : typedHandle.trim();
  const handleUnchanged = !!bot && handle === bot.username;
  const handleValid = USERNAME_PATTERN.test(handle);
  const [checked, setChecked] = useState<{ handle: string; result: "available" | "taken" | "unknown" } | null>(null);
  useEffect(() => {
    if (!handleValid || handleUnchanged) return;
    let cancelled = false;
    // after a pause in typing; saving checks again, so a failed check doesn't block
    const timer = window.setTimeout(() => {
      api.bots.checkUsername(serverId, handle, bot?.id).then(
        ({ available }) => !cancelled && setChecked({ handle, result: available ? "available" : "taken" }),
        () => !cancelled && setChecked({ handle, result: "unknown" }),
      );
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [serverId, bot?.id, handle, handleValid, handleUnchanged]);
  const handleState = handleUnchanged
    ? "current"
    : !handleValid
      ? "invalid"
      : checked?.handle === handle
        ? checked.result
        : "checking";
  const [description, setDescription] = useState(bot?.description ?? "");
  const [avatar, setAvatar] = useState<File | null>(null);
  const [roleIds, setRoleIds] = useState<number[]>(bot?.roleIds ?? []);
  const [serverMask, setServerMask] = useState(parsePermissionMask(bot?.serverPermissionMask));
  const [channelMask, setChannelMask] = useState(
    bot ? parsePermissionMask(bot.channelPermissionMask) : channelPermissions.view_channel,
  );
  const assignable = roles.filter((role) => {
    const masks = roleMasks(role);
    return (
      role.systemKey !== "admin" &&
      !(masks.server & serverPermissions.server_admin) &&
      authority.canManageRole(role) &&
      (masks.server & ~authority.grantableServerMask) === 0n &&
      (masks.channel & ~authority.grantableChannelMask) === 0n
    );
  });
  const selected = roles.filter((role) => roleIds.includes(role.id));
  const allowedServer =
    selected.reduce((mask, role) => mask | roleMasks(role).server, 0n) &
    authority.grantableServerMask &
    BOT_ALLOWED_SERVER_PERMISSIONS;
  // A channel override may grant a capability absent from role defaults. Keep
  // explicit ceilings intact; the backend evaluates actual access per channel.
  const allowedChannel = authority.grantableChannelMask & BOT_ALLOWED_CHANNEL_PERMISSIONS;
  const effectiveServer = serverMask & allowedServer;
  const selectedChannelCap = channelMask & allowedChannel;
  const defaultChannelAccess = selectedChannelCap & selected.reduce((mask, role) => mask | roleMasks(role).channel, 0n);
  const validRoles =
    roleIds.length > 0 && roleIds.length <= 100 && roleIds.every((id) => assignable.some((role) => role.id === id));
  const validName = name.trim().length > 0 && name.trim().length <= 32 && description.length <= 500;
  const validHandle = ["current", "available", "unknown"].includes(handleState);
  const allowedNext = step === 0 ? validName && validHandle : step === 1 ? validRoles : true;
  const previewInput = JSON.stringify({
    roleIds,
    serverPermissionMask: effectiveServer.toString(16),
    channelPermissionMask: selectedChannelCap.toString(16),
  });
  const [preview, setPreview] = useState<{ key: string; result?: IServerBotPreview; error?: string } | null>(null);
  const [previewRetry, setPreviewRetry] = useState(0);
  useEffect(() => {
    if (step !== 3 || !validRoles) return;
    let cancelled = false;
    setPreview(null);
    api.bots
      .preview(serverId, JSON.parse(previewInput))
      .then(({ preview }) => {
        if (!cancelled) setPreview({ key: previewInput, result: preview });
      })
      .catch((error) => {
        if (!cancelled)
          setPreview({ key: previewInput, error: describeRoleError(error, "Couldn't preview bot access.") });
      });
    return () => {
      cancelled = true;
    };
  }, [step, validRoles, previewInput, serverId, previewRetry]);
  const reviewed = preview?.key === previewInput ? preview : null;
  const submit = () =>
    reviewed?.result &&
    onSave(
      {
        name: name.trim(),
        ...(handleUnchanged ? {} : { username: handle }),
        description: description.trim() || null,
        roleIds,
        serverPermissionMask: effectiveServer.toString(16),
        channelPermissionMask: selectedChannelCap.toString(16),
      },
      avatar,
    );

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose} aria-label="Back to bots">
          <ArrowLeft size={16} />
        </Button>
        <h3 className="text-lg font-semibold">{bot ? `Edit ${bot.name}` : "Create bot"}</h3>
      </div>
      <ol aria-label="Bot setup steps" className="flex gap-3 text-xs">
        {STEPS.map((label, index) => (
          <li
            key={label}
            aria-current={step === index ? "step" : undefined}
            className={step === index ? "font-semibold" : "text-foreground/40"}>
            {index + 1}. {label}
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      {step === 0 && (
        <div className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>Bot name</span>
            <input
              className={fieldClass}
              value={name}
              maxLength={32}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
            />
          </label>
          <div className="space-y-1 text-sm">
            <label className="block space-y-1">
              <span>Handle</span>
              <span className="flex items-center gap-1">
                <span aria-hidden className="text-foreground/50">
                  @
                </span>
                <input
                  className={fieldClass}
                  value={typedHandle ?? handle}
                  maxLength={32}
                  onChange={(event) => setTypedHandle(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={handleState === "invalid" || handleState === "taken"}
                  aria-describedby="bot-handle-status"
                />
              </span>
            </label>
            <p
              id="bot-handle-status"
              aria-live="polite"
              className={
                handleState === "available"
                  ? "text-xs text-green-500"
                  : handleState === "taken" || (handleState === "invalid" && handle)
                    ? "text-xs text-red-400"
                    : handleState === "unknown"
                      ? "text-xs text-amber-400"
                      : "text-xs text-foreground/50"
              }>
              {handleState === "current"
                ? `The bot's current handle. Handles are unique on ${instance ? displayInstanceDomain(instance) : "this instance"}.`
                : handleState === "invalid"
                  ? handle
                    ? "Use up to 32 letters, numbers, underscores, dots and dashes."
                    : "Choose a handle: letters, numbers, underscores, dots and dashes."
                  : handleState === "checking"
                    ? `Checking @${handle}…`
                    : handleState === "available"
                      ? `@${handle} is available`
                      : handleState === "taken"
                        ? `@${handle} is already taken`
                        : "Couldn't check this handle. It is checked again when you save."}
            </p>
          </div>
          {!bot && <AvatarPicker file={avatar} onChange={setAvatar} />}
          <label className="block space-y-1 text-sm">
            <span>Description (optional)</span>
            <textarea
              className={fieldClass}
              value={description}
              maxLength={500}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
        </div>
      )}
      {step === 1 && (
        <div className="space-y-3">
          <p className="text-sm text-foreground/60">
            Choose roles below your own. Owner and administrator roles cannot be assigned to bots.
          </p>
          {assignable.length === 0 && (
            <p className="text-sm">
              No roles are available within your authority. Ask a server owner to create a suitable role.
            </p>
          )}
          {roles
            .filter((role) => assignable.includes(role) || roleIds.includes(role.id))
            .map((role) => (
              <label key={role.id} className="flex items-center gap-3 rounded border border-foreground/10 p-3 text-sm">
                <input
                  type="checkbox"
                  checked={roleIds.includes(role.id)}
                  disabled={!assignable.includes(role) && !roleIds.includes(role.id)}
                  onChange={(event) =>
                    setRoleIds(event.target.checked ? [...roleIds, role.id] : roleIds.filter((id) => id !== role.id))
                  }
                />
                {role.name}
                {!assignable.includes(role) && (
                  <span className="text-xs text-amber-400">Outside your authority — remove to continue</span>
                )}
              </label>
            ))}
          {roleIds.some((id) => !roles.some((role) => role.id === id)) && (
            <Button
              variant="outline"
              onClick={() => setRoleIds(roleIds.filter((id) => roles.some((role) => role.id === id)))}>
              Clear removed roles
            </Button>
          )}
        </div>
      )}
      {step === 2 && (
        <div className="space-y-3">
          <p className="text-sm text-foreground/60">
            Roles provide access; these privileges limit it further. Channel rules may grant these privileges; limits do
            not grant access. Private-channel access and channel overrides still apply.
          </p>
          <label className="flex items-center gap-3 rounded border border-foreground/10 p-3 text-sm">
            <input
              type="checkbox"
              disabled={!allowedServer}
              checked={!!effectiveServer}
              onChange={(event) => setServerMask(event.target.checked ? BOT_ALLOWED_SERVER_PERMISSIONS : 0n)}
            />
            View audit log
          </label>
          {BOT_CHANNEL_PERMISSION_KEYS.map((key) => {
            const bit = channelPermissions[key];
            const info = channelPermissionLabel(key);
            return (
              <label key={key} className="flex items-start gap-3 rounded border border-foreground/10 p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  disabled={!(allowedChannel & bit)}
                  checked={!!(selectedChannelCap & bit)}
                  onChange={(event) => setChannelMask(event.target.checked ? channelMask | bit : channelMask & ~bit)}
                />
                <span className="flex items-center">
                  {info.label}
                  <InfoHint label={`About ${info.label}`}>{info.description}</InfoHint>
                </span>
              </label>
            );
          })}
          <p className="text-xs text-foreground/50">
            File uploads and voice actions also need permission in the chosen channel. Tokens expire after 90 days.
          </p>
        </div>
      )}
      {step === 3 && (
        <div className="space-y-3 rounded-lg border border-foreground/10 p-4 text-sm">
          <h4 className="font-semibold">{name.trim()}</h4>
          <p className="text-foreground/60">@{handle}</p>
          {description && <p>{description}</p>}
          <p>Roles: {selected.map((role) => role.name).join(", ")}</p>
          <p>Server access: {effectiveServer ? "View audit log" : "No privileged server actions"}</p>
          <p>
            Channel privilege limits:{" "}
            {BOT_CHANNEL_PERMISSION_KEYS.filter((key) => selectedChannelCap & channelPermissions[key])
              .map((key) => channelPermissionLabel(key).label)
              .join(", ") || "None"}
          </p>
          <p>
            Default channel access:{" "}
            {BOT_CHANNEL_PERMISSION_KEYS.filter((key) => defaultChannelAccess & channelPermissions[key])
              .map((key) => channelPermissionLabel(key).label)
              .join(", ") || "None"}
          </p>
          <p className="text-foreground/60">
            Effective access is the intersection of current roles, channel rules and these limits. Role changes can
            reduce access; these limits remain a ceiling.
          </p>
          <div className="space-y-2" aria-label="Effective channel access">
            <h4 className="font-semibold">Current access by channel</h4>
            {!reviewed && <p role="status">Checking current channel rules…</p>}
            {reviewed?.error && (
              <>
                <p role="alert" className="text-red-400">
                  {reviewed.error}
                </p>
                <Button variant="outline" onClick={() => setPreviewRetry((version) => version + 1)}>
                  Retry access preview
                </Button>
              </>
            )}
            {reviewed?.result && (
              <>
                <p>
                  Effective server privileges:{" "}
                  {parsePermissionMask(reviewed.result.serverPermissionMask) ? "View audit log" : "None"}
                </p>
                {reviewed.result.channels.length === 0 ? (
                  <p>No channels are available to preview.</p>
                ) : (
                  reviewed.result.channels.map((channel) => {
                    const mask = parsePermissionMask(channel.permissions);
                    return (
                      <div key={channel.id} className="rounded border border-foreground/10 p-2">
                        <span className="font-medium">{channel.name ?? `Channel ${channel.id}`}</span>
                        <span className="ml-2 text-xs text-foreground/50">
                          {channel.type === "SERVER_VOICE" ? "Voice" : "Text"}
                        </span>
                        <p className="text-xs text-foreground/60">
                          {mask & channelPermissions.view_channel
                            ? BOT_CHANNEL_PERMISSION_KEYS.filter((key) => mask & channelPermissions[key])
                                .map((key) => channelPermissionLabel(key).label)
                                .join(", ")
                            : "No access"}
                        </p>
                      </div>
                    );
                  })
                )}
                <p className="text-xs text-foreground/50">
                  Only channels visible to you are listed. Access is checked again when saving and whenever the bot
                  acts.
                </p>
              </>
            )}
          </div>
          {!bot && (
            <p className="text-foreground/60">One token will be issued for this server. It will be shown once.</p>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        {step > 0 && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setPreview(null);
              setStep(step - 1);
            }}>
            Back
          </Button>
        )}
        {step < 3 ? (
          <Button
            disabled={!allowedNext || busy}
            onClick={() => {
              setPreview(null);
              setStep(step + 1);
            }}>
            Next
          </Button>
        ) : (
          <Button disabled={busy || !validName || !validRoles || !reviewed?.result} onClick={() => void submit()}>
            {busy ? "Saving…" : bot ? "Save access" : "Create bot and token"}
          </Button>
        )}
      </div>
    </div>
  );
}

function AvatarUploadButton({
  label,
  inputLabel,
  disabled,
  onChange,
}: {
  label: string;
  inputLabel: string;
  disabled?: boolean;
  onChange: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={inputLabel}
        accept={AVATAR_ACCEPT}
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onChange(file);
        }}
      />
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </Button>
    </>
  );
}

function AvatarPicker({ file, onChange }: { file: File | null; onChange: (file: File | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return (
    <div className="space-y-2 text-sm">
      <p>Avatar (optional)</p>
      <AvatarUploadButton
        label={file ? "Change avatar" : "Choose avatar"}
        inputLabel="Avatar (optional)"
        onChange={onChange}
      />
      <p className="text-xs text-foreground/50">
        PNG, JPEG, GIF, WebP or AVIF. The server checks image content and upload limits.
      </p>
      {url && (
        <div className="flex items-center gap-2">
          <img src={url} alt="Bot avatar preview" className="h-14 w-14 rounded-full object-cover" />
          <Button variant="ghost" onClick={() => onChange(null)}>
            Clear avatar
          </Button>
        </div>
      )}
    </div>
  );
}
