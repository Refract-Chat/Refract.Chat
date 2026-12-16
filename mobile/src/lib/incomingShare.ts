import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Sharing from "expo-sharing";
import type { ResolvedSharePayload, SharePayload } from "expo-sharing";

import { ChannelType, type IChannel, type IServer } from "@refract-chat/sdk";

import type { PickedFile } from "./attachments";

/**
 * What another app shared into Refract, from the system's share sheet (the
 * expo-sharing extension on iOS, its intent filters on Android): the person
 * picks a conversation for it (ShareTargetScreen), and that conversation's
 * composer takes the text and starts the files uploading, to send as they
 * would anything else.
 */
export interface IncomingShare {
  id: string;
  /** shared text and links, one to a line */
  text: string;
  /** copies of the shared files, this app's own until it signs out */
  files: PickedFile[];
  /** files that couldn't be brought in, or more than a message takes */
  dropped: number;
}

/** as many as the photo picker takes, and an instance's default per message */
export const MAX_SHARED_FILES = 10;

const isFile = (payload: SharePayload) => payload.shareType !== "text" && payload.shareType !== "url";

/** The shared text and links, one to a line, without repeats. */
export function sharedText(payloads: readonly SharePayload[]): string {
  const lines: string[] = [];
  for (const payload of payloads) {
    if (isFile(payload)) continue;
    const value = (payload.value ?? "").trim();
    if (value && !lines.includes(value)) lines.push(value);
  }
  return lines.join("\n");
}

/**
 * Whether anything shared is a file. Only then are the payloads resolved,
 * which copies the files in but also fetches any shared link from the phone,
 * to describe it: a link alone is never fetched.
 */
export const hasSharedFiles = (payloads: readonly SharePayload[]) => payloads.some(isFile);

// what a file is, when its name doesn't say
const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "application/pdf": "pdf",
  "application/json": "json",
  "application/zip": "zip",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
};

/** A shared file's name, safe to keep, ending in an extension that says what it is. */
export function sharedFileName(
  payload: Pick<ResolvedSharePayload, "originalName" | "contentMimeType" | "mimeType">,
  index: number,
): string {
  const mimeType = (payload.contentMimeType ?? payload.mimeType ?? "").toLowerCase();
  const original = (payload.originalName ?? "").split(/[\\/]/).pop() ?? "";
  const safe = original
    .replace(/[^\w.\- ]+/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  const extension = /\.([a-z0-9]{1,8})$/i.exec(safe)?.[1]?.toLowerCase() ?? EXTENSIONS[mimeType] ?? "bin";
  const stem = (safe.replace(/\.[^.]*$/, "") || `shared-${index + 1}`).slice(0, 100);
  return `${stem}.${extension}`;
}

/** Photos an iPhone takes are HEIC, which few browsers show: they go up as JPEG, as the photo picker gives them. */
export const isHeic = (name: string) => /\.(heic|heif)$/i.test(name);

const MIME_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(EXTENSIONS).map(([mimeType, extension]) => [extension, mimeType]),
);

