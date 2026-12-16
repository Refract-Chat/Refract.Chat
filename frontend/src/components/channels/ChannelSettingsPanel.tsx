import { useEffect, useState } from "react";
import { OptionTab, OptionTabList } from "../ui/option-tabs";
import { Copy, Hash, Link2, Lock, Trash2, Unlink, Volume2 } from "lucide-react";
import { toast } from "sonner";

import { ChannelType, IChannel, MAX_VOICE_USER_LIMIT, describeSlowMode } from "@refract-chat/sdk";

import { channelActions, type IChannelUpdate } from "../../lib/channelActions";
import { useServerCategories } from "../../hooks/useChannels";
import { copyToClipboard } from "../../lib/clipboard";
import { describeRoleError } from "../../lib/roles";
import { ChannelAccessFields } from "../ChannelAccessFields";
import { ConfirmDialog } from "../ConfirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";
import { cn } from "../ui/utils";
import { ChannelOverridesEditor } from "./ChannelOverridesEditor";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

const NO_CATEGORY = "none";
const MAX_TOPIC_LENGTH = 1024;

const SLOW_MODES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];

/** the offered lengths, plus the channel's own if it was set some other way */
const slowModeChoices = (current: number) =>
  Array.from(new Set([...SLOW_MODES, current]))
    .sort((a, b) => a - b)
    .map((seconds) => ({ seconds, label: describeSlowMode(seconds) }));

type Section = "overview" | "permissions";

const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Everything about one channel: its name, topic and category, who can see it,
 * and what each role may do in it.
 *
 * The only channel settings screen. It is the right-hand side of the server
 * settings' Channels tab, and the sidebar gear and channel menus open that tab
 * on the channel, so there is one of these to maintain rather than a dialog per
 * way in.
 */
