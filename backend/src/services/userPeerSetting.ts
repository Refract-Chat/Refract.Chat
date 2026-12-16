import database from "../../models";
const { UserPeerSetting, User, Friendship } = database;

import { Op } from "sequelize";
import {
  FriendshipStatus,
  MAX_PEER_NOTE_LENGTH,
  MAX_PEER_TAG_LENGTH,
  MAX_PEER_TAGS,
  USER_STATUSES,
} from "@refract-chat/sdk";

import { ApplicationError } from "../lib/applicationError";
import { cleanProfileText } from "../lib/profileText";
import FederationPolicy from "../federation/policy";
import redisStorage from "../redis/redis";

/** hard ceiling on playback volume, matching what the UI will offer */
import { MAX_VOLUME_PERCENT } from "@refract-chat/sdk";
export { MAX_VOLUME_PERCENT } from "@refract-chat/sdk";

export interface IPeerSettingChanges {
  /** null clears the mask, undefined leaves it alone */
  maskedStatus?: string | null;
  isMuted?: boolean;
  /** mute manual soundboard clips, keeping entrance sounds audible */
  soundboardMuted?: boolean;
  /** null restores the default volume, undefined leaves it alone */
  volumePercent?: number | null;
  /** the volume while they are in a call from the mobile app; null restores the default */
  mobileVolumePercent?: number | null;
  /** null or empty clears the note, undefined leaves it alone */
  note?: string | null;
  /** the whole set of tags; null or empty clears them, undefined leaves them alone */
  tags?: string[] | null;
}

/**
 * Tidy a set of tags: each one a single line of visible text, duplicates
 * dropped regardless of case, first spelling kept. Returns null for none.
 */
function cleanTags(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) {
    throw new ApplicationError("invalid_parameters", "Tags must be a list of text.");
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const tag = cleanProfileText(item, "Tag", MAX_PEER_TAG_LENGTH);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  }

  if (tags.length > MAX_PEER_TAGS) {
    throw new ApplicationError("invalid_parameters", `A person can have at most ${MAX_PEER_TAGS} tags.`);
  }

  return tags.length > 0 ? tags : null;
}

/** tags as stored; some dialects hand JSON columns back as text */
function readTags(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === "string") : [];
}

/**
 * Masks that apply when `viewerId` looks at other people: ownerId -> status.
 *
 * Cached because it is consulted on every authenticated request. The TTL is
 * short and writes invalidate directly, so the only staleness window is a
 * change made in one worker process being unseen by another for a few seconds.
 */
interface CachedMasks {
  masks: Map<number, string>;
  expiresAt: number;
}

const MASK_CACHE_TTL_MS = 10_000;

/** a playback volume as stored: a whole percentage up to the ceiling, or null for the default */
function cleanVolume(value: number | null | undefined, name: string): number | null | undefined {
  if (value === undefined || value === null) return value;
  const volume = Number(value);
  if (!Number.isFinite(volume) || volume < 0 || volume > MAX_VOLUME_PERCENT) {
    throw new Error(`${name} must be between 0 and ${MAX_VOLUME_PERCENT}`);
  }
  return Math.round(volume);
}
const maskCache = new Map<number, CachedMasks>();

export default class UserPeerSettingService {
  /** every setting this user holds, keyed by the peer they are about */
  static async listForUser(userId: number): Promise<any[]> {
    const rows = await UserPeerSetting.findAll({
      where: { userId },
      attributes: [
        "peerId",
        "maskedStatus",
        "isMuted",
        "soundboardMuted",
        "volumePercent",
        "mobileVolumePercent",
        "note",
        "tags",
      ],
    });

    return rows.map((row) => ({
      peerId: row.peerId,
      maskedStatus: row.maskedStatus ?? null,
      isMuted: !!row.isMuted,
      soundboardMuted: !!row.soundboardMuted,
      volumePercent: row.volumePercent ?? null,
      mobileVolumePercent: row.mobileVolumePercent ?? null,
      note: row.note ?? null,
      tags: readTags(row.tags),
    }));
  }

