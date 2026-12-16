import { randomUUID } from "node:crypto";
import { RedisStorage } from "./redis";

/**
 * Cached permission masks, keyed by the revisions they were calculated at.
 *
 * Invalidating a server, a member or a channel only replaces its revision:
 * entries under the old one are never read again and expire on their own, so
 * nothing is deleted and nothing is scanned for. A calculation that an
 * invalidation overtook writes under the revision it started from, where no
 * reader looks, and is told it was overtaken so it doesn't answer with it.
 */
const ENTRY_TTL_SECONDS = 24 * 60 * 60;
// Outlives every entry: once a revision lapses, readers look under the empty revision, and
// anything written there before that revision existed has expired by then
const REVISION_TTL_SECONDS = 2 * ENTRY_TTL_SECONDS;

export default class PermissionCacheStore {
  constructor(private storage: RedisStorage) {}

  private revisionKeys(serverId: number, userId: number, channelId?: number): string[] {
    return [
      `permission_revision:server:${serverId}`,
      `permission_revision:member:${serverId}:${userId}`,
      ...(channelId === undefined ? [] : [`permission_revision:channel:${serverId}:${channelId}`]),
    ];
  }

  private async revisions(keys: string[]): Promise<string[]> {
    return (await this.storage.client.mGet(keys)).map((value) => value ?? "");
  }

  private serverKey(serverId: number, userId: number, revisions: string[]): string {
    return `server_perm:${serverId}:${userId}:${revisions.join(":")}`;
  }

  private channelKey(serverId: number, channelId: number, userId: number, revisions: string[]): string {
    return `channel_perm:${serverId}:${channelId}:${userId}:${revisions.join(":")}`;
  }

  private static mask(value: string | null): bigint | null {
    if (!value) return null;
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }

  /** Capture before calculating, and hand back to the matching set. */
  getServerRevision(serverId: number, userId: number): Promise<string[]> {
    return this.revisions(this.revisionKeys(serverId, userId));
  }

  getChannelRevision(serverId: number, channelId: number, userId: number): Promise<string[]> {
    return this.revisions(this.revisionKeys(serverId, userId, channelId));
  }

  // ------------ getters/setters ----------------------------------------

  async getServerPermissions(serverId: number, userId: number): Promise<bigint | null> {
    const revisions = await this.getServerRevision(serverId, userId);
    return PermissionCacheStore.mask(await this.storage.client.get(this.serverKey(serverId, userId, revisions)));
  }

  /** Whether `revisions` were still current once written; when not, the mask is out of date. */
  async setServerPermissions(serverId: number, userId: number, mask: bigint, revisions?: string[]): Promise<boolean> {
    const at = revisions ?? (await this.getServerRevision(serverId, userId));
    await this.storage.client.set(this.serverKey(serverId, userId, at), mask.toString(), { EX: ENTRY_TTL_SECONDS });
    return (await this.getServerRevision(serverId, userId)).every((revision, index) => revision === at[index]);
  }

  async getChannelPermissions(serverId: number, channelId: number, userId: number): Promise<bigint | null> {
    const revisions = await this.getChannelRevision(serverId, channelId, userId);
    return PermissionCacheStore.mask(
      await this.storage.client.get(this.channelKey(serverId, channelId, userId, revisions)),
    );
  }

  /** Whether `revisions` were still current once written; when not, the mask is out of date. */
  async setChannelPermissions(
    serverId: number,
    channelId: number,
    userId: number,
    mask: bigint,
    revisions?: string[],
  ): Promise<boolean> {
    const at = revisions ?? (await this.getChannelRevision(serverId, channelId, userId));
    await this.storage.client.set(this.channelKey(serverId, channelId, userId, at), mask.toString(), {
      EX: ENTRY_TTL_SECONDS,
    });
    return (await this.getChannelRevision(serverId, channelId, userId)).every(
      (revision, index) => revision === at[index],
    );
  }

  // ---------------- invalidators --------------------------------------

  /** one member's server and channel permissions in a server */
  async invalidateServerMember(serverId: number, userId: number): Promise<void> {
    await this.storage.client.set(`permission_revision:member:${serverId}:${userId}`, randomUUID(), {
      EX: REVISION_TTL_SECONDS,
    });
  }

  /**
   * We don't know which users hold the role, so everything in the server is
   * calculated again on demand.
   */
  async invalidateRolePermissions(serverId: number, _roleId: number): Promise<void> {
    await this.invalidateServer(serverId);
  }

  /** everyone's permissions in one channel */
  async invalidateChannelPermissions(serverId: number, channelId: number): Promise<void> {
    await this.storage.client.set(`permission_revision:channel:${serverId}:${channelId}`, randomUUID(), {
      EX: REVISION_TTL_SECONDS,
    });
  }

  /** everything cached for a server */
  async invalidateServer(serverId: number): Promise<void> {
    await this.storage.client.set(`permission_revision:server:${serverId}`, randomUUID(), { EX: REVISION_TTL_SECONDS });
  }
}
