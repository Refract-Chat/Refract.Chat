import { Directory, File, Paths } from "expo-file-system";

/**
 * What the app keeps on disk between launches, so the next start can show it
 * before the network answers. Each kind of data has a folder of its own:
 *
 *   data/instances/<instance>/<kind>/        what every account on an instance sees (the emoji catalogue)
 *   data/accounts/<instance>/<user>/<kind>/  what only that account may see (history, private attachments)
 *
 * Account folders are deleted at sign-out (`clearAccountCaches`). JSON read and
 * written often goes through `jsonCache`, which keeps it in memory too; pictures
 * and thumbnails are written into `file(key)` with expo-file-system's own
 * download or copy. It is a cache: the system may clear it, the Storage page
 * purges it and old files expire (`purgeCaches`), so everything in it must be
 * possible to fetch again.
 */

export interface CacheOwner {
  instanceUrl: string;
  /** set for what only this account may see */
  userId?: number;
}

/** An owner that is one account, for what only it may see. */
export type AccountOwner = Required<CacheOwner>;

export interface DiskCache {
  /** the kind's folder, which may not exist until something is written */
  folder: Directory;
  file(key: string): File;
  /** null when there is nothing usable: missing, or unreadable (which is removed) */
  readJson<T>(key: string): Promise<T | null>;
  writeJson(key: string, value: unknown): Promise<void>;
  remove(key: string): void;
  clear(): void;
}

const root = () => new Directory(Paths.cache, "data");
const instancesRoot = () => new Directory(root(), "instances");
const accountsRoot = () => new Directory(root(), "accounts");

/** A single path segment, which can never climb out of its folder. */
const segment = (value: string) => value.replace(/[^\w.\- ]+/g, "_").replace(/^\.+/, "_");

// moved on at sign-out: account caches made before it write nothing more, so a
// write still on its way can't bring a signed-out account's folder back
let accountGeneration = 0;

