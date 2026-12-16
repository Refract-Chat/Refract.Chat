import { useMemo, useRef, useState } from "react";
import { Upload, Trash2, Search, Loader, FileArchive, ChevronDown, Pencil, Download } from "lucide-react";
import {
  api,
  ICustomEmoji,
  IEmojiPack,
  DEFAULT_MAX_FILE_SIZE_MB,
  MAX_EMOJI_ARCHIVE_BYTES,
  MAX_EMOJI_IMAGE_BYTES,
  MAX_EMOJI_FILES_PER_IMPORT,
  EmojiImportError,
  EMOJI_IMAGE_EXTENSIONS,
} from "@refract-chat/sdk";

import { emojiStore } from "../lib/stores/emojiStore";
import { useEmojiPacks } from "../hooks/useEmojiPacks";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { ConfirmDialog } from "./ConfirmDialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { getAssetUrl } from "../lib/media";

type ImportSummary = {
  imported: string[];
  skippedExisting: string[];
  skippedInvalid: { source: string; reason: string }[];
  packNames: string[];
};

const IMAGE_EXTENSIONS = EMOJI_IMAGE_EXTENSIONS;

// the import target select's value for "a new pack" rather than an existing one
const NEW_PACK = "new";

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
}

/**
 * Instance-wide custom emoji management.
 *
 * Takes a zip pack or a pile of images in one go - adding a few hundred emote
 * files one at a time is not a real workflow. Imports make new packs or add to
 * an existing one, and any pack can be exported as a zip that imports back.
 */