/** The same name, without repeating one already taken in this share. */
export function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let count = 2; taken.has(candidate.toLowerCase()); count++) {
    candidate = name.replace(/(\.[^.]*)?$/, (extension) => `-${count}${extension}`);
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

const sharedFolder = () => new Directory(Paths.cache, "shared-in");

/** Copy one shared file into this app's own cache, as the share's copies are deleted once read. */
async function keepSharedFile(
  payload: ResolvedSharePayload & { contentUri: string },
  index: number,
  folder: Directory,
  taken: Set<string>,
): Promise<PickedFile> {
  const name = sharedFileName(payload, index);
  const mimeType = (payload.contentMimeType ?? payload.mimeType ?? "").toLowerCase();
  if (isHeic(name)) {
    const context = ImageManipulator.manipulate(payload.contentUri);
    try {
      const image = await context.renderAsync();
      try {
        const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
        const jpeg = uniqueName(name.replace(/\.[^.]*$/, ".jpg"), taken);
        const target = new File(folder, jpeg);
        await new File(saved.uri).move(target);
        return { uri: target.uri, name: jpeg, mimeType: "image/jpeg", isImage: true };
      } finally {
        image.release();
      }
    } finally {
      context.release();
    }
  }
  const kept = uniqueName(name, taken);
  const target = new File(folder, kept);
  await new File(payload.contentUri).copy(target);
  const extension = kept.split(".").pop() ?? "";
  const type = mimeType && mimeType !== "application/octet-stream" ? mimeType : (MIME_TYPES[extension] ?? mimeType);
  return {
    uri: target.uri,
    name: kept,
    mimeType: type || "application/octet-stream",
    isImage: payload.shareType === "image" || type.startsWith("image/"),
  };
}

/**
 * Read what was shared into the app, if anything, and clear it, so it is
 * offered once. Null when nothing was, or this build can't take shares.
 */
export async function readIncomingShare(now = Date.now()): Promise<IncomingShare | null> {
  let payloads: SharePayload[];
  try {
    payloads = Sharing.getSharedPayloads();
  } catch {
    // a build without share-in configured has no app group to read
    return null;
  }
  if (payloads.length === 0) return null;
  const id = `share-${now}`;
  try {
    const text = sharedText(payloads);
    const files: PickedFile[] = [];
    let dropped = 0;
    if (hasSharedFiles(payloads)) {
      const resolved = await Sharing.getResolvedSharedPayloadsAsync();
      const folder = new Directory(sharedFolder(), id);
      folder.create({ idempotent: true, intermediates: true });
      const taken = new Set<string>();
      for (const [index, payload] of resolved.entries()) {
        if (payload.shareType === "text" || payload.shareType === "url" || !payload.contentUri) continue;
        if (files.length >= MAX_SHARED_FILES) {
          dropped++;
          continue;
        }
        try {
          files.push(
            await keepSharedFile(payload as ResolvedSharePayload & { contentUri: string }, index, folder, taken),
          );
        } catch (caught) {
          console.warn("couldn't keep a shared file", caught);
          dropped++;
        }
      }
    }
    return { id, text, files, dropped };
  } finally {
    try {
      Sharing.clearSharedPayloads();
    } catch {
      // nothing more to clear
    }
  }
}

/** Remove the copies of shared files, when the account signs out. */
export function clearSharedFiles() {
  try {
    const folder = sharedFolder();
    if (folder.exists) folder.delete();
  } catch (caught) {
    console.warn("couldn't clear shared files", caught);
  }
}

function deleteShareFiles(share: IncomingShare) {
  try {
    const folder = new Directory(sharedFolder(), share.id);
    if (folder.exists) folder.delete();
  } catch {
    // the cache is the system's to clear eventually
  }
}

/**
 * The share waiting for a conversation, and the conversation it was given to,
 * until that conversation's composer takes it. Held outside React: the
 * bridge that reads it and the screens that use it come and go.
 */
class IncomingShares {
  private pending: IncomingShare | null = null;
  private channelId: number | null = null;
  private listeners = new Set<() => void>();

  current = (): IncomingShare | null => this.pending;

  /** the share given to this conversation, for its composer to take */
  forChannel = (channelId: number): IncomingShare | null => (this.channelId === channelId ? this.pending : null);

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** a new share replaces one not yet given to a conversation */
  receive = (share: IncomingShare) => {
    if (this.pending && this.channelId === null) deleteShareFiles(this.pending);
    this.pending = share;
    this.channelId = null;
    this.emit();
  };

  deliver = (channelId: number) => {
    if (!this.pending) return;
    this.channelId = channelId;
    this.emit();
  };

  /** its composer has it: its files are uploading from their copies, which stay until sign-out */
  take = (id: string) => {
    if (this.pending?.id !== id) return;
    this.pending = null;
    this.channelId = null;
    this.emit();
  };

  /** not sent anywhere after all */
  discard = () => {
    if (!this.pending) return;
    deleteShareFiles(this.pending);
    this.pending = null;
    this.channelId = null;
    this.emit();
  };

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export const incomingShares = new IncomingShares();

export interface ShareTarget {
  channel: IChannel;
  title: string;
}

export interface ShareTargetSection {
  key: string;
  title: string;
  data: ShareTarget[];
}

/**
 * Where a share can go: direct messages and group chats first, then each
 * server's text channels, only those the person can post in (and attach files
 * to, when it has files), matching `query` by name.
 */
export function shareTargets({
  privateChannels,
  servers,
  channelsByServer,
  can,
  privateName,
  withFiles,
  query,
}: {
  privateChannels: readonly IChannel[];
  servers: readonly IServer[];
  channelsByServer: Record<number, { channels: IChannel[] } | undefined>;
  can: (permission: "send_messages" | "upload_files", channel: IChannel) => boolean;
  privateName: (channel: IChannel) => string;
  withFiles: boolean;
  query: string;
}): ShareTargetSection[] {
  const needle = query.trim().toLowerCase();
  const allowed = (channel: IChannel) => can("send_messages", channel) && (!withFiles || can("upload_files", channel));
  const matches = (...names: string[]) => !needle || names.some((name) => name.toLowerCase().includes(needle));

  const sections: ShareTargetSection[] = [];
  const direct = privateChannels
    .filter(allowed)
    .map((channel) => ({ channel, title: privateName(channel) }))
    .filter((target) => matches(target.title));
  if (direct.length > 0) sections.push({ key: "direct", title: "Direct messages", data: direct });
  for (const server of servers) {
    const channels = (channelsByServer[server.id]?.channels ?? [])
      .filter((channel) => channel.type !== ChannelType.SERVER_VOICE && allowed(channel))
      .map((channel) => ({ channel, title: `#${channel.name ?? "channel"}` }))
      .filter((target) => matches(target.title.slice(1), server.name));
    if (channels.length > 0) sections.push({ key: `server-${server.id}`, title: server.name, data: channels });
  }
  return sections;
}
