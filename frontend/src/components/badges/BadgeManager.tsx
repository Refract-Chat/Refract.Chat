import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ImagePlus, Loader2, Pencil, Plus, Sparkles, Trash2, Users, X } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  MAX_BADGE_DESCRIPTION_LENGTH,
  MAX_BADGE_NAME_LENGTH,
  MAX_BADGE_REASON_LENGTH,
  MAX_BADGE_ICON_BYTES,
  MediaType,
  SocketEventType,
  describeBadgeRule,
  toApiErrorResponse,
  type IBadge,
  type IBadgeHolder,
  type IBadgeInput,
  type IMedia,
  type IUserSimple,
} from "@refract-chat/sdk";

import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useServerMemberList } from "../../hooks/useServers";
import { useUserLookup } from "../../hooks/useUsers";
import { useSocket } from "../../contexts/SocketContext";
import { uploadMediaFile } from "../../lib/media";
import { ConfirmDialog } from "../ConfirmDialog";
import { ImageCropDialog, type ImageCropResult } from "../ImageCropDialog";
import { UserAvatar } from "../UserAvatar";
import { UserSearchInput } from "../UserSearchInput";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { BadgeTile } from "./BadgeIcon";
import { BadgeRuleEditor } from "./BadgeRuleEditor";
import { InfoHint } from "../ui/info-hint";

export type BadgeScope = { kind: "server"; serverId: number } | { kind: "instance" };

const message = (error: unknown, fallback: string) => toApiErrorResponse(error).message || fallback;

const listBadges = (scope: BadgeScope) =>
  scope.kind === "server" ? api.badges.listServerBadges(scope.serverId) : api.badges.listInstanceBadges();

const createBadge = (scope: BadgeScope, input: IBadgeInput & { name: string }) =>
  scope.kind === "server" ? api.badges.createServerBadge(scope.serverId, input) : api.badges.createInstanceBadge(input);

/**
 * Making badges and handing them out, for a server (members with
 * manage_badges) or the whole instance (instance admins). The same screen
 * serves both; only where badges live, and who can receive them, differs.
 */
