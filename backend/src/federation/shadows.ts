import { Op, UniqueConstraintError } from "sequelize";

import {
  GUID,
  IFederatedUser,
  formatUserAddress,
  guidInstance,
  parseGuid,
  profileCssByteLength,
} from "@refract-chat/sdk";

import database from "../../models";
const { User, UserProfile, Media } = database;

import { appLogger } from "../middleware/logging";
import MediaService from "../services/media";
import InstanceSettingsService from "../services/instanceSettings";
import redisStorage from "../redis/redis";
import FederationClient, { FederationRequestError } from "./client";
import FederationMedia from "./media";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";

/**
 * Users as other instances should see them: their handle, the parts of their
 * profile shown everywhere, and their profile picture by GUID.
 */
export async function describeUsers(users: any[]): Promise<IFederatedUser[]> {
  const mediaIds = [...new Set(users.flatMap((user) => [user.icon, user.banner]).filter(Boolean))];
  const media = new Map<number, any>(
    mediaIds.length ? (await Media.findAll({ where: { id: mediaIds } })).map((row: any) => [row.id, row]) : [],
  );
  const refOf = (id: number | null | undefined) => {
    const row = id ? media.get(id) : null;
    return row && row.status !== "removed" ? FederationMedia.toRef(row) : null;
  };
  return users.map((user) => {
    return {
      guid: user.guid,
      // a copy of someone from elsewhere is kept under their full address; others get the bare name
      username: user.instanceId ? String(user.username).replace(/@[^@]+$/, "") : user.username,
      displayName: user.displayName ?? null,
      avatarShape: user.avatarShape ?? null,
      turbo: user.turbo === true,
      // only when it was read, like the banner: a row loaded without it says nothing
      ...(user.isBot !== undefined ? { isBot: user.isBot === true } : {}),
      avatar: refOf(user.icon),
      // only when it was read: a row loaded without it says nothing, rather than clear it elsewhere
      ...(user.banner !== undefined ? { banner: refOf(user.banner) } : {}),
      // Presence travels only through the friendship-authorized presence lane.
      statusMessage: null,
      updatedAt: new Date(user.updatedAt ?? Date.now()).toISOString(),
    };
  });
}

export async function describeUser(user: any, options: { includeProfile?: boolean } = {}): Promise<IFederatedUser> {
  const described = (await describeUsers([user]))[0];
  // Bulk snapshots keep using describeUsers: CSS is only needed for a direct
  // profile lookup or an explicit profile-change delivery.
  if (!options.includeProfile || user.instanceId) return described;
  const profile = await UserProfile.findByPk(user.id);
  if (!profile) return { ...described, profile: null };
  const settings = await InstanceSettingsService.getProfileSettings();
  return {
    ...described,
    profile: {
      pronouns: profile.pronouns ?? null,
      bio: profile.bio ?? null,
      primaryColor: profile.primaryColor ?? null,
      accentColor: profile.accentColor ?? null,
      customCss:
        settings.customCssEnabled &&
        typeof profile.customCss === "string" &&
        profileCssByteLength(profile.customCss) <= settings.customCssMaxBytes
          ? profile.customCss
          : null,
    },
  };
}

/** Omitted by older peers and bulk snapshots; explicit null clears a profile. */
async function savePublicProfile(userId: number, profile: IFederatedUser["profile"]) {
  if (profile === undefined) return;
  if (profile === null) {
    await UserProfile.destroy({ where: { userId } });
    return;
  }
  await UserProfile.upsert({ userId, ...profile });
}

/** The parts of a description we keep on a copy; it has passed its schema. */
async function profileOf(described: IFederatedUser) {
  const avatar = described.avatar ? await FederationMedia.upsertRef(described.avatar) : null;
  // an older instance doesn't send banners: the copy keeps whatever it has
  const banner =
    described.banner === undefined
      ? {}
      : { banner: described.banner ? ((await FederationMedia.upsertRef(described.banner))?.id ?? null) : null };
  return {
    displayName: described.displayName,
    avatarShape: described.avatarShape,
    turbo: described.turbo === true,
    icon: avatar?.id ?? null,
    ...banner,
  };
}