  /**
   * Apply a partial change, creating the row if needed and deleting it once
   * every setting is back to its default.
   */
  static async update(userId: number, peerId: number, changes: IPeerSettingChanges): Promise<any> {
    if (userId === peerId) {
      throw new Error("cannot set peer settings for yourself");
    }

    if (changes.soundboardMuted !== undefined && typeof changes.soundboardMuted !== "boolean") {
      throw new ApplicationError("invalid_parameters", "soundboardMuted must be a boolean");
    }

    if (changes.maskedStatus !== undefined && changes.maskedStatus !== null) {
      const normalized = String(changes.maskedStatus).toLowerCase();
      if (!USER_STATUSES.includes(normalized as any)) {
        throw new Error(`invalid maskedStatus: ${changes.maskedStatus}`);
      }
      changes.maskedStatus = normalized;
    }

    changes.volumePercent = cleanVolume(changes.volumePercent, "volumePercent");
    changes.mobileVolumePercent = cleanVolume(changes.mobileVolumePercent, "mobileVolumePercent");

    if (changes.note !== undefined) {
      changes.note = cleanProfileText(changes.note, "Note", MAX_PEER_NOTE_LENGTH, true);
    }

    if (changes.tags !== undefined) {
      changes.tags = cleanTags(changes.tags);
    }

    const peer = await User.findByPk(peerId, { attributes: ["id"] });
    if (!peer) {
      throw new Error("user not found");
    }

    const [row] = await UserPeerSetting.findOrCreate({
      where: { userId, peerId },
      defaults: {
        userId,
        peerId,
        maskedStatus: null,
        isMuted: false,
        soundboardMuted: false,
        volumePercent: null,
        mobileVolumePercent: null,
        note: null,
        tags: null,
      },
    });

    if (changes.maskedStatus !== undefined) row.maskedStatus = changes.maskedStatus;
    if (changes.isMuted !== undefined) row.isMuted = !!changes.isMuted;
    if (changes.soundboardMuted !== undefined) row.soundboardMuted = changes.soundboardMuted;
    if (changes.volumePercent !== undefined) row.volumePercent = changes.volumePercent;
    if (changes.mobileVolumePercent !== undefined) row.mobileVolumePercent = changes.mobileVolumePercent;
    if (changes.note !== undefined) row.note = changes.note;
    if (changes.tags !== undefined) row.tags = changes.tags;

    // 100% is the default, so storing it would keep a row alive for nothing
    if (row.volumePercent === 100) row.volumePercent = null;
    if (row.mobileVolumePercent === 100) row.mobileVolumePercent = null;

    const tags = readTags(row.tags);
    const isDefault =
      row.maskedStatus === null &&
      !row.isMuted &&
      !row.soundboardMuted &&
      row.volumePercent === null &&
      (row.mobileVolumePercent ?? null) === null &&
      !row.note &&
      tags.length === 0;

    if (isDefault) {
      await row.destroy();
    } else {
      await row.save();
    }

    // the mask this user holds is read by the *peer*, so it is the peer's
    // cache entry that is now wrong
    maskCache.delete(peerId);

    return {
      peerId,
      maskedStatus: isDefault ? null : (row.maskedStatus ?? null),
      isMuted: isDefault ? false : !!row.isMuted,
      soundboardMuted: isDefault ? false : !!row.soundboardMuted,
      volumePercent: isDefault ? null : (row.volumePercent ?? null),
      mobileVolumePercent: isDefault ? null : (row.mobileVolumePercent ?? null),
      note: isDefault ? null : (row.note ?? null),
      tags: isDefault ? [] : tags,
    };
  }

  /** drop every setting this user holds about a peer */
  static async clear(userId: number, peerId: number): Promise<void> {
    await UserPeerSetting.destroy({ where: { userId, peerId } });
    maskCache.delete(peerId);
  }