export function BadgeManager({ scope }: { scope: BadgeScope }) {
  const { socket } = useSocket();
  const [badges, setBadges] = useState<IBadge[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<IBadge | "new" | null>(null);
  const [holdersOf, setHoldersOf] = useState<IBadge | null>(null);
  const [deleting, setDeleting] = useState<IBadge | null>(null);
  // the auto-assign rule being built; startOn when opened by switching auto-assign on
  const [ruleFor, setRuleFor] = useState<{ badge: IBadge; startOn: boolean } | null>(null);
  const scopeServerId = scope.kind === "server" ? scope.serverId : 0;

  const load = useCallback(() => {
    listBadges(scope).then(
      ({ badges }) => {
        setBadges(badges);
        setError(null);
        setHoldersOf((current) => (current ? (badges.find((badge) => badge.id === current.id) ?? null) : null));
      },
      (loadError) => setError(message(loadError, "Badges could not be loaded.")),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope.kind, scopeServerId]);

  useEffect(load, [load]);

  // someone else changed a badge here
  useEffect(
    () =>
      socket.on(SocketEventType.BADGE_UPDATED, (data: { serverId?: number }) => {
        if (data?.serverId === scopeServerId) load();
      }),
    [socket, load, scopeServerId],
  );

  const remove = async (badge: IBadge) => {
    try {
      await api.badges.deleteBadge(badge.id);
      toast.success(`Deleted ${badge.name}`);
      if (holdersOf?.id === badge.id) setHoldersOf(null);
      load();
    } catch (deleteError) {
      toast.error(message(deleteError, "That badge could not be deleted."));
    }
  };

  /** auto-assign on or off; switching on a badge with no rule opens the builder instead */
  const toggleAuto = async (badge: IBadge, on: boolean) => {
    if (on && !badge.autoRule) {
      setRuleFor({ badge, startOn: true });
      return;
    }
    setBadges((current) => current?.map((item) => (item.id === badge.id ? { ...item, autoAssign: on } : item)) ?? null);
    try {
      await api.badges.updateBadge(badge.id, { autoAssign: on });
      toast.success(on ? `${badge.name} is now given automatically` : `${badge.name} is no longer given automatically`);
    } catch (toggleError) {
      toast.error(message(toggleError, "Auto-assign could not be changed."));
    }
    load();
  };

  if (ruleFor) {
    return (
      <BadgeRuleEditor
        badge={ruleFor.badge}
        startOn={ruleFor.startOn}
        onDone={() => {
          setRuleFor(null);
          load();
        }}
      />
    );
  }

  if (holdersOf) {
    return <BadgeHolders badge={holdersOf} scope={scope} onBack={() => setHoldersOf(null)} onChanged={load} />;
  }

  if (editing) {
    return (
      <BadgeForm
        scope={scope}
        badge={editing === "new" ? null : editing}
        onDone={() => {
          setEditing(null);
          load();
        }}
      />
    );
  }

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center">
          <h3 className="text-sm font-medium text-foreground">
            {scope.kind === "server" ? "Server badges" : "Instance badges"}
          </h3>
          <InfoHint>
            {scope.kind === "server"
              ? "Badges show on members' profiles, to people in this server. Give them for events, contests or helping out."
              : "Instance badges show on profiles everywhere. Give them for easter eggs, competitions and events."}
          </InfoHint>
        </div>
        <button
          type="button"
          onClick={() => setEditing("new")}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--button-bg)] px-3 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90">
          <Plus size={16} /> New badge
        </button>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {!badges && !error && <p className="text-sm text-foreground/50">Loading badges…</p>}
      {badges?.length === 0 && (
        <div className="rounded-lg border border-foreground/10 bg-foreground/5 p-8 text-center text-sm text-foreground/60">
          No badges yet.
        </div>
      )}

      <ul className="space-y-2">
        {badges?.map((badge) => (
          <li
            key={badge.id}
            className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3">
            <BadgeTile badge={badge} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{badge.name}</p>
              <p className="truncate text-xs text-foreground/50">{badge.description || "No description"}</p>
              {badge.autoAssign && badge.autoRule && (
                <p className="truncate text-xs text-foreground/60" title={describeBadgeRule(badge.autoRule)}>
                  <Sparkles size={11} className="mr-1 inline" />
                  {describeBadgeRule(badge.autoRule)}
                </p>
              )}
            </div>
            {scope.kind === "instance" && (
              <>
                <label className="flex shrink-0 items-center gap-1.5 text-xs text-foreground/70">
                  <Switch
                    checked={badge.autoAssign}
                    onCheckedChange={(on) => void toggleAuto(badge, on)}
                    aria-label={`Assign ${badge.name} automatically`}
                  />
                  Auto
                </label>
                <button
                  type="button"
                  aria-label={`Auto-assign rule for ${badge.name}`}
                  title="Auto-assign rule"
                  onClick={() => setRuleFor({ badge, startOn: false })}
                  className="rounded-md border border-foreground/10 p-1.5 text-foreground/70 hover:bg-foreground/10">
                  <Sparkles size={14} />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setHoldersOf(badge)}
              className="inline-flex items-center gap-1.5 rounded-md border border-foreground/10 px-2.5 py-1.5 text-xs text-foreground/80 hover:bg-foreground/10">
              <Users size={14} /> {badge.holderCount}
            </button>
            <button
              type="button"
              aria-label={`Edit ${badge.name}`}
              onClick={() => setEditing(badge)}
              className="rounded-md border border-foreground/10 p-1.5 text-foreground/70 hover:bg-foreground/10">
              <Pencil size={14} />
            </button>
            <button
              type="button"
              aria-label={`Delete ${badge.name}`}
              onClick={() => setDeleting(badge)}
              className="rounded-md border border-red-500/30 p-1.5 text-red-400 hover:bg-red-500/10">
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description={
          deleting?.holderCount
            ? `It will be taken off the ${deleting.holderCount} ${deleting.holderCount === 1 ? "person who has" : "people who have"} it. This can't be undone.`
            : "This can't be undone."
        }
        confirmText="Delete badge"
        onConfirm={() => deleting && void remove(deleting)}
      />
    </div>
  );
}

/** create a badge, or edit one */
function BadgeForm({ scope, badge, onDone }: { scope: BadgeScope; badge: IBadge | null; onDone: () => void }) {
  const { uploadLimits } = useInstanceConfig();
  const [name, setName] = useState(badge?.name ?? "");
  const [description, setDescription] = useState(badge?.description ?? "");
  const [emoji, setEmoji] = useState(badge?.emoji ?? "");
  const [color, setColor] = useState<string | null>(badge?.color ?? null);
  // undefined: unchanged; null: removed; otherwise a pending upload
  const [icon, setIcon] = useState<{ mediaId: number; preview: IMedia } | null | undefined>(undefined);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a picture chosen and waiting to be framed
  const [framing, setFraming] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const preview = useRef<string | null>(null);

  useEffect(() => () => void (preview.current && URL.revokeObjectURL(preview.current)), []);

  const shownIcon = icon === undefined ? (badge?.icon ?? null) : (icon?.preview ?? null);

  const choose = (file: File) => {
    setError(null);
    if (file.size > MAX_BADGE_ICON_BYTES) {
      setError(`Badge pictures can be at most ${MAX_BADGE_ICON_BYTES / 1024 / 1024} MB.`);
      return;
    }
    setFraming(file);
  };

  /** upload the original with where it was framed; the server crops it */
  const upload = async (file: File, { crop, preview: framed }: ImageCropResult) => {
    setFraming(null);
    setUploading(true);
    try {
      const { media } = await uploadMediaFile(MediaType.BADGE_ICON, file, uploadLimits, { crop });
      if (preview.current) URL.revokeObjectURL(preview.current);
      preview.current = framed;
      setIcon({
        mediaId: media.id,
        preview: {
          guid: media.guid,
          url: framed,
          filename: file.name,
          extension: null,
          size: file.size,
          createdAt: null,
        },
      });
    } catch (uploadError) {
      setError(message(uploadError, "That picture could not be uploaded."));
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const input: IBadgeInput = {
      name: name.trim(),
      description: description.trim() || null,
      emoji: emoji.trim() || null,
      color,
      ...(icon !== undefined ? { icon: icon ? icon.mediaId : null } : {}),
    };
    try {
      if (badge) await api.badges.updateBadge(badge.id, input);
      else await createBadge(scope, input as IBadgeInput & { name: string });
      toast.success(badge ? "Badge saved" : "Badge created");
      onDone();
    } catch (saveError) {
      setError(message(saveError, "The badge could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      <button
        type="button"
        onClick={onDone}
        className="inline-flex items-center gap-1.5 text-sm text-foreground/60 hover:text-foreground">
        <ArrowLeft size={16} /> Back to badges
      </button>

      <div className="flex items-center gap-4">
        <BadgeTile badge={{ name, icon: shownIcon, emoji: emoji.trim() || null, color }} className="h-16 w-16" />
        <div className="flex flex-wrap gap-2">
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) choose(file);
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md border border-foreground/10 px-3 py-1.5 text-xs text-foreground/80 hover:bg-foreground/10 disabled:opacity-50">
            {uploading ? <Loader2 size={14} className="animate-spin" /> : <ImagePlus size={14} />}
            {shownIcon ? "Change picture" : "Upload picture"}
          </button>
          {shownIcon && (
            <button
              type="button"
              onClick={() => setIcon(null)}
              className="inline-flex items-center gap-1.5 rounded-md border border-foreground/10 px-3 py-1.5 text-xs text-foreground/70 hover:bg-foreground/10">
              <X size={14} /> Remove picture
            </button>
          )}
          <p className="w-full text-[11px] text-foreground/45">
            A square PNG, GIF or WebP up to {MAX_BADGE_ICON_BYTES / 1024 / 1024} MB, or an emoji below.
          </p>
        </div>
      </div>

      <label className="block space-y-1.5">
        <span className="text-xs font-semibold text-foreground/70">NAME</span>
        <Input value={name} maxLength={MAX_BADGE_NAME_LENGTH} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="block space-y-1.5">
        <span className="text-xs font-semibold text-foreground/70">DESCRIPTION</span>
        <Input
          value={description}
          maxLength={MAX_BADGE_DESCRIPTION_LENGTH}
          placeholder="What it is for"
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <div className="grid grid-cols-2 gap-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-foreground/70">EMOJI</span>
          <Input value={emoji} placeholder="🏆" maxLength={16} onChange={(event) => setEmoji(event.target.value)} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-foreground/70">COLOUR</span>
          <span className="flex items-center gap-2">
            <input
              type="color"
              value={color ?? "#f1c40f"}
              onChange={(event) => setColor(event.target.value.toLowerCase())}
              className="h-9 w-12 cursor-pointer rounded border border-foreground/20 bg-transparent"
              aria-label="Badge colour"
            />
            {color && (
              <button
                type="button"
                onClick={() => setColor(null)}
                className="text-xs text-foreground/50 hover:text-foreground">
                None
              </button>
            )}
          </span>
        </label>
      </div>

      <ImageCropDialog
        file={framing}
        aspect={1}
        title="Position the badge picture"
        onCancel={() => setFraming(null)}
        onConfirm={(result) => framing && void upload(framing, result)}
      />

      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onDone}
          className="rounded-md px-4 py-2 text-sm text-foreground/70 hover:text-foreground">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || uploading || !name.trim()}
          className="rounded-md bg-[var(--button-bg)] px-4 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
          {saving ? "Saving…" : badge ? "Save badge" : "Create badge"}
        </button>
      </div>
    </div>
  );
}

/** who holds a badge, giving it to someone, and taking it away */
function BadgeHolders({
  badge,
  scope,
  onBack,
  onChanged,
}: {
  badge: IBadge;
  scope: BadgeScope;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [holders, setHolders] = useState<IBadgeHolder[] | null>(null);
  const [recipient, setRecipient] = useState<IUserSimple | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.badges.listHolders(badge.id).then(
      ({ holders }) => setHolders(holders),
      (loadError) => setError(message(loadError, "Holders could not be loaded.")),
    );
  }, [badge.id]);

  useEffect(load, [load]);

  const give = async () => {
    if (!recipient) return;
    setBusy(true);
    setError(null);
    try {
      await api.badges.assign(badge.id, recipient.guid, reason.trim() || null);
      toast.success(`Gave ${badge.name} to ${recipient.displayName || recipient.username}`);
      setRecipient(null);
      setReason("");
      load();
      onChanged();
    } catch (assignError) {
      setError(message(assignError, "The badge could not be given."));
    } finally {
      setBusy(false);
    }
  };

  const takeAway = async (holder: IBadgeHolder) => {
    try {
      await api.badges.unassign(badge.id, holder.user.guid);
      load();
      onChanged();
    } catch (unassignError) {
      toast.error(message(unassignError, "The badge could not be taken away."));
    }
  };

  const holderIds = useMemo(() => holders?.map((holder) => holder.user.id) ?? [], [holders]);

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm text-foreground/60 hover:text-foreground">
        <ArrowLeft size={16} /> Back to badges
      </button>

      <div className="flex items-center gap-3">
        <BadgeTile badge={badge} className="h-12 w-12" />
        <div>
          <p className="font-semibold text-foreground">{badge.name}</p>
          <p className="text-xs text-foreground/50">{badge.description || "No description"}</p>
        </div>
      </div>

      <section className="space-y-2 rounded-lg border border-foreground/10 bg-foreground/5 p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground/70">Give this badge</h3>
        {recipient ? (
          <div className="flex items-center gap-2 rounded-md bg-foreground/5 p-2">
            <UserAvatar user={recipient} size="sm" />
            <span className="flex-1 text-sm text-foreground">{recipient.displayName || recipient.username}</span>
            <button type="button" aria-label="Choose someone else" onClick={() => setRecipient(null)}>
              <X size={14} className="text-foreground/60" />
            </button>
          </div>
        ) : (
          <RecipientPicker scope={scope} excludeIds={holderIds} onPick={setRecipient} />
        )}
        <Input
          value={reason}
          maxLength={MAX_BADGE_REASON_LENGTH}
          placeholder="Why (optional) - shown on their profile"
          onChange={(event) => setReason(event.target.value)}
        />
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div className="flex justify-end">
          <button
            type="button"
            disabled={!recipient || busy}
            onClick={() => void give()}
            className="rounded-md bg-[var(--button-bg)] px-4 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
            {busy ? "Giving…" : "Give badge"}
          </button>
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground/70">
          Held by {holders?.length ?? "…"}
        </h3>
        {holders?.length === 0 && <p className="text-sm text-foreground/50">Nobody has this badge yet.</p>}
        {badge.autoAssign && (holders?.length ?? 0) > 0 && (
          <p className="text-xs text-foreground/50">
            This badge is given automatically: taking it from someone who still meets its rule gives it back the next
            time it is checked for them, such as when they next connect.
          </p>
        )}
        <ul className="space-y-1">
          {holders?.map((holder) => (
            <li key={holder.user.id} className="flex items-center gap-3 rounded-md p-2 hover:bg-foreground/5">
              <UserAvatar user={holder.user} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-foreground">
                  {holder.user.displayName || holder.user.username}
                  {holder.hidden && <span className="ml-2 text-xs text-foreground/40">(hidden by them)</span>}
                </p>
                <p className="truncate text-xs text-foreground/50">
                  {holder.reason ? `${holder.reason} · ` : ""}
                  {holder.auto ? "earned automatically, " : ""}
                  {holder.assignedBy ? `from ${holder.assignedBy.displayName || holder.assignedBy.username}, ` : ""}
                  {new Date(holder.assignedAt).toLocaleDateString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void takeAway(holder)}
                className="rounded-md px-2 py-1 text-xs text-red-400 hover:bg-red-500/10">
                Take away
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/**
 * Who can be given a badge: a server's badges go only to its members, so
 * they are searched here; an instance badge can go to anyone, through the
 * directory search.
 */
function RecipientPicker({
  scope,
  excludeIds,
  onPick,
}: {
  scope: BadgeScope;
  excludeIds: number[];
  onPick: (user: IUserSimple) => void;
}) {
  const members = useServerMemberList(scope.kind === "server" ? scope.serverId : null);
  const { getUser } = useUserLookup();
  const [query, setQuery] = useState("");

  if (scope.kind === "instance") {
    return (
      <UserSearchInput
        value={query}
        onChange={setQuery}
        onSelect={onPick}
        excludeIds={excludeIds}
        label="Find someone"
      />
    );
  }

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? members
        .flatMap((member) => {
          const user = getUser(member.userId);
          return user && !excludeIds.includes(member.userId) ? [{ ...member, user }] : [];
        })
        .filter((member) =>
          [member.nickname, member.user.displayName, member.user.username].some((name) =>
            name?.toLowerCase().includes(needle),
          ),
        )
        .slice(0, 8)
    : [];

  return (
    <div className="space-y-1">
      <Input value={query} placeholder="Find a member" onChange={(event) => setQuery(event.target.value)} />
      {matches.length > 0 && (
        <ul className="max-h-48 overflow-y-auto rounded-md border border-foreground/10 bg-popover/95">
          {matches.map((member) => (
            <li key={member.userId}>
              <button
                type="button"
                onClick={() => {
                  onPick(member.user);
                  setQuery("");
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-foreground hover:bg-foreground/10">
                <UserAvatar user={member.user} size="sm" />
                {member.nickname || member.user.displayName || member.user.username}
                {(member.nickname || member.user.displayName) && (
                  <span className="text-xs text-foreground/45">{member.user.username}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {needle && matches.length === 0 && <p className="text-xs text-foreground/50">No members match.</p>}
    </div>
  );
}
