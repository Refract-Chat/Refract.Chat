import { guidInstance, isGuidOfType, parseUserAddress } from "@refract-chat/sdk";
import { Op } from "sequelize";

import database from "../../models";
import { userMediaIncludes } from "../lib/userAttributes";
import FederationPolicy from "../federation/policy";
import FederationShadows from "../federation/shadows";

const { User, ServerMember, Media } = database;
const PAGE_SIZE = 20;

/** Search controls discovery, not access to people already in a conversation or member list. */
export default class UserDiscoveryService {
  /** Whether someone may find `user` in search and send them a friend request. */
  static async canDiscover(viewerId: number | undefined, user: any): Promise<boolean> {
    if (user.searchVisibility === "everyone") return true;
    if (user.searchVisibility !== "mutual_servers" || !viewerId) return false;
    return this.sharesServer(viewerId, user.id);
  }

  static async sharesServer(userIdA: number, userIdB: number): Promise<boolean> {
    const memberships = await ServerMember.findAll({ where: { userId: userIdA }, attributes: ["serverId"] });
    if (!memberships.length) return false;
    return !!(await ServerMember.findOne({
      where: { userId: userIdB, serverId: memberships.map((membership: any) => membership.serverId) },
      attributes: ["serverId"],
    }));
  }

  static async search(searchQuery: string, viewerId: number): Promise<any[]> {
    let query = searchQuery.trim().replace(/^@/, "");
    const viewer = await User.findByPk(viewerId, { attributes: ["guid"] });
    if (!viewer) return [];
    const include = userMediaIncludes(Media);
    const address = parseUserAddress(query);
    const guid = isGuidOfType(query, "user") ? query : null;
    const domain = address?.instance ?? (guid ? guidInstance(guid) : null);
    if (domain && !FederationPolicy.isLocal(domain)) {
      const remote = await FederationShadows.lookupRemoteUser(domain, guid ?? address!.username, viewer.guid);
      const user = remote ? await User.findByPk(remote.id, { include }) : null;
      return user ? [user] : [];
    }
    if (address) query = address.username;

    const memberships = await ServerMember.findAll({ where: { userId: viewerId }, attributes: ["serverId"] });
    const shared = memberships.length
      ? await ServerMember.findAll({
          where: { serverId: memberships.map((membership: any) => membership.serverId) },
          attributes: ["userId"],
        })
      : [];
    // Filter local privacy in SQL before pagination. Copies from other instances
    // are checked with their home below; a stale local copy cannot grant discovery.
    const localSearchable = {
      instanceId: null,
      [Op.or]: [
        { searchVisibility: "everyone" },
        { searchVisibility: "mutual_servers", id: [...new Set(shared.map((row: any) => row.userId))] },
      ],
    };
    const verify = async (user: any): Promise<any | null> => {
      if (!user.instanceId) return user;
      try {
        const remote = await FederationShadows.lookupRemoteUser(guidInstance(user.guid)!, user.guid, viewer.guid);
        return remote?.guid === user.guid ? User.findByPk(remote.id, { include }) : null;
      } catch {
        // A failing origin is not permission to show a previously searchable copy.
        return null;
      }
    };
    // a GUID names one person; local ids are never searched, so they can't be counted through
    if (guid) {
      const local = await User.findOne({ where: { [Op.and]: [localSearchable, { guid }] }, include });
      return local ? [local] : [];
    }
    const users: any[] = [];
    // Bound network work to one page of remote candidates. Fetch a complete
    // local page separately so hidden or unreachable copies cannot crowd it out.
    const candidates = await Promise.all(
      [localSearchable, { instanceId: { [Op.ne]: null } }].map((scope) =>
        User.findAll({
          where: {
            [Op.and]: [scope, { username: { [Op.like]: `%${query}%` } }],
          },
          attributes: ["id"],
          order: [
            ["username", "ASC"],
            ["id", "ASC"],
          ],
          limit: PAGE_SIZE,
        }),
      ),
    );
    const ordered = await User.findAll({
      where: { id: candidates.flat().map((user: any) => user.id) },
      include,
      order: [
        ["username", "ASC"],
        ["id", "ASC"],
      ],
    });
    for (let start = 0; start < ordered.length && users.length < PAGE_SIZE; start += 4) {
      const checked = await Promise.all(ordered.slice(start, start + 4).map(verify));
      users.push(...checked.filter(Boolean).slice(0, PAGE_SIZE - users.length));
    }
    return users;
  }
}