  /**
   * Who is hiding their real status from `viewerId`, and what they show instead.
   *
   * Returns an empty map for the common case of nobody masking anything from
   * this viewer, which callers can check cheaply before doing any work.
   */
  static async getMasksForViewer(viewerId: number): Promise<Map<number, string>> {
    const masks = new Map(await this.getPeerMasksForViewer(viewerId));
    const viewer = await User.findByPk(viewerId, { attributes: ["instanceId"] });
    if (!viewer) return masks;
    const friendships = await Friendship.findAll({
      where: {
        status: FriendshipStatus.ACCEPTED,
        [Op.or]: [{ initiatorId: viewerId }, { recipientId: viewerId }],
      },
      attributes: ["initiatorId", "recipientId"],
    });
    const friendIds = friendships.map((row: any) => (row.initiatorId === viewerId ? row.recipientId : row.initiatorId));
    // Friendship authorization must be fresh: removing a friend revokes presence immediately,
    // even when an older presence packet or a cached user record still says they are online.
    const hidden = await User.findAll({
      where: {
        id: { [Op.notIn]: [viewerId, ...friendIds] },
        ...(viewer.instanceId
          ? { [Op.or]: [{ instanceId: null }, { instanceId: { [Op.ne]: viewer.instanceId } }] }
          : { instanceId: { [Op.ne]: null } }),
      },
      attributes: ["id"],
    });
    for (const user of hidden) masks.set(user.id, "offline");
    return masks;
  }

  private static async getPeerMasksForViewer(viewerId: number): Promise<Map<number, string>> {
    const cached = maskCache.get(viewerId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.masks;
    }

    const rows = await UserPeerSetting.findAll({
      where: { peerId: viewerId, maskedStatus: { [Op.ne]: null } },
      attributes: ["userId", "maskedStatus"],
    });

    const masks = new Map<number, string>();
    rows.forEach((row) => {
      if (row.maskedStatus) masks.set(row.userId, row.maskedStatus);
    });

    // Blocking someone hides your presence from them, without needing a mask to
    // be set as well. It wins over an explicit mask: having blocked someone,
    // showing them anything but offline would be the opposite of the intent.
    //
    // This is presence only. A blocked user can still see the account exists
    // wherever it is listed - hiding it from member lists, message history and
    // direct messages is not implemented here.
    const blocks = await Friendship.findAll({
      where: { recipientId: viewerId, status: FriendshipStatus.BLOCKED },
      attributes: ["initiatorId"],
    });

    blocks.forEach((block) => {
      masks.set(block.initiatorId, "offline");
    });

    // people from elsewhere, as their own instances said; their blocks arrive as masks
    if (FederationPolicy.isEnabled()) {
      for (const [userId, status] of await redisStorage.federation.getRemoteMasksFor(viewerId)) {
        if (!masks.has(userId)) masks.set(userId, status);
      }
    }

    maskCache.set(viewerId, { masks, expiresAt: Date.now() + MASK_CACHE_TTL_MS });

    return masks;
  }

  /** peers this user has muted */
  static async getMutedPeerIds(userId: number): Promise<number[]> {
    const rows = await UserPeerSetting.findAll({
      where: { userId, isMuted: true },
      attributes: ["peerId"],
    });

    return rows.map((row) => row.peerId);
  }

  /** which of `userIds` have muted `peerId` */
  static async getUsersMutingPeer(peerId: number, userIds: number[]): Promise<Set<number>> {
    if (userIds.length === 0) return new Set();
    const rows = await UserPeerSetting.findAll({
      where: { peerId, userId: { [Op.in]: userIds }, isMuted: true },
      attributes: ["userId"],
    });
    return new Set(rows.map((row) => row.userId));
  }

  /** these viewers' masks changed elsewhere: look them up afresh */
  static forgetMasksFor(viewerIds: number[]): void {
    viewerIds.forEach((viewerId) => maskCache.delete(viewerId));
  }

  /** test seam, and a way to drop the cache after a bulk change */
  static clearMaskCache(): void {
    maskCache.clear();
  }
}
