import crypto from "crypto";
import { RedisStorage } from "./redis";
import { withLock } from "./locks";

import {
  TYPING_TIMEOUT_MS,
  type GUID,
  type IChannelLive,
  type IChannelLiveUser,
  type IChannelTypingUser,
} from "@refract-chat/sdk";

// a channel will expire if not updated; an active room is refreshed by the
// reconcile loop (LivekitRoomService) long before this runs out
const CHANNEL_LIVE_TTL_SECONDS = 60 * 15; // 15 minutes

/**
 * What is kept in Redis. The call's key and the temporary access grants are
 * for the server alone: only the token endpoint hands out the key, to someone
 * allowed to connect, so neither may ever leave through publicChannelLive.
 */
export type StoredChannelLive = IChannelLive & {
  encryptionKey?: string;
  temporaryVoiceAccess?: Record<string, { pendingUntil: number; active: boolean }>;
};

/** the record as clients see it, in socket events and the /live endpoints */
export function publicChannelLive(live: StoredChannelLive): IChannelLive;
export function publicChannelLive(live: StoredChannelLive | null): IChannelLive | null;
export function publicChannelLive(live: StoredChannelLive | null): IChannelLive | null {
  if (!live) return null;
  const { encryptionKey: _key, temporaryVoiceAccess: _access, ...visible } = live;
  return { ...visible, typing: visible.typing.filter((user) => (user.expiresAt ?? 0) > Date.now()) };
}

/** the parts of a participant a client draws, to tell whether a sync changed anything */
const participantSummary = (user: IChannelLiveUser) => ({
  id: user.id,
  username: user.username,
  isMuted: user.isMuted,
  isDeaf: user.isDeaf,
  isAfk: !!user.isAfk,
  streams: (user.streams ?? []).map((stream) => stream.streamType).sort(),
  client: user.client,
});

/**
 * Mutations hold a per-channel distributed lock from read through save. A voice
 * toggle must survive simultaneous participant, stream, and typing updates from
 * other workers, all of which write the same live snapshot.
 */
export default class ChannelLiveStore {
  private storage: RedisStorage;
  private channelLivePrefix: string = "channel_live";
  private serverLivePrefix: string = "server_live";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  // get full live data for a channel, secrets included; server-side use only
  async _getChannelLive(channelId: number): Promise<StoredChannelLive | null> {
    // the record and the call's key, which is kept apart from it and never in it
    const [raw, encryptionKey] = await this.storage.client.mGet([
      `${this.channelLivePrefix}:${channelId}`,
      `channel_voice_key:${channelId}`,
    ]);
    if (!raw) return null;
    const live: StoredChannelLive = JSON.parse(raw);
    return live && encryptionKey ? { ...live, encryptionKey } : live;
  }

  // get live data for a channel as clients may see it
  async getChannelLive(channelId: number): Promise<IChannelLive | null> {
    return publicChannelLive(await this._getChannelLive(channelId));
  }

  // get all channels in a server: a set, so channels going live together each add themselves
  async getServerChannels(serverId: number): Promise<number[]> {
    return (await this.storage.client.sMembers(`${this.serverLivePrefix}:${serverId}:channels`)).map(Number);
  }

  // get live data for all channels in a server
  async getServerChannelsLive(serverId: number): Promise<IChannelLive[]> {
    const channelIds = await this.getServerChannels(serverId);
    const channels = await Promise.all(channelIds.map((id) => this.getChannelLive(id)));
    return channels.filter((c) => c !== null) as IChannelLive[];
  }

  /** every channel with a live record that still lists someone in its call */
  async listOccupiedChannels(): Promise<IChannelLive[]> {
    const occupied: IChannelLive[] = [];
    for await (const keys of this.storage.client.scanIterator({ MATCH: `${this.channelLivePrefix}:*`, COUNT: 200 })) {
      for (const key of keys) {
        const live: StoredChannelLive | null = await this.storage.getRedis(key);
        if (live?.users?.length) occupied.push(publicChannelLive(live));
      }
    }
    return occupied;
  }

  // initialize channel live data
  private async ensureChannelLive(channelId: number, channelGuid: GUID, serverId?: number): Promise<StoredChannelLive> {
    let live = await this._getChannelLive(channelId);

    if (!live) {
      if (!channelGuid) {
        throw new Error("channelGuid required to create new channel live data");
      }

      live = {
        channelId,
        channelGuid,
        serverId: serverId ?? null,
        users: [],
        typing: [],
        lastUpdated: new Date().getTime(),
      };
    } else if (serverId && !live.serverId) {
      // written before records carried their server
      live.serverId = serverId;
    }

    return live;
  }

