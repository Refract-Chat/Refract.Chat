import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { IMedia } from "@refract-chat/sdk";

import { formatBytes, resolveMediaUrl } from "./media";

/**
 * Fetching a sent attachment to keep or to hand on. Saving asks for a folder
 * first (the system's folder picker: the storage access framework on Android,
 * Files on iOS) and downloads straight into it; sharing downloads into the
 * cache and opens the share sheet. Either reports its progress, shown on the
 * attachment, and can be stopped. One download runs per attachment at a time.
 */

export type DownloadPurpose = "save" | "share";

export interface AttachmentDownload {
  purpose: DownloadPurpose;
  received: number;
  /** null when the instance didn't say how big it is */
  total: number | null;
}

/** Where a saved attachment went, as the person would know it. */
export interface SavedAttachment {
  name: string;
  /** null when the folder is only known by a storage provider's id */
  folder: string | null;
}

interface Running {
  state: AttachmentDownload;
  stop: () => void;
  stopped: boolean;
}

const running = new Map<string, Running>();
const listeners = new Set<() => void>();
// a folder picker is open: a second tap mustn't open another
let choosing = false;

function publish() {
  for (const listener of listeners) listener();
}

export function subscribeDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The download under way for this attachment, by its guid; null when there is none. */
export function attachmentDownload(guid: string): AttachmentDownload | null {
  return running.get(guid)?.state ?? null;
}

const VERB: Record<DownloadPurpose, string> = { save: "Downloading", share: "Preparing to share" };

/** How far it has got: "Downloading 12.3 MB of 30.0 MB". */
export function downloadProgress(download: AttachmentDownload): string {
  const received = formatBytes(download.received) || "0 B";
  const total = download.total ? ` of ${formatBytes(download.total)}` : "";
  return `${VERB[download.purpose]} ${received}${total}`;
}

/** Stop a download, removing what it had written. */
export function cancelAttachmentDownload(guid: string) {
  const job = running.get(guid);
  if (!job) return;
  job.stopped = true;
  job.stop();
}

/** Stop every download, when the account signs out: they were fetched with its session. */
export function cancelAttachmentDownloads() {
  for (const guid of [...running.keys()]) cancelAttachmentDownload(guid);
}

/**
 * The name it was sent with, made safe for a file system, keeping its
 * extension (or the attachment's own, for a name without one).
 */
export function attachmentFilename(media: Pick<IMedia, "filename" | "extension">): string {
  const sent = (media.filename ?? "")
    .replace(/[^\w.\- ]+/g, "_")
    .replace(/^[. ]+/, "")
    .trim();
  const own = /\.([a-z0-9]{1,8})$/i.exec(sent);
  const extension = own?.[1] ?? (media.extension ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 8);
  const stem = (own ? sent.slice(0, own.index) : sent).trim() || "attachment";
  return extension ? `${stem.slice(0, 100)}.${extension}` : stem.slice(0, 100);
}

// folders whose own name isn't the one the Files app shows
const FOLDER_NAMES = new Map<string, string | null>([
  ["com~apple~CloudDocs", "iCloud Drive"],
  // the top of On My iPhone (or iPad)
  ["File Provider Storage", null],
]);

/**
 * The last part of a file's or folder's address, as the person would know it.
 * Android's local storage names a document by its path on the volume
 * ("primary:Download/Refract/report.pdf"); other providers by an id that
 * means nothing to a person, which gives null.
 */
export function displayName(uri: string): string | null {
  const last = uri.replace(/\/+$/, "").split("/").pop() ?? "";
  let decoded: string;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    return null;
  }
  const name = decoded.split(/[/:]/).pop()?.trim();
  if (!name || /[=;]/.test(name) || /^\d+$/.test(name)) return null;
  return FOLDER_NAMES.has(name) ? (FOLDER_NAMES.get(name) ?? null) : name;
}

/** The session goes only to the instance, never to a host it links to. */
function sessionHeaders(instanceUrl: string, token: string | null, url: string) {
  return token && url.startsWith(`${instanceUrl}/`) ? { Authorization: `Bearer ${token}` } : undefined;
}

