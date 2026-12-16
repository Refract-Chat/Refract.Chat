import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import { MediaType } from "@refract-chat/sdk";

import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { describeAttachmentRejection, filesFromDataTransfer, selectAttachableFiles } from "../lib/attachments";
import { uploadMediaFile } from "../lib/media";

export type PastedFile = { file: File; previewUrl: string | null };

/**
 * Files pasted into a small reply box - the profile card, a message toast -
 * held until the message is sent.
 *
 * These boxes float over a channel whose composer also takes window pastes, so
 * a paste carrying files is claimed here; a text paste falls through to the
 * input as usual.
 */
export function usePastedAttachments({ disabled = false }: { disabled?: boolean } = {}) {
  const { uploadLimits } = useInstanceConfig();
  const [attachments, setAttachments] = useState<PastedFile[]>([]);
  const [rejection, setRejection] = useState<string | null>(null);

  // previews are object urls; free whatever is still attached on unmount
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  useEffect(
    () => () => attachmentsRef.current.forEach(({ previewUrl }) => previewUrl && URL.revokeObjectURL(previewUrl)),
    [],
  );

  const add = (files: File[]) => {
    if (disabled || files.length === 0) return;
    const selection = selectAttachableFiles(files, attachmentsRef.current.length, uploadLimits);
    setRejection(describeAttachmentRejection(selection));
    const accepted = selection.accepted.map((file) => ({
      file,
      previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
    }));
    attachmentsRef.current = [...attachmentsRef.current, ...accepted];
    setAttachments(attachmentsRef.current);
  };

  /** true when the paste carried files and was taken */
  const handlePaste = (event: React.ClipboardEvent<HTMLElement>): boolean => {
    if (disabled || event.defaultPrevented) return false;
    const files = filesFromDataTransfer(event.clipboardData);
    if (files.length === 0) return false;

    event.preventDefault();
    add(files);
    return true;
  };

  const remove = (index: number) => {
    const removed = attachmentsRef.current[index];
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    setAttachments((previous) => previous.filter((_, position) => position !== index));
  };

  const clear = useCallback(() => {
    attachmentsRef.current.forEach(({ previewUrl }) => previewUrl && URL.revokeObjectURL(previewUrl));
    setAttachments([]);
    setRejection(null);
  }, []);

  /** upload everything attached, in order; undefined when nothing is */
  const upload = async (): Promise<number[] | undefined> => {
    if (attachmentsRef.current.length === 0) return undefined;
    const mediaIds: number[] = [];
    for (const { file } of attachmentsRef.current) {
      const uploaded = await uploadMediaFile(MediaType.MESSAGE_ATTACHMENT, file, uploadLimits);
      mediaIds.push(uploaded.media.id);
    }
    return mediaIds;
  };

  return {
    attachments,
    /** why some pasted files were not attached, if any were refused */
    rejection,
    clearRejection: () => setRejection(null),
    add,
    handlePaste,
    remove,
    clear,
    upload,
  };
}

/** Thumbnails of the pasted files, each with a remove button. */
export function PastedAttachmentChips({
  attachments,
  onRemove,
  disabled = false,
  size = "md",
  className = "",
}: {
  attachments: PastedFile[];
  onRemove: (index: number) => void;
  disabled?: boolean;
  /** sm fits beside a single-line input: thumbnails only, file names on hover */
  size?: "sm" | "md";
  className?: string;
}) {
  const small = size === "sm";

  if (attachments.length === 0) return null;

  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {attachments.map(({ file, previewUrl }, index) => (
        <div
          key={previewUrl ?? `${file.name}-${index}`}
          className={`relative flex shrink-0 items-center gap-1.5 rounded border border-border bg-muted ${
            small ? "h-7 w-7 justify-center" : "h-12 max-w-[8rem] px-1.5"
          }`}
          title={file.name}>
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={file.name}
              className={`rounded object-cover ${small ? "h-6 w-6" : "h-10 w-10"}`}
            />
          ) : (
            <>
              <FileText size={small ? 14 : 16} className="shrink-0 text-muted-foreground" />
              {!small && <span className="truncate text-[10px] text-foreground/80">{file.name}</span>}
            </>
          )}
          <button
            type="button"
            onClick={() => onRemove(index)}
            disabled={disabled}
            aria-label={`Remove ${file.name}`}
            className="absolute -right-1.5 -top-1.5 rounded-full bg-background p-0.5 text-muted-foreground shadow hover:text-foreground">
            <X size={10} />
          </button>
        </div>
      ))}
    </div>
  );
}