  /**
   * Save channel live data. The server's list of live channels is kept alive
   * alongside it: it used to expire on its own 15 minutes after the first
   * channel went live, which emptied the server's live data mid-call.
   *
   * Every caller holds `channel-live:{channelId}` from its read through this
   * save, so reading the remote version and writing the record need no script:
   * no other write to this channel's record can come between them.
   */
  private async saveChannelLive(
    live: StoredChannelLive,
    remoteVersion?: number,
    refreshRemote = false,
  ): Promise<boolean> {
    // Deafening also disables a person's microphone. Apply this to every source,
    // including delayed LiveKit events and snapshots from older peers. A bot can
    // play while deafened, so it keeps its own microphone state.
    for (const user of live.users) if (user.isDeaf && !user.isBot) user.isMuted = true;
    await this.storage.client.expire(`channel_voice_key:${live.channelId}`, CHANNEL_LIVE_TTL_SECONDS);
    live.lastUpdated = Math.max(Date.now(), live.lastUpdated + 1);
    const liveKey = `${this.channelLivePrefix}:${live.channelId}`;
    // The canonical key must never return to the shared JSON. A typing/state
    // update may hold a snapshot from before the previous call was cleared.
    const { encryptionKey: _key, ...stored } = live;
    const write = this.storage.client.multi().set(liveKey, JSON.stringify(stored), { EX: CHANNEL_LIVE_TTL_SECONDS });
    if (remoteVersion !== undefined) {
      // The remote voice clock, kept apart from channel metadata versions. An older
      // roster never replaces a newer one; the same one again only when refreshing,
      // or to restore a record that expired here.
      const versionKey = `federation:voice-version:${live.channelGuid}`;
      const [current, held] = await Promise.all([
        this.storage.client.get(versionKey),
        this.storage.client.exists(liveKey),
      ]);
      if (current !== null) {
        const known = Number(current);
        if (known > remoteVersion || (known === remoteVersion && !refreshRemote && held)) return false;
      }
      write.set(versionKey, String(remoteVersion), { EX: 7 * 86400 });
    }
    if (live.serverId) {
      // a set, so channels in the same server going live under their own locks each add themselves
      const index = `${this.serverLivePrefix}:${live.serverId}:channels`;
      write.sAdd(index, String(live.channelId)).expire(index, CHANNEL_LIVE_TTL_SECONDS);
    }
    await write.exec();
    return true;
  }