function sentUrl(instanceUrl: string, media: IMedia): string {
  const url = resolveMediaUrl(instanceUrl, media.url);
  if (!url) throw new Error("This attachment has no address.");
  if (!/^https?:/i.test(url)) throw new Error("This file hasn't been sent yet.");
  return url;
}

// Android's folder picker says ERR_PICKER_CANCELLED when closed; iOS's ERR_FILE_PICKING_CANCELLED
const pickerClosed = (caught: unknown) =>
  /^ERR_(PICKER|FILE_PICKING)_CANCELLED$/.test((caught as { code?: unknown } | null)?.code?.toString() ?? "");

/** A file in the folder that nothing there is called yet. */
function freshFile(folder: Directory, name: string): File {
  // the storage access framework creates the document, numbering the name when
  // it is taken; any other type would have it add that type's extension
  if (folder.uri.startsWith("content:")) return folder.createFile(name, "application/octet-stream");
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let copy = 0; copy < 1000; copy++) {
    const file = new File(folder, copy ? `${stem} (${copy})${extension}` : name);
    if (!file.exists) return file;
  }
  return new File(folder, `${stem} (${Date.now()})${extension}`);
}

function remove(file: File) {
  try {
    if (file.exists) file.delete();
  } catch {
    // the failed download is the error worth reporting
  }
}

/** Download into the file given, published as the attachment's download; null when stopped. */
async function download(
  media: IMedia,
  purpose: DownloadPurpose,
  url: string,
  headers: Record<string, string> | undefined,
  target: File,
): Promise<File | null> {
  const job: Running = {
    state: { purpose, received: 0, total: media.size || null },
    stop: () => undefined,
    stopped: false,
  };
  running.set(media.guid, job);
  publish();
  try {
    const task = File.createDownloadTask(url, target, {
      headers,
      onProgress: ({ bytesWritten, totalBytes }) => {
        if (job.stopped) return;
        job.state = { purpose, received: bytesWritten, total: totalBytes > 0 ? totalBytes : media.size || null };
        publish();
      },
    });
    job.stop = () => task.cancel();
    const file = await task.downloadAsync();
    // only a paused task gives none, and these are never paused
    if (!file) remove(target);
    return file;
  } catch (caught) {
    // a download cut off part way would otherwise be left where it was going, broken
    remove(target);
    if (job.stopped) return null;
    throw caught;
  } finally {
    if (running.get(media.guid) === job) running.delete(media.guid);
    publish();
  }
}

/**
 * Ask where to save an attachment, then download it there. Resolves to where
 * it went, or null when the picker was closed, the download was stopped, or
 * this attachment is already downloading.
 */
export async function saveAttachment(
  instanceUrl: string,
  token: string | null,
  media: IMedia,
): Promise<SavedAttachment | null> {
  const url = sentUrl(instanceUrl, media);
  if (choosing || running.has(media.guid)) return null;
  choosing = true;
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch (caught) {
    if (pickerClosed(caught)) return null;
    throw caught;
  } finally {
    choosing = false;
  }
  if (running.has(media.guid)) return null;
  const target = freshFile(folder, attachmentFilename(media));
  const file = await download(media, "save", url, sessionHeaders(instanceUrl, token, url), target);
  if (!file) return null;
  return { name: displayName(file.uri) ?? attachmentFilename(media), folder: displayName(folder.uri) };
}

// inside the folder the account's other fetched attachments are kept in, removed at sign-out
const shareFolder = (guid: string) => new Directory(Paths.cache, "attachments", "files", guid.replace(/[^\w-]+/g, "_"));

/**
 * Download an attachment into the cache under the name it was sent with, and
 * hand it to the share sheet. One already fetched whole is shared again
 * without downloading it a second time.
 */
export async function shareAttachment(instanceUrl: string, token: string | null, media: IMedia): Promise<void> {
  const url = sentUrl(instanceUrl, media);
  if (running.has(media.guid)) return;
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
  const folder = shareFolder(media.guid);
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, attachmentFilename(media));
  const kept = target.exists && !!media.size && target.size === media.size;
  const file = kept ? target : await download(media, "share", url, sessionHeaders(instanceUrl, token, url), target);
  if (!file) return;
  await Sharing.shareAsync(file.uri, { dialogTitle: media.filename ?? undefined });
}
