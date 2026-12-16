// helpers for collecting message attachments from file pickers, drops and pastes

import {
  DEFAULT_ATTACHMENT_EXTENSIONS,
  DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_IMAGE_EXTENSIONS,
  DEFAULT_PROFILE_AVATAR_MAX_KB,
  DEFAULT_PROFILE_BANNER_MAX_KB,
  DEFAULT_PROFILE_BACKGROUND_MAX_KB,
  DEFAULT_PROFILE_CSS_MAX_BYTES,
  MAX_SOUNDBOARD_SOUND_BYTES,
  MAX_SOUNDBOARD_SOUND_DURATION_MS,
  MAX_SOUNDBOARD_SOUNDS_PER_SERVER,
  SOUNDBOARD_AUDIO_EXTENSIONS,
  type IProfileLimits,
  type IUploadLimits,
} from "@refract-chat/sdk";

/**
 * What the instance accepts, as reported by GET /instance.
 *
 * The server is the authority here - these values only exist so the client can
 * reject a file before spending an upload round trip on it, and so the ui can
 * name the real limits. Used as a fallback when an instance does not report
 * its rules.
 */
export const FALLBACK_UPLOAD_LIMITS: IUploadLimits = {
  attachmentExtensions: DEFAULT_ATTACHMENT_EXTENSIONS,
  imageExtensions: DEFAULT_IMAGE_EXTENSIONS,
  maxAttachmentsPerMessage: DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
  maxFileSizeBytes: DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024,
  soundboard: {
    audioExtensions: SOUNDBOARD_AUDIO_EXTENSIONS,
    maxDurationMs: MAX_SOUNDBOARD_SOUND_DURATION_MS,
    maxFileSizeBytes: MAX_SOUNDBOARD_SOUND_BYTES,
    maxSoundsPerServer: MAX_SOUNDBOARD_SOUNDS_PER_SERVER,
  },
};

/** profile limits for an instance that does not report its own: the SDK's defaults */
export const FALLBACK_PROFILE_LIMITS: IProfileLimits = {
  avatarMaxBytes: DEFAULT_PROFILE_AVATAR_MAX_KB * 1024,
  bannerMaxBytes: DEFAULT_PROFILE_BANNER_MAX_KB * 1024,
  backgroundMaxBytes: DEFAULT_PROFILE_BACKGROUND_MAX_KB * 1024,
  animatedImages: true,
  customCss: { enabled: true, maxBytes: DEFAULT_PROFILE_CSS_MAX_BYTES },
};

export function getMaxFileSizeBytes(limits: IUploadLimits): number {
  const bytes = limits.maxFileSizeBytes;
  return Number.isSafeInteger(bytes) && bytes! > 0 ? bytes! : DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024;
}

const FILE_SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * A byte count in the largest unit that keeps it at 1 or more: 512 B, 12.5 KB,
 * 4.2 MB, 1.5 GB. Counted in 1024s like the upload limits, so a file at the
 * limit reads the same as the limit. Trailing zeros are dropped (2 MB, not 2.0 MB).
 */
export function formatFileSize(bytes: number, fractionDigits = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";

  let unit = 0;
  let value = bytes;
  while (value >= 1024 && unit < FILE_SIZE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const scale = 10 ** (unit === 0 ? 0 : fractionDigits);
  let rounded = Math.round(value * scale) / scale;
  // 1023.96 KB rounds to 1024 KB, which reads better as the next unit up
  if (rounded >= 1024 && unit < FILE_SIZE_UNITS.length - 1) {
    unit += 1;
    rounded = Math.round((value / 1024) * scale) / scale;
  }
  return `${rounded} ${FILE_SIZE_UNITS[unit]}`;
}

export function formatFileSizeLimit(limits: IUploadLimits): string {
  // two places: a limit should read as close as possible to what is enforced
  return formatFileSize(getMaxFileSizeBytes(limits), 2);
}

/** Shared by avatar, banner and message uploads before reading or sending bytes. */
export function uploadFileSizeError(file: File, limits: IUploadLimits): string | null {
  if (file.size === 0) return `${file.name || "This file"} is empty. Choose a file with content.`;
  if (file.size > getMaxFileSizeBytes(limits))
    return `${file.name || "This file"} exceeds the ${formatFileSizeLimit(limits)} limit per file. Choose a smaller file.`;
  return null;
}

// pasted/dropped clipboard files often arrive unnamed, so fall back to the mime type
const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "application/json": "json",
  "text/csv": "csv",
  "application/zip": "zip",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
};

