import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FileAudio,
  GripVertical,
  Loader2,
  Music,
  Pencil,
  Play,
  Plus,
  Search,
  Smile,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  groupSoundboardSounds,
  MAX_SOUNDBOARD_NAME_LENGTH,
  MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH,
  MAX_SOUNDBOARD_CATEGORIES,
  MediaType,
  reactionKey,
  toApiErrorResponse,
  type ISoundboardSound,
  type ISoundboardCategory,
} from "@refract-chat/sdk";

import { useDisplayName } from "../../hooks/useDisplayName";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useServerSoundboard } from "../../hooks/useServerSoundboard";
import { useSoundboardPlayer } from "../../hooks/useSoundboardPlayer";
import { UNCATEGORIZED_KEY, useSoundboardLayoutDrag } from "../../hooks/useSoundboardLayoutDrag";
import { uploadMediaFile } from "../../lib/media";
import { acquireVoiceAudioContext } from "../../lib/micPipeline";
import { soundboardPlayer } from "../../lib/soundboardPlayer";
import { ConfirmDialog } from "../ConfirmDialog";
import { EmojiPickerPanel } from "../EmojiPickerPanel";
import { Input } from "../ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Slider } from "../ui/slider";
import { cn } from "../ui/utils";
import { SoundEmoji } from "./SoundEmoji";
import { InfoHint } from "../ui/info-hint";

const message = (error: unknown, fallback: string) => toApiErrorResponse(error).message || fallback;

const seconds = (durationMs: number) => `${(durationMs / 1000).toFixed(1)}s`;

/** how long a clip plays, by decoding it the way every client will have to */
async function measureDuration(file: File): Promise<number> {
  const { context, release } = acquireVoiceAudioContext();
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    return Math.round(buffer.duration * 1000);
  } finally {
    release();
  }
}

const preview = (sound: ISoundboardSound) =>
  soundboardPlayer.preview(sound).catch((error) => toast.error(message(error, "That sound could not be played.")));