/**
 * Whether an account is a bot, as its own instance says. An older instance
 * doesn't say, and the copy keeps what it has.
 *
 * On a copy this is a mark: people see it isn't a person, and it is left out
 * of what only people do (friends, direct messages, events). Everything that
 * governs a bot (its policy, its token, who may change its roles) belongs to
 * the instance that keeps it, and looks at `isBot` only where `instanceId` is
 * null. So an instance marking its own account can't change how that account
 * is treated in anything of ours.
 */
const botMark = (described: IFederatedUser) => (described.isBot === undefined ? {} : { isBot: described.isBot });

/**
 * Local copies ("shadows") of people from other instances.
 *
 * A shadow is an ordinary User row with `instanceId` set and no way to sign
 * in, so memberships, messages and friendships work on it unchanged. Its
 * username is its full address (alice@b.example), which no local name can be.
 *
 * Only a user's home instance changes their copy. Another instance may mention
 * them (a server on C listing a member from B), which creates a copy if there
 * is none, to be filled in properly by B later.
 */
export default class FederationShadows {
  /** The Instance row for a domain, bare when we've only heard of it through another instance. */
  static async instanceFor(domain: string) {
    return InstanceRegistry.ensure(domain);
  }

  /**
   * The local id for a user another instance described: a local user's own id,
   * or a copy made or brought up to date. Null for anyone we can't or won't hold.
   */
  static async upsertUser(source: any, described: IFederatedUser): Promise<number | null> {
    const parsed = parseGuid(described?.guid);
    if (!parsed || parsed.type !== "user") return null;

    if (FederationPolicy.isLocal(parsed.instance)) {
      const local = await User.findOne({ where: { guid: described.guid, instanceId: null }, attributes: ["id"] });
      return local?.id ?? null;
    }
    if (!FederationPolicy.isAllowed(parsed.instance)) return null;

    const fromHome = parsed.instance === source.baseUrl;
    const version = Date.parse(described.updatedAt);
    const existing = await User.findOne({ where: { guid: described.guid } });

    if (existing) {
      if (!existing.instanceId) return null;
      const newer = !existing.remoteVersion || (Number.isFinite(version) && version > existing.remoteVersion.getTime());
      // A first full-profile lookup can share the version of the lightweight
      // member snapshot already held here. Older versions still cannot win.
      const sameVersionProfile = described.profile !== undefined && version === existing.remoteVersion?.getTime();
      if (fromHome && (newer || sameVersionProfile)) {
        const previous = [existing.icon, existing.banner];
        await this.saveShadow(existing, {
          username: formatUserAddress(described.username, parsed.instance),
          ...(await profileOf(described)),
          ...botMark(described),
          remoteVersion: Number.isFinite(version) ? new Date(version) : new Date(),
          remoteSyncedAt: new Date(),
        });
        await savePublicProfile(existing.id, described.profile);
        // the pictures they had before, if nothing else here uses them now
        const replaced = previous.filter((id) => id && id !== existing.icon && id !== existing.banner);
        if (replaced.length) {
          const released = await MediaService.markMedia(replaced, "removed");
          await MediaService.purgeRemoved(released.map((media: any) => media.id));
        }
      } else if (fromHome && described.isBot !== undefined && existing.isBot !== described.isBot) {
        // What an account is doesn't go by its profile's version: an instance that has only now
        // begun to say describes a bot made long ago, under the version already held here.
        await existing.update({ isBot: described.isBot });
      }
      return existing.id;
    }

    const instance = fromHome ? source : await this.instanceFor(parsed.instance);
    const created = await this.saveShadow(
      User.build({ guid: described.guid, instanceId: instance.id, instanceRole: "USER" }),
      {
        username: formatUserAddress(described.username, parsed.instance),
        ...(await profileOf(described)),
        // what an account is, only its own instance says
        isBot: fromHome && described.isBot === true,
        // a description from anyone but their home is a placeholder until it is refreshed
        remoteVersion: fromHome && Number.isFinite(version) ? new Date(version) : null,
        remoteSyncedAt: fromHome ? new Date() : null,
      },
    );
    if (created && fromHome) await savePublicProfile(created.id, described.profile);
    return created?.id ?? null;
  }

