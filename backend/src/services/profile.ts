import { Op } from "sequelize";
import {
  AVATAR_SHAPES,
  IAvatarShape,
  IMutualServer,
  IProfileUpdate,
  IUserMessagePolicy,
  IUserSearchVisibility,
  IUserProfile,
  IUserSimple,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_PRONOUNS_LENGTH,
  PROFILE_COLOR_PATTERN,
  USER_MESSAGE_POLICIES,
  USER_SEARCH_VISIBILITIES,
  profileCssByteLength,
  validateProfileCss,
} from "@refract-chat/sdk";

import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { cleanProfileText } from "../lib/profileText";
import { transformMediaObject } from "../lib/media";
import { MEDIA_ATTRIBUTES, USER_PUBLIC_ATTRIBUTES, userMediaIncludes } from "../lib/userAttributes";
import BadgeService from "./badge";
import InstanceSettingsService from "./instanceSettings";
import MediaService from "./media";
import ServerService from "./server";
import UserService from "./user";

const { User, UserProfile, Media, ServerMember, Server } = database;

/** the profile fields this service stores; pictures and the username go through UserService */
export type IProfileFieldChanges = {
  user: {
    displayName?: string | null;
    avatarShape?: IAvatarShape | null;
    searchVisibility?: IUserSearchVisibility;
    messagePolicy?: IUserMessagePolicy;
  };
  profile: {
    pronouns?: string | null;
    bio?: string | null;
    primaryColor?: string | null;
    accentColor?: string | null;
    customCss?: string | null;
  };
};

const invalid = (message: string) => new ApplicationError("invalid_parameters", message);

function cleanColor(value: unknown, label: string): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !PROFILE_COLOR_PATTERN.test(value)) {
    throw invalid(`${label} must be a colour like #5865f2.`);
  }
  return value.toLowerCase();
}

/**
 * Profiles: the parts of a user they choose to show, and how the person
 * looking at one relates to its owner.
 *
 * Display name and picture shape are on the user row, since they are drawn
 * wherever the user appears. Pronouns, bio, colours and custom CSS are in
 * `UserProfiles`, fetched only when a profile is opened.
 */
export default class ProfileService {
  /**
   * Check the profile fields in an update, without saving anything, so a
   * request that fails part way changes nothing.
   */
  static async validate(input: IProfileUpdate): Promise<IProfileFieldChanges> {
    const changes: IProfileFieldChanges = { user: {}, profile: {} };

    if (input.searchVisibility !== undefined) {
      if (!USER_SEARCH_VISIBILITIES.includes(input.searchVisibility)) {
        throw invalid(`Search visibility must be one of ${USER_SEARCH_VISIBILITIES.join(", ")}.`);
      }
      changes.user.searchVisibility = input.searchVisibility;
    }
    if (input.messagePolicy !== undefined) {
      if (!USER_MESSAGE_POLICIES.includes(input.messagePolicy)) {
        throw invalid(`Who can message you must be one of ${USER_MESSAGE_POLICIES.join(", ")}.`);
      }
      changes.user.messagePolicy = input.messagePolicy;
    }

    if (input.displayName !== undefined) {
      changes.user.displayName = cleanProfileText(input.displayName, "Display name", MAX_DISPLAY_NAME_LENGTH);
    }
    if (input.avatarShape !== undefined) {
      if (input.avatarShape !== null && !AVATAR_SHAPES.includes(input.avatarShape)) {
        throw invalid(`Choose a picture shape: ${AVATAR_SHAPES.join(", ")}.`);
      }
      // circle is the default, so it is stored as no choice
      changes.user.avatarShape = input.avatarShape === "circle" ? null : input.avatarShape;
    }
    if (input.pronouns !== undefined) {
      changes.profile.pronouns = cleanProfileText(input.pronouns, "Tagline", MAX_PRONOUNS_LENGTH);
    }
    if (input.bio !== undefined) {
      changes.profile.bio = cleanProfileText(input.bio, "About me", MAX_BIO_LENGTH, true);
    }
    if (input.primaryColor !== undefined)
      changes.profile.primaryColor = cleanColor(input.primaryColor, "Primary colour");
    if (input.accentColor !== undefined) changes.profile.accentColor = cleanColor(input.accentColor, "Accent colour");

    if (input.customCss !== undefined) {
      if (input.customCss !== null && typeof input.customCss !== "string") throw invalid("Custom CSS must be text.");
      const css = input.customCss?.trim() ? input.customCss : null;
      if (css !== null) {
        const settings = await InstanceSettingsService.getProfileSettings();
        if (!settings.customCssEnabled) {
          throw invalid("Custom profile CSS is turned off on this instance. You can still remove yours.");
        }
        const issues = validateProfileCss(css, { maxBytes: settings.customCssMaxBytes });
        if (issues.length > 0) {
          const [first] = issues;
          const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
          throw invalid(
            `Your CSS has a problem at line ${first.line}, column ${first.column}: ${first.message}${more}`,
          );
        }
      }
      changes.profile.customCss = css;
    }

    return changes;
  }