export function ChannelSettingsPanel({
  channel,
  onDeleted,
  onOpenCategory,
}: {
  channel: IChannel;
  onDeleted: () => void;
  /** open the settings of the category this channel sits in */
  onOpenCategory?: (categoryId: number) => void;
}) {
  const { hasServerPermission } = usePermissions();
  const categories = useServerCategories(channel.serverId);
  const { updateChannel, deleteChannel } = channelActions;
  const [section, setSection] = useState<Section>("overview");

  const isVoice = channel.type === ChannelType.SERVER_VOICE;
  const canUpdate = hasServerPermission("update_channels");
  const canDelete = hasServerPermission("delete_channels");
  const canChooseAccess = hasServerPermission("update_roles");
  const category = categories.find((candidate) => candidate.id === channel.categoryId);

  // overview fields, saved together
  const [name, setName] = useState(channel.name ?? "");
  const [topic, setTopic] = useState(channel.description ?? "");
  const [categoryId, setCategoryId] = useState<number | null>(channel.categoryId ?? null);
  const [slowMode, setSlowMode] = useState(channel.slowModeSeconds ?? 0);
  const [userLimit, setUserLimit] = useState(channel.userLimit ?? 0);
  const [isNsfw, setIsNsfw] = useState(!!channel.isNsfw);
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);

  // who can see it, saved on its own: it needs update_roles as well
  const [isPrivate, setIsPrivate] = useState(!!channel.isPrivate);
  const [accessRoleIds, setAccessRoleIds] = useState<number[]>(channel.accessRoleIds ?? []);
  const [isSavingAccess, setIsSavingAccess] = useState(false);

  // another channel, or this one changed underneath - by a save here, or by someone else
  useEffect(() => {
    setName(channel.name ?? "");
    setTopic(channel.description ?? "");
    setCategoryId(channel.categoryId ?? null);
    setSlowMode(channel.slowModeSeconds ?? 0);
    setUserLimit(channel.userLimit ?? 0);
    setIsNsfw(!!channel.isNsfw);
  }, [
    channel.id,
    channel.name,
    channel.description,
    channel.categoryId,
    channel.slowModeSeconds,
    channel.userLimit,
    channel.isNsfw,
  ]);

  const accessKey = (channel.accessRoleIds ?? []).join(",");
  useEffect(() => {
    setIsPrivate(!!channel.isPrivate);
    setAccessRoleIds(channel.accessRoleIds ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel.id, channel.isPrivate, accessKey]);

  useEffect(() => setSection("overview"), [channel.id]);

  const overviewChanges: IChannelUpdate = {};
  if (isNsfw !== !!channel.isNsfw) overviewChanges.isNsfw = isNsfw;
  if (name.trim() && name.trim() !== channel.name) overviewChanges.name = name.trim();
  if (!isVoice && topic.trim() !== (channel.description ?? "")) overviewChanges.description = topic.trim() || null;
  if (categoryId !== (channel.categoryId ?? null)) overviewChanges.categoryId = categoryId;
  if (!isVoice && slowMode !== (channel.slowModeSeconds ?? 0)) overviewChanges.slowModeSeconds = slowMode;
  if (isVoice && userLimit !== (channel.userLimit ?? 0)) overviewChanges.userLimit = userLimit;
  const overviewDirty = Object.keys(overviewChanges).length > 0;

  const syncWithCategory = async () => {
    setIsSyncing(true);
    try {
      await updateChannel(channel.id, { syncWithCategory: true });
      toast.success(`#${channel.name} follows ${category?.name ?? "its category"} again`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't sync the channel."));
    } finally {
      setIsSyncing(false);
    }
  };

  const accessDirty =
    isPrivate !== !!channel.isPrivate || (isPrivate && !sameIds(accessRoleIds, channel.accessRoleIds ?? []));

  const saveOverview = async () => {
    setIsSaving(true);
    try {
      await updateChannel(channel.id, overviewChanges);
      toast.success(`Saved #${overviewChanges.name ?? channel.name}`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't save the channel."));
    } finally {
      setIsSaving(false);
    }
  };

  const saveAccess = async () => {
    // only what changed: turning privacy off keeps the list, which then holds overrides
    const changes: IChannelUpdate = {};
    if (isPrivate !== !!channel.isPrivate) changes.isPrivate = isPrivate;
    if (isPrivate && !sameIds(accessRoleIds, channel.accessRoleIds ?? [])) changes.accessRoleIds = accessRoleIds;

    setIsSavingAccess(true);
    try {
      await updateChannel(channel.id, changes);
      toast.success(isPrivate ? `Updated who can see #${channel.name}` : `#${channel.name} is visible to every role`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't change who can see the channel."));
    } finally {
      setIsSavingAccess(false);
    }
  };

  const remove = async () => {
    try {
      await deleteChannel(channel.id);
      toast.success(`Deleted #${channel.name}`);
      onDeleted();
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't delete the channel."));
    }
  };

  return (
    <div className="space-y-5 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        {isVoice ? (
          <Volume2 size={18} className="text-foreground/50 shrink-0" />
        ) : (
          <Hash size={18} className="text-foreground/50 shrink-0" />
        )}
        <h3 className="text-lg font-semibold text-foreground truncate">{channel.name}</h3>
        {channel.isPrivate ? <Lock size={14} className="text-foreground/50 shrink-0" aria-label="Private" /> : null}
        <span className="ml-auto text-xs text-foreground/40 shrink-0">
          {isVoice ? "Voice channel" : "Text channel"}
        </span>
      </div>

      <OptionTabList aria-label="Channel settings">
        {(
          [
            { id: "overview", label: "Overview" },
            { id: "permissions", label: "Permissions" },
          ] as const
        ).map((tab) => (
          <OptionTab key={tab.id} selected={section === tab.id} onClick={() => setSection(tab.id)}>
            {tab.label}
          </OptionTab>
        ))}
      </OptionTabList>

      {section === "overview" && (
        <div className="space-y-5 animate-in fade-in duration-200">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center">
              <label htmlFor="channel-nsfw" className="text-sm font-semibold">
                18+ channel (NSFW)
              </label>
              <InfoHint>Show a warning before members view this channel.</InfoHint>
            </div>
            <Switch id="channel-nsfw" checked={isNsfw} onCheckedChange={setIsNsfw} disabled={!canUpdate} />
          </div>
          <div className="space-y-2">
            <label htmlFor="channel-name" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
              Channel name
            </label>
            <Input
              id="channel-name"
              value={name}
              maxLength={100}
              disabled={!canUpdate}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          {!isVoice && (
            <div className="space-y-2">
              <label htmlFor="channel-topic" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
                Topic
              </label>
              <Textarea
                id="channel-topic"
                value={topic}
                maxLength={MAX_TOPIC_LENGTH}
                disabled={!canUpdate}
                placeholder="Let everyone know what this channel is for"
                onChange={(event) => setTopic(event.target.value)}
              />
              <p className="text-right text-[11px] text-foreground/40">
                {topic.length}/{MAX_TOPIC_LENGTH}
              </p>
            </div>
          )}

          <div className="space-y-2">
            <span className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Category</span>
            <Select
              value={categoryId === null ? NO_CATEGORY : String(categoryId)}
              onValueChange={(value) => setCategoryId(value === NO_CATEGORY ? null : Number(value))}
              disabled={!canUpdate}>
              <SelectTrigger aria-label="Category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_CATEGORY}>No category</SelectItem>
                {categories.map((category) => (
                  <SelectItem key={category.id} value={String(category.id)}>
                    {category.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {isVoice ? (
            <div className="space-y-2">
              <label
                htmlFor="channel-user-limit"
                className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
                User limit
              </label>
              <div className="flex items-center gap-3">
                <input
                  id="channel-user-limit"
                  type="range"
                  min={0}
                  max={MAX_VOICE_USER_LIMIT}
                  value={userLimit}
                  disabled={!canUpdate}
                  onChange={(event) => setUserLimit(Number(event.target.value))}
                  className="flex-1 accent-[var(--primary)]"
                />
                <span className="w-24 shrink-0 text-right text-sm tabular-nums text-foreground/80">
                  {userLimit === 0 ? "No limit" : `${userLimit} ${userLimit === 1 ? "person" : "people"}`}
                </span>
              </div>
              <p className="text-xs text-foreground/45">
                Once it's full nobody else can join, except members who can move people - and anyone they move in.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <span className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Slow mode</span>
              <Select
                value={String(slowMode)}
                onValueChange={(value) => setSlowMode(Number(value))}
                disabled={!canUpdate}>
                <SelectTrigger aria-label="Slow mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {slowModeChoices(slowMode).map((choice) => (
                    <SelectItem key={choice.seconds} value={String(choice.seconds)}>
                      {choice.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-foreground/45">
                How long each member waits between messages. People who can delete others' messages aren't held to it.
              </p>
            </div>
          )}

          {canUpdate && overviewDirty ? (
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={isSaving}
                onClick={() => {
                  setName(channel.name ?? "");
                  setTopic(channel.description ?? "");
                  setCategoryId(channel.categoryId ?? null);
                  setSlowMode(channel.slowModeSeconds ?? 0);
                  setUserLimit(channel.userLimit ?? 0);
                }}>
                Reset
              </Button>
              <Button
                size="sm"
                disabled={isSaving || !name.trim()}
                onClick={() => void saveOverview()}
                className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
                {isSaving ? "Saving..." : "Save Changes"}
              </Button>
            </div>
          ) : null}

          {!canUpdate ? (
            <p className="flex items-center gap-1.5 text-xs text-foreground/45">
              <Lock size={12} /> You need the Edit channels permission to change these.
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-3 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2.5">
            <span className="min-w-0">
              <span className="block text-xs font-bold text-foreground/70 uppercase tracking-wide">Channel ID</span>
              <span className="block font-mono text-sm text-foreground/70">{channel.id}</span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void copyToClipboard(String(channel.id), "Channel ID")}
              className="text-xs">
              <Copy size={13} /> Copy
            </Button>
          </div>

          {canDelete ? (
            <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-3 flex items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">Delete this channel</span>
                <span className="block text-xs text-foreground/50">
                  {isVoice
                    ? "It's removed for everyone. This can't be undone."
                    : "Its messages, pins and attachments go with it. This can't be undone."}
                </span>
              </span>
              <Button size="sm" variant="destructive" onClick={() => setIsDeleteOpen(true)} className="shrink-0">
                <Trash2 size={13} /> Delete
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {section === "permissions" && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {category ? (
            <div
              className={cn(
                "flex items-center justify-between gap-3 rounded-lg border p-3",
                channel.syncedWithCategory
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-foreground/10 bg-foreground/5",
              )}>
              <span className="min-w-0 text-sm">
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  {channel.syncedWithCategory ? <Link2 size={14} /> : <Unlink size={14} />}
                  {channel.syncedWithCategory
                    ? `Follows ${category.name}'s permissions`
                    : `Has its own permissions, not ${category.name}'s`}
                  <InfoHint className="ml-0">
                    {channel.syncedWithCategory
                      ? "Changes to the category reach this channel. Changing access or overrides here stops that."
                      : "Syncing replaces who can see it and its overrides with the category's."}
                  </InfoHint>
                </span>
              </span>
              <div className="flex shrink-0 gap-2">
                {onOpenCategory ? (
                  <Button size="sm" variant="ghost" className="text-xs" onClick={() => onOpenCategory(category.id)}>
                    Category settings
                  </Button>
                ) : null}
                {!channel.syncedWithCategory && canChooseAccess ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs"
                    disabled={isSyncing}
                    onClick={() => void syncWithCategory()}>
                    {isSyncing ? "Syncing..." : "Sync now"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          <section className="space-y-3">
            <div>
              <div className="flex items-center">
                <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Who can see it</h4>
                <InfoHint>
                  A channel every role can see follows each role's defaults. A private one is hidden from every role not
                  on its list.
                </InfoHint>
              </div>
            </div>
            <ChannelAccessFields
              isPrivate={isPrivate}
              onPrivateChange={setIsPrivate}
              roleIds={accessRoleIds}
              onRoleIdsChange={setAccessRoleIds}
            />
            {canChooseAccess && accessDirty ? (
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isSavingAccess}
                  onClick={() => {
                    setIsPrivate(!!channel.isPrivate);
                    setAccessRoleIds(channel.accessRoleIds ?? []);
                  }}>
                  Reset
                </Button>
                <Button
                  size="sm"
                  disabled={isSavingAccess}
                  onClick={() => void saveAccess()}
                  className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
                  {isSavingAccess ? "Saving..." : "Save Access"}
                </Button>
              </div>
            ) : null}
          </section>

          <div className="h-px bg-foreground/10" />

          <section className="space-y-3">
            <div>
              <div className="flex items-center">
                <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Role permissions here</h4>
                <InfoHint>
                  Allow or deny a permission for a role in this channel only. A deny on any of someone's roles beats an
                  allow on another. Admins and the owner can always do everything.
                </InfoHint>
              </div>
            </div>
            <ChannelOverridesEditor target={{ kind: "channel", channel }} />
          </section>
        </div>
      )}

      <ConfirmDialog
        open={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        title={`Delete #${channel.name}?`}
        description={
          isVoice
            ? "The channel is removed for everyone. This can't be undone."
            : "The channel and every message in it are removed for everyone. This can't be undone."
        }
        onConfirm={() => void remove()}
        confirmText="Delete Channel"
      />
    </div>
  );
}