  /** Refresh an opened full profile, including copies made before profiles were federated. */
  static async refreshProfile(userId: number): Promise<void> {
    if (!FederationPolicy.isEnabled()) return;
    const user = await User.findByPk(userId, { attributes: ["id", "guid", "instanceId"] });
    if (!user?.instanceId) return;
    try {
      if (!(await redisStorage.federation.throttle(`refresh:profile:${userId}`, 5 * 60))) return;
      await this.lookupRemoteUser(guidInstance(user.guid)!, user.guid);
    } catch (error: any) {
      appLogger.warn("[federation] could not refresh remote profile", { userId, error: error?.message });
    }
  }

  /**
   * Save a copy under its address. Addresses can move between people when one
   * renames and another takes the old name; the stale holder steps aside under
   * its GUID until its own home tells us its new name.
   */
  private static async saveShadow(user: any, values: Record<string, unknown>) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        user.set(values);
        return await user.save();
      } catch (error) {
        if (!(error instanceof UniqueConstraintError)) throw error;
        // a racing insert of this same user: use theirs
        const same = user.isNewRecord ? await User.findOne({ where: { guid: user.guid } }) : null;
        if (same) return same;
        const holder = await User.findOne({ where: { username: values.username, id: { [Op.ne]: user.id ?? 0 } } });
        if (!holder?.instanceId) throw error;
        await holder.update({ username: holder.guid, remoteSyncedAt: null });
      }
    }
    return null;
  }

  /** Several users at once; returns the local id for each GUID that could be held. */
  static async upsertUsers(source: any, users: IFederatedUser[]): Promise<Map<GUID, number>> {
    const ids = new Map<GUID, number>();
    for (const user of users ?? []) {
      const id = await this.upsertUser(source, user);
      if (id) ids.set(user.guid, id);
    }
    return ids;
  }

  /**
   * The local user for a GUID: one of ours, an existing copy, or a copy made
   * now from their home instance's answer. Null if they can't be found.
   */
  static async resolveUser(source: any, guid: GUID) {
    const parsed = parseGuid(guid);
    if (!parsed || parsed.type !== "user") return null;
    const existing = await User.findOne({ where: { guid } });
    if (existing) return existing.instanceId || FederationPolicy.isLocal(parsed.instance) ? existing : null;
    if (FederationPolicy.isLocal(parsed.instance) || !FederationPolicy.isAllowed(parsed.instance)) return null;
    try {
      const home = parsed.instance === source?.baseUrl ? source : await InstanceRegistry.resolve(parsed.instance);
      const { user } = await FederationClient.request(parsed.instance, "GET", `/users/${encodeURIComponent(guid)}`, {
        expect: "user",
      });
      if (user.guid !== guid) return null;
      const id = await this.upsertUser(home, user);
      return id ? User.findByPk(id) : null;
    } catch (error: any) {
      appLogger.warn("[federation] could not fetch remote user", { guid, error: error?.message });
      return null;
    }
  }

  /**
   * Look someone up on their home instance, by username or GUID, keeping a copy
   * of them here. Null when there is no such user; throws when the instance is
   * off limits or can't be reached, so the person searching is told why.
   */
  static async lookupRemoteUser(domain: string, key: string, viewerGuid?: GUID) {
    FederationPolicy.assertAllowed(domain);
    const home = await InstanceRegistry.resolve(domain);
    try {
      const path = `/users/${encodeURIComponent(key)}${viewerGuid ? "?search=1" : ""}`;
      const { user } = await FederationClient.request(domain, "GET", path, {
        actor: viewerGuid,
        expect: "user",
      });
      const id = await this.upsertUser(home, user);
      return id ? User.findByPk(id) : null;
    } catch (error) {
      if (error instanceof FederationRequestError && error.status === 404) return null;
      throw error;
    }
  }

  static async userIdsByGuid(guids: Iterable<GUID>): Promise<Map<GUID, number>> {
    const list = [...new Set(guids)].filter(Boolean);
    if (!list.length) return new Map();
    const rows = await User.findAll({ where: { guid: list }, attributes: ["id", "guid"] });
    return new Map(rows.map((row: any) => [row.guid, row.id]));
  }

  static async userGuidsById(ids: Iterable<number>): Promise<Map<number, GUID>> {
    const list = [...new Set(ids)].filter((id) => Number.isSafeInteger(id));
    if (!list.length) return new Map();
    const rows = await User.findAll({ where: { id: list }, attributes: ["id", "guid"] });
    return new Map(rows.map((row: any) => [row.id, row.guid]));
  }
}