  static hasChanges(changes: IProfileFieldChanges): boolean {
    return Object.keys(changes.user).length > 0 || Object.keys(changes.profile).length > 0;
  }

  /** save checked changes; the caller broadcasts them */
  static async apply(userId: number, changes: IProfileFieldChanges, transaction?: any): Promise<void> {
    if (Object.keys(changes.user).length > 0) {
      await User.update(changes.user, { where: { id: userId }, transaction });
    }
    if (Object.keys(changes.profile).length > 0) {
      const [row] = await UserProfile.findOrCreate({ where: { userId }, defaults: { userId }, transaction });
      await row.update(changes.profile, { transaction });
      // a row with nothing left in it is the same as no row
      const empty = ["pronouns", "bio", "primaryColor", "accentColor", "customCss"].every((key) => row[key] == null);
      if (empty) await row.destroy({ transaction });
      // Federation versions public profile changes by the user's timestamp,
      // including CSS-only edits and clearing the last profile field.
      const user = await User.findByPk(userId, { attributes: ["updatedAt"], transaction });
      if (user) {
        const updatedAt = new Date(Math.max(Date.now(), new Date(user.updatedAt).getTime() + 1));
        // Model.update skips timestamp-only updates and replaces explicit
        // timestamps, so persist this version directly through the dialect.
        await database.sequelize
          .getQueryInterface()
          .bulkUpdate(User.getTableName(), { updatedAt }, { id: userId }, { transaction }, User.rawAttributes);
      }
    }
  }

  /**
   * Someone's profile as `viewerId` sees it.
   *
   * The user record follows the existing rule: friends (and the owner) see
   * presence, everyone else the public fields. Badges from a server show only
   * to people who share it; mutual servers only count ones the viewer can see.
   */
  static async getProfile(viewerId: number, targetId: number): Promise<IUserProfile | null> {
    const target = await User.findByPk(targetId, {
      include: [
        ...userMediaIncludes(Media),
        { model: Media, as: "backgroundMedia", attributes: MEDIA_ATTRIBUTES },
        { model: UserProfile, as: "profile" },
      ],
    });
    if (!target) return null;

    const isSelf = viewerId === targetId;
    const canSeePresence = isSelf || (await UserService.canViewFullUserProfile(viewerId, targetId));
    const user = canSeePresence ? UserService.transformToStandard(target)! : UserService.transformToMinimal(target)!;

    const profile = target.profile;
    const settings = await InstanceSettingsService.getProfileSettings();
    // CSS saved before the instance turned it off, or lowered the limit, is kept but not shown
    const customCss =
      settings.customCssEnabled &&
      typeof profile?.customCss === "string" &&
      profileCssByteLength(profile.customCss) <= settings.customCssMaxBytes
        ? profile.customCss
        : null;

    const [badges, mutualServers, mutualFriends, messagingRefusal] = await Promise.all([
      BadgeService.listForProfile(viewerId, targetId),
      isSelf ? Promise.resolve([]) : this.mutualServers(viewerId, targetId),
      isSelf ? Promise.resolve([]) : this.mutualFriends(viewerId, targetId),
      isSelf ? Promise.resolve("self") : UserService.messagingRefusal(viewerId, targetId),
    ]);

    return {
      userId: targetId,
      user,
      pronouns: profile?.pronouns ?? null,
      bio: profile?.bio ?? null,
      primaryColor: profile?.primaryColor ?? null,
      accentColor: profile?.accentColor ?? null,
      background: target.backgroundMedia ? transformMediaObject(target.backgroundMedia) : null,
      customCss,
      badges,
      mutualServers,
      mutualFriends,
      canMessage: messagingRefusal === null,
    };
  }

