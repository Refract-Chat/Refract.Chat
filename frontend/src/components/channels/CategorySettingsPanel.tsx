import { useEffect, useState } from "react";
import { Folder, Hash, Link2, Lock, Unlink, Volume2 } from "lucide-react";
import { toast } from "sonner";

import { ChannelType, api, IChannelCategory, MAX_NAME_LENGTH } from "@refract-chat/sdk";

import { describeRoleError } from "../../lib/roles";
import { ChannelAccessFields } from "../ChannelAccessFields";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ChannelOverridesEditor } from "./ChannelOverridesEditor";
import { useServerChannels } from "../../hooks/useChannels";
import { channelActions } from "../../lib/channelActions";
import { usePermissions } from "../../hooks/usePermissions";
import { InfoHint } from "../ui/info-hint";

const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * A category's name, who can see it, and what each role may do in it.
 *
 * Its permissions reach the channels that follow it (synced): a channel made in
 * the category follows it from the start, and one given permissions of its own
 * stops. Channels that do not follow keep theirs, and are listed so they can be
 * brought back in line.
 */
export function CategorySettingsPanel({
  category,
  onOpenChannel,
}: {
  category: IChannelCategory;
  onOpenChannel: (channelId: number) => void;
}) {
  const { hasServerPermission } = usePermissions();
  const serverChannels = useServerChannels(category.serverId);
  const { renameCategory, updateChannel } = channelActions;
  const canUpdate = hasServerPermission("update_channels");
  const canChooseAccess = hasServerPermission("update_roles");

  const [name, setName] = useState(category.name);
  const [isPrivate, setIsPrivate] = useState(!!category.isPrivate);
  const [accessRoleIds, setAccessRoleIds] = useState<number[]>(category.accessRoleIds ?? []);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => setName(category.name), [category.id, category.name]);
  const accessKey = (category.accessRoleIds ?? []).join(",");
  useEffect(() => {
    setIsPrivate(!!category.isPrivate);
    setAccessRoleIds(category.accessRoleIds ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category.id, category.isPrivate, accessKey]);

  const channels = serverChannels.filter((channel) => channel.categoryId === category.id);
  const synced = channels.filter((channel) => channel.syncedWithCategory);
  const unsynced = channels.filter((channel) => !channel.syncedWithCategory);

  const accessDirty =
    isPrivate !== !!category.isPrivate || (isPrivate && !sameIds(accessRoleIds, category.accessRoleIds ?? []));

  const saveName = async () => {
    setIsSaving(true);
    try {
      await renameCategory(category.id, name.trim());
      toast.success("Category renamed");
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't rename the category."));
    } finally {
      setIsSaving(false);
    }
  };

  const saveAccess = async () => {
    const changes: { isPrivate?: boolean; accessRoleIds?: number[] } = {};
    if (isPrivate !== !!category.isPrivate) changes.isPrivate = isPrivate;
    if (isPrivate && !sameIds(accessRoleIds, category.accessRoleIds ?? [])) changes.accessRoleIds = accessRoleIds;

    setIsSaving(true);
    try {
      await api.channel.updateCategory(category.serverId, category.id, changes);
      toast.success(
        synced.length
          ? `Updated ${category.name} and the ${synced.length} ${synced.length === 1 ? "channel" : "channels"} following it`
          : `Updated ${category.name}`,
      );
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't change who can see the category."));
    } finally {
      setIsSaving(false);
    }
  };

  const syncAll = async () => {
    setIsSaving(true);
    try {
      for (const channel of unsynced) await updateChannel(channel.id, { syncWithCategory: true });
      toast.success(`Every channel in ${category.name} follows it now`);
    } catch (error) {
      toast.error(describeRoleError(error, "Couldn't sync every channel."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <Folder size={18} className="text-foreground/50 shrink-0" />
        <h3 className="text-lg font-semibold text-foreground truncate">{category.name}</h3>
        {category.isPrivate ? <Lock size={14} className="text-foreground/50 shrink-0" aria-label="Private" /> : null}
        <span className="ml-auto text-xs text-foreground/40 shrink-0">Category</span>
      </div>

      <div className="space-y-2">
        <label htmlFor="category-name" className="text-xs font-bold text-foreground/70 uppercase tracking-wide">
          Category name
        </label>
        <div className="flex gap-2">
          <Input
            id="category-name"
            value={name}
            maxLength={MAX_NAME_LENGTH}
            disabled={!canUpdate}
            onChange={(event) => setName(event.target.value)}
          />
          {canUpdate && name.trim() && name.trim() !== category.name ? (
            <Button
              size="sm"
              disabled={isSaving}
              onClick={() => void saveName()}
              className="shrink-0 bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
              Save
            </Button>
          ) : null}
        </div>
      </div>

      <section className="space-y-3">
        <div>
          <div className="flex items-center">
            <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Channels</h4>
            <InfoHint>Channels following the category take its permissions whenever they change.</InfoHint>
          </div>
        </div>
        {channels.length === 0 ? <p className="text-xs text-foreground/40">No channels in it yet.</p> : null}
        <div className="space-y-1">
          {channels.map((channel) => (
            <button
              key={channel.id}
              type="button"
              onClick={() => onOpenChannel(channel.id)}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-foreground/75 hover:bg-foreground/10">
              {channel.type === ChannelType.SERVER_VOICE ? <Volume2 size={14} /> : <Hash size={14} />}
              <span className="min-w-0 flex-1 truncate">{channel.name}</span>
              {channel.syncedWithCategory ? (
                <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                  <Link2 size={11} /> Follows
                </span>
              ) : (
                <span className="flex items-center gap-1 text-[11px] text-foreground/45">
                  <Unlink size={11} /> Own permissions
                </span>
              )}
            </button>
          ))}
        </div>
        {unsynced.length > 0 && canChooseAccess ? (
          <Button size="sm" variant="outline" className="text-xs" disabled={isSaving} onClick={() => void syncAll()}>
            Sync {unsynced.length === 1 ? "the other channel" : `the ${unsynced.length} other channels`} with it
          </Button>
        ) : null}
      </section>

      <div className="h-px bg-foreground/10" />

      <section className="space-y-3">
        <div>
          <div className="flex items-center">
            <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Who can see it</h4>
            <InfoHint>
              A private category's channels are hidden from every role not on its list - the ones that follow it.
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
              disabled={isSaving}
              onClick={() => {
                setIsPrivate(!!category.isPrivate);
                setAccessRoleIds(category.accessRoleIds ?? []);
              }}>
              Reset
            </Button>
            <Button
              size="sm"
              disabled={isSaving}
              onClick={() => void saveAccess()}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
              {isSaving ? "Saving..." : "Save Access"}
            </Button>
          </div>
        ) : null}
      </section>

      <div className="h-px bg-foreground/10" />

      <section className="space-y-3">
        <div>
          <div className="flex items-center">
            <h4 className="text-xs font-bold text-foreground/70 uppercase tracking-wide">Role permissions here</h4>
            <InfoHint>Allow or deny a permission for a role in every channel that follows this category.</InfoHint>
          </div>
        </div>
        <ChannelOverridesEditor target={{ kind: "category", category }} />
      </section>
    </div>
  );
}
