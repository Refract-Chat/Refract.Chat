import { hasChannelPermission, parseMentions } from "@refract-chat/sdk";
import { Op, literal } from "sequelize";
import database from "../../models";
import PermissionService from "./permission";

const { Channel, ServerMember, ChannelMember, ServerMemberRole, sequelize } = database;

/**
 * Who a message notifies, and why.
 *
 * `userIds` is everyone it reaches. The other three say how: named directly,
 * reached through a role, or through @everyone/@channel, which reaches every
 * member who can see the channel. Someone can be in more than one.
 */
export interface IMentionAudience {
  userIds: number[];
  directUserIds: number[];
  roleUserIds: number[];
  everyone: boolean;
}

/** the columns a message stores its audience in */
export interface IMentionColumns {
  mentionUserIds: number[] | null;
  mentionDirectUserIds: number[] | null;
  mentionRoleUserIds: number[] | null;
  mentionEveryone: boolean;
}

/**
 * Unread mentions of one user in a channel, split by why they count. Adding
 * up the kinds a server has not suppressed gives its mention count.
 */
export interface IMentionBuckets {
  // named, or on a message from before reasons were kept
  direct: number;
  roleOnly: number;
  everyoneOnly: number;
  roleAndEveryone: number;
}

const sorted = (ids: Iterable<number>) => Array.from(new Set(ids)).sort((a, b) => a - b);

export default class MentionService {
  /**
   * Who a message notifies, or null when it mentions nobody.
   *
   * `senderId` is checked against the mention permissions: without
   * `mention_everyone` an @everyone or @channel is sent as plain text and
   * notifies nobody, and likewise role mentions without `mention_roles`. A
   * mention of a single person always counts. Only members who can see the
   * channel are included, whatever reached them.
   */
  static async resolveAudience(
    channelId: number,
    content: string,
    senderId?: number,
  ): Promise<IMentionAudience | null> {
    let mentions = parseMentions(content);
    if (!mentions.length) return null;
    const none: IMentionAudience = { userIds: [], directUserIds: [], roleUserIds: [], everyone: false };
    const channel = await Channel.findByPk(channelId);
    if (!channel) return none;

    if (senderId !== undefined) {
      const senderPerms = await PermissionService.getUserChannelPermissions(channelId, senderId);
      const canBroadcast = hasChannelPermission(senderPerms, "mention_everyone");
      const canMentionRoles = hasChannelPermission(senderPerms, "mention_roles");
      mentions = mentions.filter((mention) => {
        if (mention.type === "everyone" || mention.type === "channel") return canBroadcast;
        if (mention.type === "role") return canMentionRoles;
        return true;
      });
      if (!mentions.length) return null;
    }
    const members = channel.serverId
      ? await ServerMember.findAll({ where: { serverId: channel.serverId }, attributes: ["userId"] })
      : await ChannelMember.findAll({ where: { channelId }, attributes: ["userId"] });
    const memberIds = new Set<number>(members.map((member) => member.userId));

    const direct = new Set<number>();
    const byRole = new Set<number>();
    const roleIds = mentions.filter((mention) => mention.type === "role").map((mention) => mention.id!);
    if (roleIds.length && channel.serverId) {
      const assignments = await ServerMemberRole.findAll({
        where: { serverId: channel.serverId, roleId: { [Op.in]: roleIds } },
        attributes: ["userId"],
      });
      assignments.forEach((assignment) => {
        if (memberIds.has(assignment.userId)) byRole.add(assignment.userId);
      });
    }
    let everyone = false;
    for (const mention of mentions) {
      if (mention.type === "everyone" || mention.type === "channel") everyone = true;
      if (mention.type === "user" && memberIds.has(mention.id!)) direct.add(mention.id!);
    }

    const candidates = new Set<number>([...direct, ...byRole, ...(everyone ? memberIds : [])]);
    // A mention must not expose a private/restricted channel to its target.
    const visible = new Set(
      channel.serverId
        ? await PermissionService.filterUsersWhoCanView(channel, Array.from(candidates))
        : Array.from(candidates),
    );
    const seen = (ids: Iterable<number>) => sorted(Array.from(ids).filter((id) => visible.has(id)));

    return {
      userIds: sorted(visible),
      directUserIds: seen(direct),
      roleUserIds: seen(byRole),
      everyone: everyone && visible.size > 0,
    };
  }

  /** everyone a message notifies, or null when it mentions nobody */
  static async resolveRecipients(channelId: number, content: string, senderId?: number): Promise<number[] | null> {
    return (await this.resolveAudience(channelId, content, senderId))?.userIds ?? null;
  }