  /** servers both are in, that the viewer can see, with the other person's nickname there */
  static async mutualServers(viewerId: number, targetId: number): Promise<IMutualServer[]> {
    const viewerMemberships = await ServerMember.findAll({ where: { userId: viewerId }, attributes: ["serverId"] });
    const viewerServerIds = viewerMemberships.map((membership) => membership.serverId);
    if (viewerServerIds.length === 0) return [];

    const shared = await ServerMember.findAll({
      where: { userId: targetId, serverId: { [Op.in]: viewerServerIds } },
      attributes: ["serverId", "nickname"],
    });
    if (shared.length === 0) return [];

    const visible = await Promise.all(
      shared.map((membership) => ServerService.isVisibleTo(membership.serverId, viewerId)),
    );
    const nicknames = new Map<number, string | null>(
      shared
        .filter((_membership, index) => visible[index])
        .map((membership) => [membership.serverId, membership.nickname]),
    );
    if (nicknames.size === 0) return [];

    const servers = await Server.findAll({
      where: { id: { [Op.in]: [...nicknames.keys()] } },
      attributes: ["id", "name", "icon"],
      include: [{ model: Media, as: "iconMedia", attributes: MEDIA_ATTRIBUTES }],
      order: [["name", "ASC"]],
    });
    return servers.map((server) => ({
      id: server.id,
      name: server.name,
      icon: server.iconMedia ? transformMediaObject(server.iconMedia) : null,
      nickname: nicknames.get(server.id) ?? null,
    }));
  }

  /** accepted friends of both, not counting either of them */
  static async mutualFriends(viewerId: number, targetId: number): Promise<IUserSimple[]> {
    const [viewerFriends, targetFriends] = await Promise.all([
      UserService.friendIdsOf(viewerId),
      UserService.friendIdsOf(targetId),
    ]);
    const mutualIds = [...viewerFriends].filter((id) => targetFriends.has(id) && id !== viewerId && id !== targetId);
    if (mutualIds.length === 0) return [];

    const users = await User.findAll({
      where: { id: { [Op.in]: mutualIds } },
      attributes: USER_PUBLIC_ATTRIBUTES,
      include: userMediaIncludes(Media),
      order: [["username", "ASC"]],
      limit: 100,
    });
    return users.map((user) => UserService.transformToMinimal(user)!);
  }

  /**
   * An instance moderator clearing someone's customisation: display name,
   * shape, pronouns, bio, colours, CSS and pictures. The username and badges
   * are left alone.
   */
  static async reset(userId: number): Promise<boolean> {
    const media = await UserService.getMediaRefs(userId);
    if (!media) return false;
    await database.sequelize.transaction(async (transaction: any) => {
      await User.update(
        { displayName: null, avatarShape: null, icon: null, banner: null, background: null },
        { where: { id: userId }, transaction },
      );
      await UserProfile.destroy({ where: { userId }, transaction });
      const pictures = [media.icon, media.banner, media.background].filter((id): id is number => !!id);
      if (pictures.length > 0) await MediaService.markMedia(pictures, "removed", transaction);
    });
    return true;
  }
}