/** how a message attachment is shown: a preview, a player, or a file to download */
export type AttachmentKind = "image" | "video" | "audio" | "file";

// Formats a browser may play. Whether one actually does depends on the browser
// and on the codecs inside (an .mkv is only a container), and canPlayType is no
// guide: Chrome answers "" for video/quicktime yet plays H.264 .mov files. So
// these are offered as players, and one the browser refuses becomes a download.
const PLAYABLE_TYPES: Record<string, { kind: "video" | "audio"; mimeType: string }> = {
  mp4: { kind: "video", mimeType: "video/mp4" },
  m4v: { kind: "video", mimeType: "video/mp4" },
  webm: { kind: "video", mimeType: "video/webm" },
  mkv: { kind: "video", mimeType: "video/x-matroska" },
  mov: { kind: "video", mimeType: "video/quicktime" },
  ogv: { kind: "video", mimeType: "video/ogg" },
  mp3: { kind: "audio", mimeType: "audio/mpeg" },
  wav: { kind: "audio", mimeType: "audio/wav" },
  ogg: { kind: "audio", mimeType: "audio/ogg" },
  oga: { kind: "audio", mimeType: "audio/ogg" },
  opus: { kind: "audio", mimeType: "audio/ogg" },
  flac: { kind: "audio", mimeType: "audio/flac" },
  m4a: { kind: "audio", mimeType: "audio/mp4" },
  aac: { kind: "audio", mimeType: "audio/aac" },
  weba: { kind: "audio", mimeType: "audio/webm" },
  mka: { kind: "audio", mimeType: "audio/x-matroska" },
};
const PREVIEWABLE_IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif"]);

export function attachmentKind(extension: string | null | undefined): AttachmentKind {
  const normalized = extension?.toLowerCase() ?? "";
  if (PREVIEWABLE_IMAGES.has(normalized)) return "image";
  return PLAYABLE_TYPES[normalized]?.kind ?? "file";
}

/** a PDF, which opens in the app's own viewer (PdfViewer) rather than only downloading */
export function isPdfAttachment(extension: string | null | undefined): boolean {
  return extension?.toLowerCase() === "pdf";
}

/** a video larger than this is not fetched just for being scrolled past; it waits for Play */
export const VIDEO_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Whether an attachment is fetched and shown as soon as it scrolls into view:
 * images, and videos small enough to show a frame of without a large download.
 */
export function previewsInline(kind: AttachmentKind, size: number | null | undefined): boolean {
  if (kind === "image") return true;
  return kind === "video" && typeof size === "number" && size > 0 && size <= VIDEO_PREVIEW_MAX_BYTES;
}

/**
 * The type a downloaded audio or video attachment is played as. The server
 * sends the less common ones (mov, mkv and others) as octet-stream, which a
 * <video> element refuses, so the blob is retyped from its extension.
 */
export function playableMimeType(extension: string | null | undefined): string | null {
  return PLAYABLE_TYPES[extension?.toLowerCase() ?? ""]?.mimeType ?? null;
}

export function getFileExtension(filename: string): string | null {
  const lastDotIndex = filename.lastIndexOf(".");
  if (lastDotIndex === -1 || lastDotIndex === filename.length - 1) return null;
  return filename.slice(lastDotIndex + 1).toLowerCase();
}