  /** the message columns for an audience; all empty when it mentions nobody */
  static toColumns(audience: IMentionAudience | null): IMentionColumns {
    if (!audience) {
      return { mentionUserIds: null, mentionDirectUserIds: null, mentionRoleUserIds: null, mentionEveryone: false };
    }
    return {
      mentionUserIds: audience.userIds,
      // [] rather than null, so these read as recorded rather than as an older message
      mentionDirectUserIds: audience.directUserIds,
      mentionRoleUserIds: audience.roleUserIds,
      mentionEveryone: audience.everyone,
    };
  }

  /** Messages whose recorded audience includes this user, for the mention badges. */
  static mentions(userId: number) {
    return literal(this.jsonIncludes("`Message`.`mentionUserIds`", userId));
  }

  /** Same audience rule for both badge queries on the supported databases. */
  static unreadAudience(userId: number) {
    const column = "`Message`.`mentionUserIds`";
    return literal(`(${this.isJsonNull(column)} OR ${this.jsonIncludes(column, userId)})`);
  }

  /** A server event has no sender to mute; deleted user messages retain their existing behaviour. */
  static fromOtherAuthor(userId: number, mutedPeerIds: number[]) {
    return {
      [Op.or]: [
        { createdBy: { [Op.notIn]: [userId, ...mutedPeerIds] } },
        { createdBy: null, systemType: { [Op.in]: ["member_joined", "calendar_event_reminder"] } },
      ],
    };
  }

  /**
   * SUM() attributes that split one user's unread mentions by why they count,
   * for `bucketsFromRow` to read back. Kept apart rather than added up in SQL
   * because a user's suppression settings differ from server to server, and a
   * single query counts across all of them.
   */
  static mentionBucketAttributes(userId: number): [ReturnType<typeof literal>, keyof IMentionBuckets][] {
    const inAudience = this.jsonIncludes("`Message`.`mentionUserIds`", userId);
    const legacy = this.isJsonNull("`Message`.`mentionDirectUserIds`");
    const direct = this.jsonIncludes("`Message`.`mentionDirectUserIds`", userId);
    const role = this.jsonIncludes("`Message`.`mentionRoleUserIds`", userId);
    const everyone = "(COALESCE(`Message`.`mentionEveryone`, 0) = 1)";
    const indirect = `${inAudience} AND NOT ${legacy} AND NOT ${direct}`;

    const sum = (condition: string) => literal(`SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END)`);
    return [
      [sum(`${inAudience} AND (${legacy} OR ${direct})`), "direct"],
      [sum(`${indirect} AND ${role} AND NOT ${everyone}`), "roleOnly"],
      [sum(`${indirect} AND NOT ${role} AND ${everyone}`), "everyoneOnly"],
      [sum(`${indirect} AND ${role} AND ${everyone}`), "roleAndEveryone"],
    ];
  }

  /** the buckets from a row the attributes above were selected into; MySQL hands SUMs back as strings */
  static bucketsFromRow(row: any): IMentionBuckets {
    return {
      direct: Number(row?.direct) || 0,
      roleOnly: Number(row?.roleOnly) || 0,
      everyoneOnly: Number(row?.everyoneOnly) || 0,
      roleAndEveryone: Number(row?.roleAndEveryone) || 0,
    };
  }

  /** the mention count, leaving out what a server's settings suppress */
  static countMentions(
    buckets: IMentionBuckets,
    settings: { suppressEveryone?: boolean; suppressRoles?: boolean } | null | undefined,
  ): number {
    const roles = !settings?.suppressRoles;
    const everyone = !settings?.suppressEveryone;
    return (
      buckets.direct +
      (roles ? buckets.roleOnly : 0) +
      (everyone ? buckets.everyoneOnly : 0) +
      (roles || everyone ? buckets.roleAndEveryone : 0)
    );
  }

  /** JSON NULL is stored as SQL NULL or as the text `null` depending on how it was written */
  private static isJsonNull(column: string): string {
    return `(${column} IS NULL OR LOWER(JSON_TYPE(${column})) = 'null')`;
  }

  private static jsonIncludes(column: string, userId: number): string {
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid user ID");
    // parenthesised so a NOT in front of it negates the whole test on every dialect
    return sequelize.getDialect() === "sqlite"
      ? `(EXISTS (SELECT 1 FROM json_each(${column}) WHERE value = ${sequelize.escape(userId)}))`
      : `(COALESCE(JSON_CONTAINS(${column}, ${sequelize.escape(String(userId))}), 0) = 1)`;
  }
}