export function EmojiManager() {
  const { emojiPacks, customEmojis } = useEmojiPacks();
  const { uploadLimits } = useInstanceConfig();
  const maxFilesPerImport = uploadLimits.emoji?.maxFilesPerImport ?? MAX_EMOJI_FILES_PER_IMPORT;
  const maxArchiveBytes = uploadLimits.emoji?.maxArchiveBytes ?? MAX_EMOJI_ARCHIVE_BYTES;
  const maxImageBytes = uploadLimits.emoji?.maxImageBytes ?? MAX_EMOJI_IMAGE_BYTES;
  const [openPacks, setOpenPacks] = useState<Record<string, boolean>>({});
  const [renamingPackId, setRenamingPackId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [packToDelete, setPackToDelete] = useState<IEmojiPack | null>(null);
  const [exportingPackId, setExportingPackId] = useState<number | null>(null);

  // the pack imports are added to; none makes new packs. one deleted since
  // falls back to that rather than sending its stale id
  const [targetPackId, setTargetPackId] = useState<number | null>(null);
  const targetPack = emojiPacks.find((pack) => pack.id === targetPackId) ?? null;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const [query, setQuery] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packNameDraft, setPackNameDraft] = useState("");

  const normalizedQuery = query.trim().toLowerCase();

  const filteredPacks = useMemo(() => {
    if (!normalizedQuery) return emojiPacks;

    return emojiPacks
      .map((pack) => ({
        ...pack,
        emojis: pack.emojis.filter((emoji) => emoji.name.toLowerCase().includes(normalizedQuery)),
      }))
      .filter((pack) => pack.emojis.length > 0);
  }, [emojiPacks, normalizedQuery]);

  const handleFiles = async (files: File[]) => {
    if (files.length === 0 || isUploading) return;

    setIsUploading(true);
    setError(null);
    setSummary(null);
    const totals: ImportSummary = { imported: [], skippedExisting: [], skippedInvalid: [], packNames: [] };
    let uploadAttempted = false;

    try {
      const archives = files.filter((file) => extensionOf(file.name) === "zip");
      const images = files.filter((file) => IMAGE_EXTENSIONS.includes(extensionOf(file.name)));

      if (archives.length === 0 && images.length === 0) {
        setError("drop a .zip pack or image files (png, jpg, gif, webp)");
        return;
      }
      if (images.length > maxFilesPerImport) {
        setError(`Choose at most ${maxFilesPerImport} images per import.`);
        return;
      }
      const instanceMaximum = uploadLimits.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024;
      for (const file of [...archives, ...images]) {
        const maximum = Math.min(instanceMaximum, extensionOf(file.name) === "zip" ? maxArchiveBytes : maxImageBytes);
        if (file.size === 0 || file.size > maximum) {
          setError(
            file.size === 0
              ? `${file.name} is empty.`
              : `${file.name} exceeds the ${maximum / (1024 * 1024)} MiB limit.`,
          );
          return;
        }
      }

      // Each archive becomes its own named pack, unless a pack was chosen to add
      // to. Keep earlier results if a later request fails, since those imports
      // are already committed.
      for (const archive of archives) {
        uploadAttempted = true;
        const res = await api.emoji.importArchiveFile(archive, { filename: archive.name, packId: targetPack?.id });
        totals.imported.push(...res.imported);
        totals.skippedExisting.push(...res.skippedExisting);
        totals.skippedInvalid.push(...res.skippedInvalid);
        if (res.packName) totals.packNames.push(res.packName);
      }

      if (images.length > 0) {
        const payload = images.map((file) => ({ filename: file.name, file }));

        // loose images have no archive to name a pack after
        uploadAttempted = true;
        const res = await api.emoji.importImageFiles(
          payload,
          targetPack ? { packId: targetPack.id } : { packName: packNameDraft.trim() || undefined },
        );
        totals.imported.push(...res.imported);
        totals.skippedExisting.push(...res.skippedExisting);
        totals.skippedInvalid.push(...res.skippedInvalid);
        if (res.packName) totals.packNames.push(res.packName);
      }

      setSummary(totals);
    } catch (err: any) {
      if (err instanceof EmojiImportError) {
        totals.imported.push(...err.partialResult.imported);
        totals.skippedExisting.push(...err.partialResult.skippedExisting);
        totals.skippedInvalid.push(...err.partialResult.skippedInvalid);
        if (err.partialResult.packName) totals.packNames.push(err.partialResult.packName);
      }
      if (totals.imported.length || totals.skippedExisting.length || totals.skippedInvalid.length) setSummary(totals);
      setError(err?.response?.data?.error?.message || err?.message || "upload failed");
    } finally {
      if (uploadAttempted) {
        try {
          // A lost response can still follow a committed import.
          await emojiStore.load();
        } catch {
          setError(
            (previous) => previous || "The emoji list could not be refreshed. Refresh it to see completed imports.",
          );
        }
      }
      setIsUploading(false);
    }
  };

  const handleRenamePack = async (pack: IEmojiPack) => {
    const name = renameDraft.trim();
    setRenamingPackId(null);

    if (name.length === 0 || name === pack.name) return;

    try {
      await api.emoji.renamePack(pack.id, name);
      await emojiStore.load();
    } catch (err: any) {
      setError(err?.response?.data?.error?.message || "could not rename that pack");
    }
  };

  // the server zips the pack up; the file is named after it so it imports back as the same pack
  const handleExportPack = async (pack: IEmojiPack) => {
    setExportingPackId(pack.id);
    try {
      const archive = await api.emoji.exportPack(pack.id);
      const url = URL.createObjectURL(archive);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${pack.name}.zip`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      setError(err?.message || "could not export that pack");
    } finally {
      setExportingPackId(null);
    }
  };

  const handleDeletePack = async (pack: IEmojiPack) => {
    try {
      await api.emoji.deletePack(pack.id);
      await emojiStore.load();
    } catch (err: any) {
      setError(err?.response?.data?.error?.message || "could not delete that pack");
    }
  };

  const handleDelete = async (emoji: ICustomEmoji) => {
    try {
      await api.emoji.deleteEmoji(emoji.id);
      await emojiStore.load();
    } catch (err: any) {
      setError(err?.response?.data?.error?.message || "could not delete that emoji");
    }
  };

  const dragHasFiles = (event: React.DragEvent<HTMLDivElement>) =>
    Array.from(event.dataTransfer.types ?? []).includes("Files");

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div>
        <h2 className="text-2xl font-bold text-foreground">Emoji</h2>
        <p className="text-foreground/50 text-sm mt-1">
          {customEmojis.length} custom emoji across {emojiPacks.length} pack{emojiPacks.length === 1 ? "" : "s"}
        </p>
      </div>

      {/* import target: a whole pack, or a handful of images */}
      <div
        onDragEnter={(event) => {
          if (!dragHasFiles(event)) return;
          event.preventDefault();
          dragDepthRef.current += 1;
          setIsDragging(true);
        }}
        onDragOver={(event) => {
          if (!dragHasFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dragDepthRef.current = 0;
          setIsDragging(false);
          void handleFiles(Array.from(event.dataTransfer.files ?? []));
        }}
        onClick={() => !isUploading && fileInputRef.current?.click()}
        className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 transition-colors cursor-pointer ${
          isDragging
            ? "border-cyan-300/60 bg-cyan-500/10"
            : "border-foreground/20 bg-foreground/5 hover:bg-foreground/10"
        } ${isUploading ? "cursor-wait opacity-70" : ""}`}>
        {isUploading ? (
          <>
            <Loader size={26} className="text-cyan-200 animate-spin" />
            <p className="text-sm font-medium text-foreground">importing...</p>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 text-foreground/70">
              <FileArchive size={24} />
              <Upload size={24} />
            </div>
            <p className="text-sm font-medium text-foreground">
              {targetPack
                ? `drop a .zip pack, or images, to add to ${targetPack.name}`
                : "drop a .zip pack, or images, to import"}
            </p>
            <p className="text-xs text-foreground/50">
              png, jpg, gif or webp - named from the file, so{" "}
              <code className="text-foreground/70">5450-pepe-dab.png</code> becomes{" "}
              <code className="text-foreground/70">:pepe-dab:</code>
            </p>
          </>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={[".zip", ...EMOJI_IMAGE_EXTENSIONS.map((extension) => `.${extension}`)].join(",")}
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void handleFiles(files);
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
        <span className="shrink-0 text-xs text-foreground/50">import into</span>
        <Select
          value={targetPack ? String(targetPack.id) : NEW_PACK}
          onValueChange={(value) => setTargetPackId(value === NEW_PACK ? null : Number(value))}
          disabled={isUploading}>
          <SelectTrigger
            size="sm"
            aria-label="pack to import into"
            className="h-7 w-auto min-w-36 border-foreground/15 bg-foreground/5 text-xs text-foreground">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="border-foreground/15 bg-popover/95 text-foreground">
            <SelectItem value={NEW_PACK}>a new pack</SelectItem>
            {emojiPacks.map((pack) => (
              <SelectItem key={pack.id} value={String(pack.id)}>
                {pack.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {targetPack ? (
          <span className="text-xs text-foreground/40">names the instance already has are skipped</span>
        ) : (
          // archives are named after their file; loose images have nothing to be named after
          <input
            value={packNameDraft}
            onChange={(event) => setPackNameDraft(event.target.value)}
            placeholder="name for loose images, e.g. Wojak"
            aria-label="pack name for loose images"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/30 focus:outline-none"
          />
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {summary && (
        <div className="space-y-2 rounded-lg border border-foreground/15 bg-foreground/5 px-4 py-3 text-sm">
          <p className="text-foreground">
            added <span className="font-semibold text-cyan-200">{summary.imported.length}</span>
            {summary.packNames.length > 0 && (
              <span className="text-foreground/60"> to {Array.from(new Set(summary.packNames)).join(", ")}</span>
            )}
            {summary.skippedExisting.length > 0 && (
              <span className="text-foreground/60"> · {summary.skippedExisting.length} already present</span>
            )}
            {summary.skippedInvalid.length > 0 && (
              <span className="text-foreground/60"> · {summary.skippedInvalid.length} skipped</span>
            )}
          </p>

          {summary.imported.length > 0 && (
            <p className="break-words text-xs text-foreground/50">
              {summary.imported.map((name) => `:${name}:`).join(" ")}
            </p>
          )}

          {summary.skippedInvalid.length > 0 && (
            <ul className="space-y-0.5 text-xs text-foreground/40">
              {summary.skippedInvalid.slice(0, 5).map((skipped) => (
                <li key={skipped.source}>
                  {skipped.source} - {skipped.reason}
                </li>
              ))}
              {summary.skippedInvalid.length > 5 && <li>and {summary.skippedInvalid.length - 5} more</li>}
            </ul>
          )}
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-lg border border-foreground/15 bg-foreground/5 px-3 py-2">
          <Search size={14} className="shrink-0 text-foreground/40" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="search emoji"
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/40 focus:outline-none"
          />
        </div>

        {filteredPacks.length === 0 ? (
          <p className="py-8 text-center text-sm text-foreground/40">
            {emojiPacks.length === 0 ? "no emoji packs yet - import one above" : "nothing matches that search"}
          </p>
        ) : (
          <div className="space-y-2">
            {filteredPacks.map((pack) => {
              const isOpen = normalizedQuery.length > 0 || openPacks[pack.slug];

              return (
                <div key={pack.slug} className="overflow-hidden rounded-lg border border-foreground/10 bg-foreground/5">
                  <div className="flex items-center gap-2 px-3 py-2">
                    <button
                      type="button"
                      onClick={() => setOpenPacks((prev) => ({ ...prev, [pack.slug]: !prev[pack.slug] }))}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left">
                      <ChevronDown
                        size={14}
                        className={`shrink-0 text-foreground/40 transition-transform ${isOpen ? "" : "-rotate-90"}`}
                      />
                      {renamingPackId === pack.id ? null : (
                        <span className="truncate text-sm font-medium text-foreground">{pack.name}</span>
                      )}
                      <span className="shrink-0 text-xs text-foreground/40">{pack.emojis.length}</span>
                    </button>

                    {renamingPackId === pack.id && (
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onBlur={() => void handleRenamePack(pack)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void handleRenamePack(pack);
                          if (event.key === "Escape") setRenamingPackId(null);
                        }}
                        className="min-w-0 flex-1 rounded border border-foreground/20 bg-foreground/10 px-2 py-1 text-sm text-foreground focus:outline-none"
                      />
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setRenamingPackId(pack.id);
                        setRenameDraft(pack.name);
                      }}
                      title="rename pack"
                      className="shrink-0 text-foreground/30 transition-colors hover:text-foreground">
                      <Pencil size={13} />
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleExportPack(pack)}
                      disabled={exportingPackId !== null}
                      title={`export the ${pack.name} pack as a .zip`}
                      aria-label={`export ${pack.name}`}
                      className="shrink-0 text-foreground/30 transition-colors hover:text-foreground disabled:cursor-wait">
                      {exportingPackId === pack.id ? (
                        <Loader size={13} className="animate-spin" />
                      ) : (
                        <Download size={13} />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setPackToDelete(pack)}
                      title={`delete the ${pack.name} pack and its ${pack.emojis.length} emoji`}
                      className="shrink-0 text-foreground/30 transition-colors hover:text-rose-400">
                      <Trash2 size={14} />
                    </button>
                  </div>

                  {isOpen && (
                    <div className="grid grid-cols-2 gap-2 border-t border-foreground/10 p-2 sm:grid-cols-3">
                      {pack.emojis.map((emoji) => (
                        <div
                          key={emoji.id}
                          className="group flex items-center gap-2 rounded-lg border border-foreground/10 bg-foreground/5 px-2 py-1.5">
                          <img
                            src={getAssetUrl(emoji.media) || undefined}
                            alt={`:${emoji.name}:`}
                            loading="lazy"
                            className="h-7 w-7 shrink-0 object-contain"
                          />
                          <span className="flex-1 truncate text-xs text-foreground/70" title={`:${emoji.name}:`}>
                            :{emoji.name}:
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDelete(emoji)}
                            title={`delete :${emoji.name}:`}
                            className="shrink-0 text-foreground/30 opacity-0 transition-all hover:text-rose-400 group-hover:opacity-100">
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={packToDelete !== null}
        onOpenChange={(open) => !open && setPackToDelete(null)}
        title={`Delete ${packToDelete?.name ?? "this pack"}?`}
        description={`This deletes its ${packToDelete?.emojis.length ?? 0} emoji, their image files and every reaction that used them.`}
        onConfirm={() => packToDelete && void handleDeletePack(packToDelete)}
      />
    </div>
  );
}