// clipboard screenshots come through as a File with no usable name, so give
// them one the server can derive an extension from
function withUsableFilename(file: File): File {
  if (file.name && getFileExtension(file.name)) return file;

  const mimeExtension = EXTENSION_BY_MIME_TYPE[file.type.toLowerCase()];
  const fallbackExtension = file.type
    .split("/")[1]
    ?.replace(/[^a-z0-9]/gi, "")
    ?.toLowerCase();
  const extension = mimeExtension || fallbackExtension;
  if (!extension) return file;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return new File([file], `pasted-${stamp}.${extension}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

/**
 * Pull real files out of a drop or paste event.
 *
 * `items` is preferred over `files` because it distinguishes a dragged file
 * from dragged text, and it is the only source for clipboard screenshots.
 */
export function filesFromDataTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];

  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (items.length > 0) {
    const files = items
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);

    if (files.length > 0) return files.map(withUsableFilename);
  }

  return Array.from(dataTransfer.files ?? []).map(withUsableFilename);
}

/**
 * Images read from the async clipboard API, as files to attach, named as a
 * pasted screenshot is. The API offers only images, never copied files.
 */
export async function filesFromClipboardItems(
  items: readonly Pick<ClipboardItem, "types" | "getType">[],
): Promise<File[]> {
  const files: File[] = [];
  for (const item of items) {
    const type = item.types.find((candidate) => candidate.startsWith("image/"));
    if (!type) continue;
    const blob = await item.getType(type);
    files.push(withUsableFilename(new File([blob], "", { type })));
  }
  return files;
}

export function dataTransferHasFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

// browsers hand an image dragged out of a message over as a file, so dropping
// it back on the chat would upload a second copy. drags that start on this page
// carry a type of their own to tell them apart; it is unique to the page load,
// so an image dragged across from another Refract window still attaches
const PAGE_DRAG_TYPE = `application/x-refract-page-drag-${Math.random().toString(36).slice(2)}`;

/** Tag a drag as starting on this page. Only takes effect during dragstart. */
export function markPageDrag(dataTransfer: DataTransfer | null) {
  dataTransfer?.setData(PAGE_DRAG_TYPE, "1");
}

export function isPageDrag(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types ?? []).includes(PAGE_DRAG_TYPE);
}

export type AttachmentSelection = {
  accepted: File[];
  rejectedNames: string[];
  oversizedNames: string[];
  emptyNames: string[];
  overflowCount: number;
  limits: IUploadLimits;
};

/**
 * Split a batch of candidate files into what can be attached and what cannot,
 * so the caller can surface a reason instead of silently dropping files.
 */
export function selectAttachableFiles(
  files: File[],
  currentAttachmentCount: number,
  limits: IUploadLimits,
): AttachmentSelection {
  const rejectedNames: string[] = [];
  const oversizedNames: string[] = [];
  const emptyNames: string[] = [];
  const allowed: File[] = [];

  files.forEach((file) => {
    const extension = getFileExtension(file.name);
    if (!extension || !limits.attachmentExtensions.includes(extension)) {
      rejectedNames.push(file.name || "unnamed file");
      return;
    }
    if (file.size === 0) {
      emptyNames.push(file.name || "unnamed file");
      return;
    }
    if (file.size > getMaxFileSizeBytes(limits)) {
      oversizedNames.push(file.name || "unnamed file");
      return;
    }
    allowed.push(file);
  });

  const remainingSlots = Math.max(0, limits.maxAttachmentsPerMessage - currentAttachmentCount);

  return {
    accepted: allowed.slice(0, remainingSlots),
    rejectedNames,
    oversizedNames,
    emptyNames,
    overflowCount: allowed.length - Math.min(allowed.length, remainingSlots),
    limits,
  };
}

export function describeAttachmentRejection(selection: AttachmentSelection): string | null {
  const reasons: string[] = [];

  if (selection.rejectedNames.length > 0) {
    const names = selection.rejectedNames.slice(0, 3).join(", ");
    const more = selection.rejectedNames.length > 3 ? ` and ${selection.rejectedNames.length - 3} more` : "";
    reasons.push(`unsupported file type: ${names}${more}`);
  }

  if (selection.overflowCount > 0) {
    reasons.push(`only ${selection.limits.maxAttachmentsPerMessage} attachments per message`);
  }

  if (selection.oversizedNames.length > 0)
    reasons.push(
      `maximum ${formatFileSizeLimit(selection.limits)} per file: ${selection.oversizedNames.slice(0, 3).join(", ")}`,
    );
  if (selection.emptyNames.length > 0)
    reasons.push(`empty files cannot be uploaded: ${selection.emptyNames.slice(0, 3).join(", ")}`);

  return reasons.length > 0 ? reasons.join(" · ") : null;
}
