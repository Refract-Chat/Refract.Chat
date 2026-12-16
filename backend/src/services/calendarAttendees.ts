import { hasChannelPermission } from "@refract-chat/sdk";
import type { Transaction } from "sequelize";
import database from "../../models";
import PermissionService from "./permission";

/** The channel member lookup's view permission, including bans and temporary voice grants. */
export async function eligibleCalendarAttendees(
  serverId: number,
  channelId: number | null | undefined,
  userIds: number[],
  transaction?: Transaction,
): Promise<number[]> {
  if (!channelId || !userIds.length) return [];
  const channel = await database.Channel.findOne({ where: { id: channelId, serverId }, transaction });
  if (!channel) return [];
  const members = await database.ServerMember.findAll({
    where: { serverId, userId: userIds },
    attributes: ["userId"],
    include: [{ model: database.User, as: "user", attributes: [], required: true, where: { isBot: false } }],
    transaction,
  });
  const eligible = new Set<number>();
  for (let offset = 0; offset < members.length; offset += 25) {
    await Promise.all(
      members.slice(offset, offset + 25).map(async (member) => {
        // Fresh masks keep role/channel changes from retaining an ineligible attendee.
        const mask = await PermissionService.getUserChannelPermissions(channelId, member.userId, true);
        if (hasChannelPermission(mask, "view_channel")) eligible.add(member.userId);
      }),
    );
  }
  return userIds.filter((userId) => eligible.has(userId));
}