const added = (sound: ISoundboardSound) =>
  new Date(sound.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" });

/**
 * A server's soundboard, for members with manage_soundboard: upload short
 * clips, name them, set how loud they go out, and arrange them in categories
 * by dragging (see useSoundboardLayoutDrag).
 */
export function SoundboardManager({ serverId }: { serverId: number }) {
  const { uploadLimits } = useInstanceConfig();
  const limits = uploadLimits.soundboard;
  const { sounds, categories, uncategorizedPosition, error, reload } = useServerSoundboard(serverId);
  const { previewingSoundId } = useSoundboardPlayer();
  const getDisplayName = useDisplayName();
  const [editing, setEditing] = useState<ISoundboardSound | "new" | null>(null);
  const [deleting, setDeleting] = useState<ISoundboardSound | null>(null);
  const [query, setQuery] = useState("");
  // a preview started here stops when the page is left
  useEffect(() => () => soundboardPlayer.stopPreview(), []);
  const [collapsed, setCollapsed] = useState<Set<number | null>>(new Set());
  const [editingCategory, setEditingCategory] = useState<ISoundboardCategory | "new" | null>(null);
  const [deletingCategory, setDeletingCategory] = useState<ISoundboardCategory | null>(null);

  const removeCategory = async (category: ISoundboardCategory) => {
    try {
      await api.soundboard.removeCategory(serverId, category.id);
      toast.success(`Removed ${category.name}; its sounds are now Uncategorized`);
      reload();
    } catch (deleteError) {
      toast.error(message(deleteError, "That category could not be removed."));
    }
  };

  const remove = async (sound: ISoundboardSound) => {
    try {
      await api.soundboard.remove(serverId, sound.id);
      toast.success(`Removed ${sound.name}`);
      reload();
    } catch (deleteError) {
      toast.error(message(deleteError, "That sound could not be removed."));
    }
  };

  const needle = query.trim();
  const groups = groupSoundboardSounds(sounds ?? [], categories, {
    query: needle,
    uncategorizedPosition,
    keepEmpty: true,
  }).map((group) => ({
    ...group,
    key: group.id ?? UNCATEGORIZED_KEY,
    category: categories.find((category) => category.id === group.id) ?? null,
  }));
  const layout = useSoundboardLayoutDrag({
    // a search hides sounds, so moves are made on the whole list only
    enabled: !needle && !!sounds,
    serverId,
    order: groups.map((group) => group.key),
    sounds: sounds ?? [],
    categories,
  });

  if (editing) {
    return (
      <SoundForm
        serverId={serverId}
        sound={editing === "new" ? null : editing}
        categories={categories}
        onDone={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  }

  const full = (sounds?.length ?? 0) >= limits.maxSoundsPerServer;

  const toggleCategory = (id: number | null) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center">
          <h3 className="text-sm font-medium text-foreground">Sounds</h3>
          <InfoHint>
            Short sounds members can play into voice channels. Up to {limits.maxSoundsPerServer} sounds, each at most{" "}
            {limits.maxDurationMs / 1000} seconds.
          </InfoHint>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            disabled={categories.length >= MAX_SOUNDBOARD_CATEGORIES}
            onClick={() => setEditingCategory("new")}
            className="inline-flex items-center gap-1.5 rounded-md border border-foreground/15 px-3 py-2 text-sm hover:bg-foreground/10 disabled:opacity-50">
            <Plus size={16} /> Add category
          </button>
          <button
            type="button"
            disabled={full}
            title={full ? "Remove a sound to add another" : undefined}
            onClick={() => setEditing("new")}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--button-bg)] px-3 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
            <Plus size={16} /> Add sound
          </button>
        </div>
      </div>

      {editingCategory && (
        <CategoryForm
          key={editingCategory === "new" ? "new" : editingCategory.id}
          serverId={serverId}
          category={editingCategory === "new" ? null : editingCategory}
          onCancel={() => setEditingCategory(null)}
          onSaved={() => {
            setEditingCategory(null);
            setQuery("");
            reload();
          }}
        />
      )}

      <div className="flex items-center gap-2 rounded-md border border-foreground/15 px-3 py-2">
        <Search size={16} className="shrink-0 text-foreground/50" />
        <input
          autoFocus
          aria-label="Search sounds"
          placeholder="Search sounds or categories"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-foreground/40"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear sound search"
            onClick={() => setQuery("")}
            className="rounded p-1 hover:bg-foreground/10">
            <X size={14} />
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      {!sounds && !error && <p className="text-sm text-foreground/50">Loading sounds…</p>}
      {sounds?.length === 0 && (
        <div className="rounded-lg border border-foreground/10 bg-foreground/5 p-8 text-center text-sm text-foreground/60">
          No sounds yet.
        </div>
      )}

      {sounds && groups.length === 0 && (
        <p className="text-sm text-foreground/50">No sounds or categories match your search.</p>
      )}
      {sounds && (sounds.length > 0 || categories.length > 0) && (
        <div data-soundboard-layout className="space-y-4">
          {!needle && (
            <p className="text-xs text-foreground/45">
              Drag sounds between categories, and categories by their handle to reorder them.
            </p>
          )}
          {groups.map((group) => {
            const expanded = !!needle || !collapsed.has(group.id);
            const panelId = `sound-category-${serverId}-${group.id ?? "uncategorized"}`;
            return (
              <section
                key={group.key}
                aria-label={`${group.name} category`}
                {...layout.section(group.key)}
                className={cn(
                  "rounded-lg border border-foreground/10 transition-colors data-dragging:opacity-45",
                  "data-[drop-side=before]:shadow-[0_-2px_0_var(--primary)] data-[drop-side=after]:shadow-[0_2px_0_var(--primary)]",
                  "data-drop-into:bg-foreground/10 data-drop-into:ring-2 data-drop-into:ring-primary",
                )}>
                <div className="flex items-center gap-2 p-2" {...layout.categoryHeader(group.key)}>
                  {!needle && (
                    <span
                      data-category-grip
                      tabIndex={0}
                      role="button"
                      aria-label={`Move ${group.name} category (Alt+Up or Alt+Down)`}
                      className="cursor-grab rounded p-1 text-foreground/40 hover:bg-foreground/10 hover:text-foreground/70 active:cursor-grabbing">
                      <GripVertical size={16} />
                    </span>
                  )}
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={panelId}
                    disabled={!!needle}
                    onClick={() => toggleCategory(group.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm font-semibold hover:bg-foreground/5">
                    {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    <span className="truncate">{group.name}</span>
                    <span className="text-xs font-normal text-foreground/45">{group.sounds.length}</span>
                  </button>
                  {group.category && (
                    <>
                      <button
                        type="button"
                        aria-label={`Rename ${group.name} category`}
                        onClick={() => setEditingCategory(group.category)}
                        className="rounded-md p-1.5 text-foreground/70 hover:bg-foreground/10">
                        <Pencil size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${group.name} category`}
                        onClick={() => setDeletingCategory(group.category)}
                        className="rounded-md p-1.5 text-red-400 hover:bg-red-500/10">
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
                {expanded && (
                  <div id={panelId} className="px-2 pb-2">
                    {group.sounds.length === 0 && (
                      <p className="p-3 text-xs text-foreground/45">No sounds here. Drag one in to add it.</p>
                    )}
                    <ul className="space-y-2">
                      {group.sounds.map((sound) => {
                        const previewing = previewingSoundId === sound.id;
                        const creator = sound.createdBy
                          ? getDisplayName(sound.createdBy.id, serverId, sound.createdBy.username)
                          : null;
                        return (
                          <li
                            key={sound.id}
                            tabIndex={needle ? undefined : 0}
                            aria-label={sound.name}
                            {...layout.soundRow(sound, group.key)}
                            className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring data-dragging:opacity-45 [&[draggable=true]]:cursor-grab">
                            <span
                              data-sound-emoji
                              className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-foreground/10 text-xl">
                              <SoundEmoji emoji={sound.emoji} fallback={<Music size={16} className="opacity-60" />} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-foreground">
                                {sound.name}
                                <span className="ml-2 text-xs font-normal text-foreground/45">
                                  {seconds(sound.durationMs)} · {sound.volume}%
                                </span>
                              </p>
                              <p className="truncate text-xs text-foreground/50">
                                {creator ? `Added by ${creator} · ${added(sound)}` : `Added ${added(sound)}`}
                              </p>
                            </div>
                            <button
                              type="button"
                              aria-label={previewing ? `Stop ${sound.name}` : `Preview ${sound.name}`}
                              aria-pressed={previewing}
                              onClick={() => (previewing ? soundboardPlayer.stopPreview() : void preview(sound))}
                              className={cn(
                                "rounded-md border border-foreground/10 p-1.5 text-foreground/70 hover:bg-foreground/10",
                                previewing && "border-primary/60 bg-primary/15 text-foreground",
                              )}>
                              {previewing ? <Square size={14} /> : <Play size={14} />}
                            </button>
                            <button
                              type="button"
                              aria-label={`Edit ${sound.name}`}
                              onClick={() => setEditing(sound)}
                              className="rounded-md border border-foreground/10 p-1.5 text-foreground/70 hover:bg-foreground/10">
                              <Pencil size={14} />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${sound.name}`}
                              onClick={() => setDeleting(sound)}
                              className="rounded-md border border-red-500/30 p-1.5 text-red-400 hover:bg-red-500/10">
                              <Trash2 size={14} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Remove ${deleting?.name}?`}
        description="It will be gone from everyone's soundboard. This can't be undone."
        confirmText="Remove sound"
        onConfirm={() => deleting && void remove(deleting)}
      />
      <ConfirmDialog
        open={deletingCategory !== null}
        onOpenChange={(open) => !open && setDeletingCategory(null)}
        title={`Remove ${deletingCategory?.name} category?`}
        description="Its sounds will move to Uncategorized and remain available to everyone."
        confirmText="Remove category"
        onConfirm={() => deletingCategory && void removeCategory(deletingCategory)}
      />
    </div>
  );
}

function CategoryForm({
  serverId,
  category,
  onCancel,
  onSaved,
}: {
  serverId: number;
  category: ISoundboardCategory | null;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(category?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (saving || !name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      if (category) await api.soundboard.updateCategory(serverId, category.id, name.trim());
      else await api.soundboard.createCategory(serverId, name.trim());
      toast.success(category ? "Category saved" : "Category added");
      onSaved();
    } catch (saveError) {
      setError(message(saveError, "The category could not be saved."));
      setSaving(false);
    }
  };
  return (
    <form
      aria-label={category ? "Rename sound category" : "Add sound category"}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="space-y-2 rounded-lg border border-foreground/15 bg-foreground/5 p-3">
      <label className="block space-y-1.5">
        <span className="text-xs font-semibold text-foreground/70">Category name</span>
        <Input
          autoFocus
          value={name}
          disabled={saving}
          maxLength={MAX_SOUNDBOARD_CATEGORY_NAME_LENGTH}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving || !name.trim()}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--button-bg)] px-3 py-1.5 text-sm text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
          {saving && <Loader2 size={14} className="animate-spin" />}Save category
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={onCancel}
          className="rounded-md px-3 py-1.5 text-sm text-foreground/70 hover:bg-foreground/10 disabled:opacity-50">
          Cancel
        </button>
      </div>
    </form>
  );
}

/** add a sound, or change one's name, emoji and volume */
function SoundForm({
  serverId,
  sound,
  categories,
  onDone,
}: {
  serverId: number;
  sound: ISoundboardSound | null;
  categories: ISoundboardCategory[];
  onDone: () => void;
}) {
  const { uploadLimits } = useInstanceConfig();
  const limits = uploadLimits.soundboard;
  const [name, setName] = useState(sound?.name ?? "");
  const [emoji, setEmoji] = useState(sound?.emoji ?? "");
  const [categoryId, setCategoryId] = useState<number | null>(sound?.categoryId ?? null);
  const selectedCategoryId = categories.some((category) => category.id === categoryId) ? categoryId : null;
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [volume, setVolume] = useState([sound?.volume ?? 100]);
  const [file, setFile] = useState<{ file: File; durationMs: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const choose = async (chosen: File) => {
    setError(null);
    setFile(null);
    const extension = chosen.name.split(".").pop()?.toLowerCase() ?? "";
    if (!limits.audioExtensions.includes(extension)) {
      setError(`Choose a ${limits.audioExtensions.join(", ")} file.`);
      return;
    }
    if (chosen.size > limits.maxFileSizeBytes) {
      setError(`Sounds can be at most ${limits.maxFileSizeBytes / 1024 / 1024} MB.`);
      return;
    }
    setChecking(true);
    try {
      const durationMs = await measureDuration(chosen);
      if (durationMs > limits.maxDurationMs) {
        setError(
          `That sound is ${seconds(durationMs)} long; sounds can be at most ${limits.maxDurationMs / 1000} seconds.`,
        );
        return;
      }
      setFile({ file: chosen, durationMs: Math.max(1, durationMs) });
      if (!name.trim()) setName(chosen.name.replace(/\.[^.]+$/, "").slice(0, MAX_SOUNDBOARD_NAME_LENGTH));
    } catch {
      setError(
        `That file could not be decoded by your browser. Try another ${limits.audioExtensions.join(", ")} file.`,
      );
    } finally {
      setChecking(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const details = {
      name: name.trim(),
      emoji: emoji.trim() || null,
      volume: volume[0],
      categoryId: selectedCategoryId,
    };
    try {
      if (sound) {
        await api.soundboard.update(serverId, sound.id, details);
      } else {
        if (!file) throw { message: "Choose a sound file first." };
        const { media } = await uploadMediaFile(MediaType.SOUNDBOARD_SOUND, file.file, uploadLimits);
        await api.soundboard.create(serverId, { ...details, mediaId: media.id, durationMs: file.durationMs });
      }
      toast.success(sound ? "Sound saved" : "Sound added");
      onDone();
    } catch (saveError) {
      setError(message(saveError, "The sound could not be saved."));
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
        <ArrowLeft size={16} /> Back to soundboard
      </button>

      {!sound && (
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInput}
            type="file"
            accept={limits.audioExtensions.map((extension) => `.${extension}`).join(",")}
            className="hidden"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (chosen) void choose(chosen);
            }}
          />
          <button
            type="button"
            disabled={checking || saving}
            onClick={() => fileInput.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md border border-foreground/10 px-3 py-1.5 text-xs text-foreground/80 hover:bg-foreground/10 disabled:opacity-50">
            {checking ? <Loader2 size={14} className="animate-spin" /> : <FileAudio size={14} />}
            {file ? "Choose a different file" : "Choose a sound file"}
          </button>
          {file && (
            <span className="text-xs text-foreground/60">
              {file.file.name} · {seconds(file.durationMs)}
            </span>
          )}
          <p className="w-full text-[11px] text-foreground/45">
            {limits.audioExtensions.join(", ")} up to {limits.maxFileSizeBytes / 1024 / 1024} MB and{" "}
            {limits.maxDurationMs / 1000} seconds.
          </p>
        </div>
      )}

      <div className="grid grid-cols-[1fr_8rem] gap-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-semibold text-foreground/70">NAME</span>
          <Input
            value={name}
            maxLength={MAX_SOUNDBOARD_NAME_LENGTH}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="space-y-1.5">
          <span className="text-xs font-semibold text-foreground/70">EMOJI</span>
          <div className="flex items-center gap-1">
            <Popover open={emojiPickerOpen} onOpenChange={setEmojiPickerOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={saving}
                  aria-label="Choose sound emoji"
                  className="flex h-9 flex-1 items-center justify-center rounded-md border border-input bg-input-background text-xl hover:bg-foreground/10 disabled:opacity-50">
                  <SoundEmoji emoji={emoji} fallback={<Smile size={20} />} />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                collisionPadding={12}
                className="w-80 overflow-hidden border-foreground/20 bg-popover/95 p-0">
                <EmojiPickerPanel
                  onSelect={(selection) => setEmoji(reactionKey(selection))}
                  onRequestClose={() => setEmojiPickerOpen(false)}
                />
              </PopoverContent>
            </Popover>
            {emoji && (
              <button
                type="button"
                disabled={saving}
                aria-label="Remove sound emoji"
                onClick={() => setEmoji("")}
                className="rounded-md p-2 text-foreground/60 hover:bg-foreground/10 hover:text-foreground disabled:opacity-50">
                <X size={16} />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <span className="text-xs font-semibold text-foreground/70">CATEGORY</span>
        <Select
          value={selectedCategoryId === null ? "none" : String(selectedCategoryId)}
          disabled={saving}
          onValueChange={(value) => setCategoryId(value === "none" ? null : Number(value))}>
          <SelectTrigger aria-label="Category">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Uncategorized</SelectItem>
            {categories.map((category) => (
              <SelectItem key={category.id} value={String(category.id)}>
                {category.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-3">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-semibold text-foreground/70">VOLUME</span>
          <output className="text-xs tabular-nums text-foreground/50">{volume[0]}%</output>
        </div>
        <Slider value={volume} onValueChange={setVolume} min={0} max={100} step={5} aria-label="Sound volume" />
        <p className="text-[11px] text-foreground/45">How loud the sound goes out into the call.</p>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <button
        type="button"
        disabled={saving || checking || !name.trim() || (!sound && !file)}
        onClick={() => void save()}
        className="inline-flex items-center gap-1.5 rounded-md bg-[var(--button-bg)] px-3 py-2 text-sm font-medium text-[var(--button-text)] hover:opacity-90 disabled:opacity-50">
        {saving && <Loader2 size={14} className="animate-spin" />}
        {sound ? "Save sound" : "Add sound"}
      </button>
    </div>
  );
}
