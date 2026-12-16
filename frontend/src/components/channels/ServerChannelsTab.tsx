import { useEffect, useMemo, useState } from "react";
import { FolderPlus, Hash, Lock, Pencil, Plus, Trash2, Volume2 } from "lucide-react";
import { toast } from "sonner";

import {
  ChannelType,
  IChannel,
  IChannelCategory,
  arrangeServerChannels,
  flattenChannelLayout,
} from "@refract-chat/sdk";

import { useChannelLayoutDrag } from "../../hooks/useChannelLayoutDrag";
import { describeRoleError } from "../../lib/roles";
import { AddChannelDialog } from "../AddChannelDialog";
import { ConfirmDialog } from "../ConfirmDialog";
import { NameDialog } from "../NameDialog";
import { Button } from "../ui/button";
import { cn } from "../ui/utils";
import { ChannelSettingsPanel } from "./ChannelSettingsPanel";
import { CategorySettingsPanel } from "./CategorySettingsPanel";
import { useServerCategories, useServerChannels } from "../../hooks/useChannels";
import { channelActions } from "../../lib/channelActions";
import { useCurrentServer } from "../../hooks/useSelection";
import { usePermissions } from "../../hooks/usePermissions";

/** what the tab has open on the right: a channel's settings, or a category's */
export type ChannelsTabSelection = { kind: "channel"; id: number } | { kind: "category"; id: number } | null;

interface ServerChannelsTabProps {
  selection: ChannelsTabSelection;
  onSelect: (selection: ChannelsTabSelection) => void;
}

/**
 * Every channel and category in the server, in sidebar order, with the chosen
 * channel's settings beside them. The sidebar's gear and channel menus open
 * this tab on their channel. Channels and whole categories drag to new
 * places here as they do in the sidebar.
 */