  /**
   * The call's key, made by the first token request. Under the channel's lock,
   * as every other write to its record is, so simultaneous requests share one
   * key and a call being cleared cannot lose a key made while it was.
   */
  async getOrGenerateEncryptionKey(channelId: number, channelGuid: GUID, serverId?: number): Promise<string> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this.ensureChannelLive(channelId, channelGuid, serverId);
      const name = `channel_voice_key:${channelId}`;
      const key = live.encryptionKey ?? crypto.randomBytes(64).toString("base64");
      const { encryptionKey: _key, ...stored } = live;
      await this.storage.client
        .multi()
        // an existing key lives on with the call
        .set(name, key, { EX: CHANNEL_LIVE_TTL_SECONDS })
        .set(`${this.channelLivePrefix}:${channelId}`, JSON.stringify(stored), {
          NX: true,
          EX: CHANNEL_LIVE_TTL_SECONDS,
        })
        .exec();
      return key;
    });
  }

  // add user to channel
  async grantTemporaryVoiceAccess(channelId: number, channelGuid: GUID, serverId: number, userId: number) {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this.ensureChannelLive(channelId, channelGuid, serverId);
      live.temporaryVoiceAccess ??= {};
      live.temporaryVoiceAccess[userId] = { pendingUntil: Date.now() + 60_000, active: false };
      await this.saveChannelLive(live);
    });
  }

  async hasTemporaryVoiceAccess(channelId: number, userId: number): Promise<boolean> {
    const live = await this._getChannelLive(channelId);
    const grant = live?.temporaryVoiceAccess?.[userId];
    const allowed =
      !!grant && (grant.active ? !!live?.users.some((user) => user.id === userId) : grant.pendingUntil > Date.now());
    // Active callers refresh the room lease; an unused move invitation never does.
    if (allowed && grant?.active)
      await this.storage.client.expire(`${this.channelLivePrefix}:${channelId}`, CHANNEL_LIVE_TTL_SECONDS);
    return allowed;
  }

  async revokeTemporaryVoiceAccess(channelId: number, userId: number) {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live?.temporaryVoiceAccess?.[userId]) return;
      delete live.temporaryVoiceAccess[userId];
      await this.saveChannelLive(live);
    });
  }

  /** a pending move invitation becomes a standing one once its holder is in the call */
  private activateGrant(live: StoredChannelLive, userId: number) {
    const grant = live.temporaryVoiceAccess?.[userId];
    if (grant && grant.pendingUntil > Date.now()) grant.active = true;
  }

  async addUserToChannel(
    channelId: number,
    channelGuid: GUID,
    user: IChannelLiveUser,
    serverId?: number,
    preserveVoiceState = false,
  ): Promise<IChannelLive> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this.ensureChannelLive(channelId, channelGuid, serverId);

      const previous = live.users.find((member) => member.id === user.id);
      if (user.isAfk === undefined && previous?.isAfk !== undefined) user = { ...user, isAfk: previous.isAfk };
      // A delayed join snapshot must not erase an indicator already published by this caller.
      if (previous && preserveVoiceState) user = { ...user, isMuted: previous.isMuted, isDeaf: previous.isDeaf };
      // remove if already exists (avoid duplicates)
      live.users = live.users.filter((u) => u.id !== user.id);
      live.users.push(user);
      this.activateGrant(live, user.id);

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  /**
   * Make the call's participants what the voice server reports.
   *
   * Webhooks can be missed or arrive out of order, and a quiet call sends none
   * at all, so the reconcile loop calls this every few seconds while a room is
   * open. That keeps the record from expiring under a long call - which used
   * to leave the channel looking empty to everyone outside it - and repairs
   * any drift. People keep the order they joined in.
   *
   * `changed` says whether anything a client draws is different. A record
   * updated after `listedAt` - a webhook landing while the participants were
   * being read - is left alone, only kept from expiring; the next round
   * catches up. Federated snapshots replace deafening too; their own version is
   * gated atomically with the save so delayed deliveries cannot undo newer toggles.
   */
  async syncUsers(
    channelId: number,
    channelGuid: GUID,
    serverId: number | null | undefined,
    users: IChannelLiveUser[],
    listedAt?: number,
    preserveDeafened = true,
    remoteVersion?: number,
    refreshRemote = false,
  ): Promise<{ live: IChannelLive; changed: boolean }> {
    return withLock(`channel-live:${channelId}`, async () => {
      const existing = await this._getChannelLive(channelId);
      if (existing && listedAt !== undefined && existing.lastUpdated > listedAt) {
        await this.storage.client.expire(`${this.channelLivePrefix}:${channelId}`, CHANNEL_LIVE_TTL_SECONDS);
        return { live: publicChannelLive(existing), changed: false };
      }
      const live = await this.ensureChannelLive(channelId, channelGuid, serverId ?? undefined);
      const before = JSON.stringify(live.users.map(participantSummary));

      const reported = new Map(users.map((user) => [user.id, user]));
      const known = new Set(live.users.map((user) => user.id));
      live.users = [
        // deafening is not something the voice server knows about; keep what the client said
        ...live.users
          .filter((user) => reported.has(user.id))
          .map((user) => ({
            ...reported.get(user.id)!,
            isDeaf: preserveDeafened ? user.isDeaf : reported.get(user.id)!.isDeaf,
            // Local LiveKit has no AFK field; explicit federation updates are authoritative.
            isAfk: reported.get(user.id)!.isAfk ?? user.isAfk ?? false,
          })),
        ...users.filter((user) => !known.has(user.id)),
      ];
      live.users.forEach((user) => this.activateGrant(live, user.id));

      // A direct owner refresh can repair the same version after missing user
      // identities have arrived. Newer pushed versions still take precedence.
      const saved = await this.saveChannelLive(live, remoteVersion, refreshRemote);
      if (!saved) return { live: (await this.getChannelLive(channelId)) ?? publicChannelLive(live), changed: false };
      return {
        live: publicChannelLive(live),
        changed: before !== JSON.stringify(live.users.map(participantSummary)),
      };
    });
  }

  // remove user from channel
  async removeUserFromChannel(channelId: number, userId: number, observedAt?: number): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;
      // A newer join/state snapshot may land while the provider confirms a
      // departure. Leave that record for the next authoritative reconciliation.
      if (observedAt !== undefined && live.lastUpdated > observedAt) return null;

      live.users = live.users.filter((u) => u.id !== userId);
      if (live.temporaryVoiceAccess) delete live.temporaryVoiceAccess[userId];
      live.typing = live.typing.filter((u) => u.userId !== userId);

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  /** drop the live state of a deleted server's channels, rather than wait for it to expire */
  async forgetServer(serverId: number, channelIds: number[]): Promise<void> {
    for (const channelId of channelIds) {
      await this.storage.deleteRedis(`${this.channelLivePrefix}:${channelId}`);
    }
    await this.storage.deleteRedis(`${this.serverLivePrefix}:${serverId}:channels`);
  }

  // clear all users from channel (preserves typing and other state)
  async clearChannelLivekitData(channelId: number): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const liveKey = `${this.channelLivePrefix}:${channelId}`;
      // every writer of this record and its key holds this lock, so nothing can change them meanwhile
      const raw = await this.storage.client.get(liveKey);
      const live: StoredChannelLive | null = raw ? JSON.parse(raw) : null;
      const write = this.storage.client.multi().del(`channel_voice_key:${channelId}`);
      if (live) {
        live.users = [];
        delete live.temporaryVoiceAccess;
        delete live.encryptionKey;
        live.lastUpdated = Math.max(Date.now(), live.lastUpdated + 1);
        write.set(liveKey, JSON.stringify(live), { EX: CHANNEL_LIVE_TTL_SECONDS });
        if (live.serverId) write.expire(`${this.serverLivePrefix}:${live.serverId}:channels`, CHANNEL_LIVE_TTL_SECONDS);
      }
      await write.exec();
      return publicChannelLive(live);
    });
  }

  // add typing user (initializes channel if needed)
  async addTypingUser(
    channelId: number,
    typingUser: IChannelTypingUser,
    channelGuid?: GUID,
    serverId?: number,
  ): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      let live = await this._getChannelLive(channelId);

      // initialize channel if it doesn't exist and we have the guid
      if (!live && channelGuid) {
        live = await this.ensureChannelLive(channelId, channelGuid, serverId);
      }

      if (!live) return null;

      // remove if already exists (avoid duplicates)
      live.typing = live.typing.filter((u) => u.userId !== typingUser.userId && (u.expiresAt ?? 0) > Date.now());
      live.typing.push({ ...typingUser, expiresAt: Date.now() + TYPING_TIMEOUT_MS });

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  /**
   * Replace who is typing: for a copy of another instance's channel, whose
   * owner sends the whole list. Each runs out as if they had just started.
   */
  async setTypingUsers(
    channelId: number,
    typingUsers: IChannelTypingUser[],
    channelGuid: GUID,
    serverId?: number,
  ): Promise<IChannelLive> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this.ensureChannelLive(channelId, channelGuid, serverId);
      const expiresAt = Date.now() + TYPING_TIMEOUT_MS;
      live.typing = typingUsers.map((user) => ({ ...user, expiresAt }));

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // remove typing user
  async removeTypingUser(channelId: number, userId: number): Promise<IChannelLive> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);

      // if channel doesn't exist, return default empty typing list
      if (!live) {
        return {
          channelId,
          channelGuid: "" as GUID, // placeholder guid
          users: [],
          typing: [],
          lastUpdated: new Date().getTime(),
        };
      }

      live.typing = live.typing.filter((u) => u.userId !== userId);

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // set media streams for a user
  async setUserMediaStreams(channelId: number, userId: number, streamMetas: any[]): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;

      const user = live.users.find((u) => u.id === userId);
      if (!user) return null;

      user.streams = streamMetas.length > 0 ? streamMetas : [];

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // add a specific media type for a user; a microphone also says whether they show as muted
  async addUserMediaStream(
    channelId: number,
    userId: number,
    streamMeta: any,
    microphoneMuted = false,
  ): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;

      const user = live.users.find((u) => u.id === userId);
      if (!user) return null;

      // A replacement publication owns this source now, including its track SID.
      user.streams = [...(user.streams ?? []).filter((s) => s.streamType !== streamMeta.streamType), streamMeta];
      // As the reconcile pass does (liveUserFromParticipant): the track says whether they're muted. Clients also
      // report it themselves, but bots can't, so without this a bot shows muted until the next reconcile.
      if (streamMeta.streamType === "audio") user.isMuted = microphoneMuted;

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // remove a specific media type for a user
  async removeUserMediaStream(
    channelId: number,
    userId: number,
    streamType: any,
    trackSid?: string,
  ): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;

      const user = live.users.find((u) => u.id === userId);
      if (!user) return null;

      // Unpublish events can arrive after the same source was published again.
      // Match the actual track under the write lock before clearing its state.
      if (trackSid && !user.streams?.some((s) => s.streamType === streamType && s.streamData?.trackSid === trackSid))
        return null;
      user.streams = (user.streams ?? []).filter((s: any) => s.streamType !== streamType);
      // no microphone shows as muted, as it does on joining
      if (streamType === "audio") user.isMuted = true;

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // set user mute state
  async setUserMuteState(channelId: number, userId: number, isMuted: boolean): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;

      const user = live.users.find((u) => u.id === userId);
      if (!user) return null;

      user.isMuted = isMuted;

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }

  // update user state (merge properties)
  async updateUserState(
    channelId: number,
    userId: number,
    state: Partial<IChannelLiveUser>,
  ): Promise<IChannelLive | null> {
    return withLock(`channel-live:${channelId}`, async () => {
      const live = await this._getChannelLive(channelId);
      if (!live) return null;

      const user = live.users.find((u) => u.id === userId);
      if (!user) return null;

      Object.assign(user, state);

      await this.saveChannelLive(live);
      return publicChannelLive(live);
    });
  }
}