export function diskCache(kind: string, owner: CacheOwner): DiskCache {
  const instance = segment(owner.instanceUrl);
  const folder =
    owner.userId === undefined
      ? new Directory(instancesRoot(), instance, segment(kind))
      : new Directory(accountsRoot(), instance, String(owner.userId), segment(kind));
  const file = (key: string) => new File(folder, segment(key));
  const generation = accountGeneration;
  const signedOut = () => owner.userId !== undefined && generation !== accountGeneration;

  return {
    folder,
    file,
    async readJson<T>(key: string) {
      const entry = file(key);
      try {
        return entry.exists ? (JSON.parse(await entry.text()) as T) : null;
      } catch {
        try {
          if (entry.exists) entry.delete();
        } catch {
          // fetched again either way
        }
        return null;
      }
    },
    async writeJson(key: string, value: unknown) {
      if (signedOut()) return;
      folder.create({ idempotent: true, intermediates: true });
      // written beside it and moved over it, so a reader never finds half a file
      const target = file(key);
      const partial = new File(folder, `${target.name}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
      try {
        await partial.write(JSON.stringify(value));
        // moving points `partial` at the target, so it is only removed on failure
        await partial.move(target, { overwrite: true });
      } catch (error) {
        if (partial.exists) partial.delete();
        throw error;
      }
    },
    remove(key: string) {
      const entry = file(key);
      if (entry.exists) entry.delete();
    },
    clear() {
      if (folder.exists) folder.delete();
    },
  };
}

export interface JsonCache<T> {
  /** what memory holds, for a first render that doesn't wait */
  peek(key: string): T | undefined;
  /** memory, else disk */
  get(key: string): Promise<T | null>;
  /** memory now, disk a moment after the last change */
  set(key: string, value: T): void;
}

const WRITE_DELAY_MS = 1000;
// the most entries of one kind held in memory, the least recently used dropped first
const MEMORY_KEYS = 50;

// one per kind and owner, so every screen shares what is in memory
const jsonCaches = new Map<string, { account: boolean; cache: JsonCache<unknown>; forget: () => void }>();

/** JSON read and written often (a channel's messages, the conversation lists), held in memory as well as on disk. */
export function jsonCache<T>(kind: string, owner: CacheOwner): JsonCache<T> {
  const id = [kind, owner.instanceUrl, owner.userId ?? ""].join("\0");
  const existing = jsonCaches.get(id);
  if (existing) return existing.cache as JsonCache<T>;

  const disk = diskCache(kind, owner);
  const memory = new Map<string, T>();
  const writes = new Map<string, ReturnType<typeof setTimeout>>();
  const remember = (key: string, value: T) => {
    memory.delete(key);
    memory.set(key, value);
    if (memory.size > MEMORY_KEYS) memory.delete(memory.keys().next().value!);
  };

  const cache: JsonCache<T> = {
    peek(key) {
      const value = memory.get(key);
      if (value !== undefined) remember(key, value);
      return value;
    },
    async get(key) {
      const held = cache.peek(key);
      if (held !== undefined) return held;
      const read = await disk.readJson<T>(key);
      // one set while this was reading is newer
      if (read !== null && !memory.has(key)) remember(key, read);
      return memory.get(key) ?? read;
    },
    set(key, value) {
      remember(key, value);
      clearTimeout(writes.get(key));
      writes.set(
        key,
        setTimeout(() => {
          writes.delete(key);
          void disk.writeJson(key, value).catch(() => undefined);
        }, WRITE_DELAY_MS),
      );
    },
  };
  const forget = () => {
    writes.forEach(clearTimeout);
    writes.clear();
    memory.clear();
  };
  jsonCaches.set(id, { account: owner.userId !== undefined, cache: cache as JsonCache<unknown>, forget });
  return cache;
}

/** Forget everything kept for any account, at sign-out. */
export function clearAccountCaches(): void {
  accountGeneration += 1;
  for (const [id, entry] of jsonCaches) {
    if (!entry.account) continue;
    entry.forget();
    jsonCaches.delete(id);
  }
  const folder = accountsRoot();
  if (folder.exists) folder.delete();
}

export interface CacheUsage {
  kind: string;
  files: number;
  bytes: number;
}

const folders = (parent: Directory) =>
  parent.exists ? parent.list().filter((entry): entry is Directory => entry instanceof Directory) : [];
const filesIn = (folder: Directory): File[] =>
  folder.list().flatMap((entry) => (entry instanceof File ? [entry] : filesIn(entry)));

/** Every kind's folders, for every instance and account. */
function kindFolders(): { kind: string; folder: Directory }[] {
  const found: { kind: string; folder: Directory }[] = [];
  for (const instance of folders(instancesRoot())) {
    for (const kind of folders(instance)) found.push({ kind: kind.name, folder: kind });
  }
  for (const instance of folders(accountsRoot())) {
    for (const user of folders(instance)) {
      for (const kind of folders(user)) found.push({ kind: kind.name, folder: kind });
    }
  }
  return found;
}

/** How much each kind of data takes, across instances and accounts. */
export function cacheUsage(): CacheUsage[] {
  const usage = new Map<string, CacheUsage>();
  for (const { kind, folder } of kindFolders()) {
    const entry = usage.get(kind) ?? { kind, files: 0, bytes: 0 };
    for (const file of filesIn(folder)) {
      entry.files += 1;
      entry.bytes += file.size;
    }
    usage.set(kind, entry);
  }
  return [...usage.values()];
}

/**
 * Remove what was last written before `before` (ms since the epoch), or
 * everything, memory included, when it is null.
 */
export function purgeCaches(before: number | null): void {
  if (before === null) {
    for (const entry of jsonCaches.values()) entry.forget();
    const folder = root();
    if (folder.exists) folder.delete();
    return;
  }
  for (const { folder } of kindFolders()) {
    for (const file of filesIn(folder)) {
      if ((file.lastModified ?? 0) < before) file.delete();
    }
  }
}