export function ServerChannelsTab({ selection, onSelect }: ServerChannelsTabProps) {
  const { hasServerPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const serverChannels = useServerChannels(currentServer?.id);
  const serverCategories = useServerCategories(currentServer?.id);
  const { createChannel, createCategory, renameCategory, deleteCategory } = channelActions;

  const canCreate = hasServerPermission("create_channels");
  const canUpdate = hasServerPermission("update_channels");
  const canDelete = hasServerPermission("delete_channels");
  const canReorder = canUpdate;

  const sections = useMemo(
    () => arrangeServerChannels(serverChannels, serverCategories),
    [serverChannels, serverCategories],
  );
  const layout = useChannelLayoutDrag({ enabled: canReorder, sections });

  const [creatingIn, setCreatingIn] = useState<{ categoryId: number | null } | null>(null);
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);
  const [renaming, setRenaming] = useState<IChannelCategory | null>(null);
  const [deletingCategory, setDeletingCategory] = useState<IChannelCategory | null>(null);

  const selectedChannelId = selection?.kind === "channel" ? selection.id : null;
  const selected = serverChannels.find((channel) => channel.id === selectedChannelId);
  const selectedCategory =
    selection?.kind === "category" ? serverCategories.find((category) => category.id === selection.id) : undefined;
  const onSelectChannel = (channelId: number | null) => onSelect(channelId ? { kind: "channel", id: channelId } : null);

  // start on the first channel shown, and move off a channel or category that has gone
  useEffect(() => {
    if (selected || selectedCategory) return;
    const first = flattenChannelLayout(sections)[0];
    onSelect(first ? { kind: "channel", id: first.id } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, selectedCategory, sections]);

  if (!currentServer) return null;

  const [uncategorised, ...categorised] = sections;
  // the bar showing where a dragged channel or category would land
  const dropSide =
    "data-[drop-side=before]:shadow-[0_-2px_0_var(--primary)] data-[drop-side=after]:shadow-[0_2px_0_var(--primary)]";
  const dropInto = "data-drop-into:bg-foreground/15 data-drop-into:ring-2 data-drop-into:ring-primary";

  const renderChannel = (channel: IChannel) => (
    <button
      key={channel.id}
      type="button"
      {...layout.channelRow(channel)}
      onClick={() => onSelectChannel(channel.id)}
      className={cn(
        "w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors data-dragging:opacity-45",
        dropSide,
        selectedChannelId === channel.id
          ? "bg-foreground/15 text-foreground"
          : "text-foreground/70 hover:bg-foreground/10 hover:text-foreground",
      )}>
      {channel.type === ChannelType.SERVER_VOICE ? (
        <Volume2 size={15} className="shrink-0 text-foreground/50" />
      ) : (
        <Hash size={15} className="shrink-0 text-foreground/50" />
      )}
      <span className="min-w-0 flex-1 truncate">{channel.name}</span>
      {channel.isPrivate ? <Lock size={11} className="shrink-0 text-foreground/40" aria-label="Private" /> : null}
    </button>
  );

  return (
    <div className="flex flex-col gap-6 md:flex-row animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* channel list */}
      <div className="md:w-60 shrink-0 space-y-3">
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={() => setCreatingIn({ categoryId: null })}
            disabled={!canCreate}
            className="flex-1 text-xs bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
            <Plus size={14} /> Channel
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setIsCreatingCategory(true)}
            disabled={!canCreate}
            className="flex-1 text-xs">
            <FolderPlus size={14} /> Category
          </Button>
        </div>

        <div
          data-channel-layout=""
          className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-2 max-h-[55vh] overflow-y-auto custom-scrollbar">
          {uncategorised.channels.length > 0 ? (
            <div className="space-y-0.5">{uncategorised.channels.map(renderChannel)}</div>
          ) : canReorder && categorised.length > 0 ? (
            // Always shown, as in the sidebar: this list is for arranging,
            // and reserving the area keeps a drag's source put when it starts.
            <div
              {...layout.intoSection(null)}
              title="Drop a channel here to move it out of its category"
              className={cn(
                "rounded-md border border-dashed border-foreground/20 px-2.5 py-1 text-xs text-foreground/45",
                dropInto,
              )}>
              Uncategorised
            </div>
          ) : null}

          {categorised.map(({ category: section, channels }) => {
            const category = section!;
            return (
              <div
                key={category.id}
                {...layout.categoryBlock(category)}
                className={cn("space-y-0.5 rounded-md data-dragging:opacity-45", dropSide)}>
                <div
                  {...layout.categoryHeader(category)}
                  className={cn(
                    "group flex items-center gap-1 rounded-md px-1.5 pt-1",
                    selectedCategory?.id === category.id && "bg-foreground/15",
                    dropInto,
                  )}>
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: "category", id: category.id })}
                    title="Category settings"
                    className="flex min-w-0 flex-1 items-center gap-1 truncate py-0.5 text-left text-[11px] font-semibold uppercase tracking-wider text-foreground/50 hover:text-foreground">
                    <span className="truncate">{category.name}</span>
                    {category.isPrivate ? <Lock size={10} className="shrink-0" aria-label="Private" /> : null}
                  </button>
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                    {canCreate && (
                      <button
                        type="button"
                        onClick={() => setCreatingIn({ categoryId: category.id })}
                        aria-label={`Create a channel in ${category.name}`}
                        className="rounded p-1 text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
                        <Plus size={12} />
                      </button>
                    )}
                    {canUpdate && (
                      <button
                        type="button"
                        onClick={() => setRenaming(category)}
                        aria-label={`Rename ${category.name}`}
                        className="rounded p-1 text-foreground/50 hover:bg-foreground/10 hover:text-foreground">
                        <Pencil size={12} />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => setDeletingCategory(category)}
                        aria-label={`Delete ${category.name}`}
                        className="rounded p-1 text-foreground/50 hover:bg-red-500/20 hover:text-red-400">
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
                {channels.length === 0 ? (
                  <p
                    {...layout.intoSection(category.id)}
                    className={cn("rounded-md px-2.5 py-1 text-xs text-foreground/35", dropInto)}>
                    No channels
                  </p>
                ) : (
                  channels.map(renderChannel)
                )}
              </div>
            );
          })}

          {serverChannels.length === 0 && serverCategories.length === 0 ? (
            <p className="px-2 py-3 text-xs text-foreground/45">No channels you can see yet.</p>
          ) : null}
        </div>
      </div>

      {/* the chosen channel, or category */}
      <div className="flex-1 min-w-0">
        {selected ? (
          <ChannelSettingsPanel
            key={selected.id}
            channel={selected}
            onDeleted={() => onSelectChannel(null)}
            onOpenCategory={(categoryId) => onSelect({ kind: "category", id: categoryId })}
          />
        ) : selectedCategory ? (
          <CategorySettingsPanel
            key={selectedCategory.id}
            category={selectedCategory}
            onOpenChannel={(channelId) => onSelectChannel(channelId)}
          />
        ) : (
          <p className="text-sm text-foreground/50 pt-2">Choose a channel or category to see its settings.</p>
        )}
      </div>

      <AddChannelDialog
        open={creatingIn !== null}
        onOpenChange={(open) => !open && setCreatingIn(null)}
        categoryName={serverCategories.find((category) => category.id === creatingIn?.categoryId)?.name}
        onCreateChannel={(name, type, access) =>
          createChannel(currentServer.id, creatingIn?.categoryId ?? null, name, type, access)
        }
      />

      <NameDialog
        open={isCreatingCategory}
        onOpenChange={setIsCreatingCategory}
        title="Create Category"
        label="Category name"
        placeholder="New category"
        confirmText="Create Category"
        onSubmit={(name) => createCategory(currentServer.id, name)}
      />

      <NameDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename Category"
        label="Category name"
        initialValue={renaming?.name ?? ""}
        confirmText="Save"
        onSubmit={async (name) => {
          if (renaming) await renameCategory(renaming.id, name);
        }}
      />

      <ConfirmDialog
        open={deletingCategory !== null}
        onOpenChange={(open) => !open && setDeletingCategory(null)}
        title={`Delete ${deletingCategory?.name ?? "category"}?`}
        description="Its channels stay, moved out of any category."
        confirmText="Delete Category"
        onConfirm={() => {
          const category = deletingCategory;
          if (!category) return;
          deleteCategory(category.id).then(
            () => toast.success(`Deleted ${category.name}`),
            (error) => toast.error(describeRoleError(error, "Couldn't delete the category.")),
          );
        }}
      />
    </div>
  );
}
