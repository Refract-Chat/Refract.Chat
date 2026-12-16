import crypto from "node:crypto";
import { Op, col, literal } from "sequelize";
import type { IErrorCode, IInviteLinkPreview, IServerInviteLink } from "@refract-chat/sdk";

import database from "../../models";
import { USER_PUBLIC_ATTRIBUTES } from "../lib/userAttributes";
import { transformMediaObject } from "../lib/media";
import ModerationService from "./moderation";
import ServerMemberService from "./serverMember";
import UserService from "./user";

const { ServerInviteLink, Server, ServerMember, User, Media } = database;

export class InviteLinkError extends Error {
  constructor(
    public code: IErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** how long a link may be made to last, when it expires at all: 30 days */
export const MAX_INVITE_LINK_SECONDS = 30 * 24 * 60 * 60;
export const MAX_INVITE_LINK_USES = 1000;

// no 0/O or 1/l/I, so a code read aloud or retyped comes out right
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 10;

const generateCode = () => {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join("");
};

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

const creatorInclude = {
  model: User,
  as: "creator",
  attributes: USER_PUBLIC_ATTRIBUTES,
  include: [
    {
      model: Media,
      as: "iconMedia",
      attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
    },
  ],
};

/** still usable: not expired, and not used as many times as it allows */
const usableWhere = () => ({
  [Op.and]: [
    { [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] },
    { [Op.or]: [{ maxUses: null }, { uses: { [Op.lt]: col("maxUses") } }] },
  ],
});

function serialize(link: any): IServerInviteLink {
  return {
    code: link.code,
    serverId: link.serverId,
    createdBy: UserService.transformToMinimal(link.creator),
    expiresAt: iso(link.expiresAt),
    maxUses: link.maxUses ?? null,
    uses: link.uses ?? 0,
    createdAt: new Date(link.createdAt).toISOString(),
  };
}

/**
 * Links that let anyone signed in join a server - unlike an invite sent to a
 * friend, not addressed to anyone. The code is the whole secret, so it is long
 * and random, and a link stops working once it expires or is used up.
 */
export default class InviteLinkService {
  static async create(
    serverId: number,
    creatorId: number,
    options: { expiresInSeconds?: unknown; maxUses?: unknown },
  ): Promise<IServerInviteLink> {
    const { expiresInSeconds, maxUses } = options;
    if (expiresInSeconds !== null && expiresInSeconds !== undefined) {
      if (
        !Number.isSafeInteger(expiresInSeconds) ||
        (expiresInSeconds as number) < 60 ||
        (expiresInSeconds as number) > MAX_INVITE_LINK_SECONDS
      ) {
        throw new InviteLinkError("invalid_parameters", "A link can last from a minute to 30 days, or forever.");
      }
    }
    if (maxUses !== null && maxUses !== undefined) {
      if (!Number.isSafeInteger(maxUses) || (maxUses as number) < 1 || (maxUses as number) > MAX_INVITE_LINK_USES) {
        throw new InviteLinkError("invalid_parameters", `A link can be used from 1 to ${MAX_INVITE_LINK_USES} times.`);
      }
    }

    const expiresAt = expiresInSeconds ? new Date(Date.now() + (expiresInSeconds as number) * 1000) : null;

    // a clash is astronomically unlikely, but costs nothing to survive
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const link = await ServerInviteLink.create({
          serverId,
          code: generateCode(),
          createdBy: creatorId,
          expiresAt,
          maxUses: maxUses ?? null,
          uses: 0,
        });
        const created = await ServerInviteLink.findByPk(link.id, { include: [creatorInclude] });
        return serialize(created);
      } catch (error: any) {
        if (error?.name !== "SequelizeUniqueConstraintError") throw error;
      }
    }
    throw new InviteLinkError("internal_server_error", "Could not make a link. Try again.", 500);
  }

  /** the server's usable links; only the viewer's own unless they may see everyone's */
  static async list(serverId: number, viewerId: number, seeEveryones: boolean): Promise<IServerInviteLink[]> {
    const links = await ServerInviteLink.findAll({
      where: { serverId, ...(seeEveryones ? {} : { createdBy: viewerId }), ...usableWhere() },
      include: [creatorInclude],
      order: [["createdAt", "DESC"]],
    });
    return links.map(serialize);
  }

  /** revoke a link: the viewer's own, or anyone's for those who may manage invites */
  static async revoke(serverId: number, code: string, actorId: number, manageEveryones: boolean) {
    const link = await ServerInviteLink.findOne({ where: { serverId, code } });
    if (!link) throw new InviteLinkError("invite_link_not_found", "That link does not exist.", 404);
    if (link.createdBy !== actorId && !manageEveryones) {
      throw new InviteLinkError("insufficient_permissions", "You can only revoke links you made.", 403);
    }
    await link.destroy();
    return serialize(link);
  }

  private static async find(code: string) {
    if (typeof code !== "string" || code.length === 0 || code.length > 32) {
      throw new InviteLinkError("invite_link_not_found", "That invite link does not exist.", 404);
    }
    const link = await ServerInviteLink.findOne({ where: { code }, include: [creatorInclude] });
    if (!link) throw new InviteLinkError("invite_link_not_found", "That invite link does not exist.", 404);
    return link;
  }

  /** the link if it can still be used; otherwise why not */
  private static checkUsable(link: any) {
    const expired = link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now();
    const usedUp = link.maxUses !== null && link.uses >= link.maxUses;
    if (expired || usedUp) {
      throw new InviteLinkError(
        "invite_link_expired",
        expired ? "That invite link has expired." : "That invite link has been used up.",
        410,
      );
    }
    return link;
  }

  static async preview(code: string, viewerId: number): Promise<IInviteLinkPreview> {
    const link = await this.find(code);
    // a member following an old link is shown their server, not told it expired
    const alreadyIn = await ServerMemberService.checkMembership(link.serverId, viewerId);
    if (!alreadyIn) this.checkUsable(link);

    const server = await Server.findByPk(link.serverId, {
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });
    if (!server) throw new InviteLinkError("invite_link_not_found", "That invite link does not exist.", 404);

    const [memberCount, membership] = await Promise.all([
      ServerMember.count({ where: { serverId: server.id } }),
      ServerMember.findOne({ where: { serverId: server.id, userId: viewerId }, attributes: ["id"] }),
    ]);

    return {
      code: link.code,
      server: {
        id: server.id,
        name: server.name,
        description: server.description ?? null,
        icon: server.iconMedia ? transformMediaObject(server.iconMedia) : null,
        banner: server.bannerMedia ? transformMediaObject(server.bannerMedia) : null,
        memberCount,
      },
      inviter: UserService.transformToMinimal(link.creator),
      expiresAt: iso(link.expiresAt),
      isMember: !!membership,
    };
  }

  /**
   * Join a server with a link. Someone already in it is simply told so, and
   * the use is not counted. The count goes up in the same statement that checks
   * it, so a link for one person cannot let two in at once.
   */
  static async join(code: string, userId: number): Promise<{ serverId: number; alreadyMember: boolean; member?: any }> {
    const link = await this.find(code);
    const serverId: number = link.serverId;

    // someone already in is let through whatever state the link is in
    if (await ServerMemberService.checkMembership(serverId, userId)) {
      return { serverId, alreadyMember: true };
    }
    this.checkUsable(link);
    if (await ModerationService.isBanned(serverId, userId)) {
      throw new InviteLinkError("user_banned", "You are banned from that server.", 403);
    }

    const [claimed] = await ServerInviteLink.update(
      { uses: literal("uses + 1") },
      { where: { id: link.id, ...usableWhere() } },
    );
    if (!claimed) {
      throw new InviteLinkError("invite_link_expired", "That invite link has been used up.", 410);
    }

    try {
      const member = await ServerMemberService.addMember(serverId, userId);
      return { serverId, alreadyMember: false, member };
    } catch (error: any) {
      // joined another way in the meantime: give the use back
      await ServerInviteLink.update({ uses: literal("uses - 1") }, { where: { id: link.id } });
      if (error?.message === "user is already a member of this server") return { serverId, alreadyMember: true };
      throw error;
    }
  }

  static async deleteForServer(serverId: number, transaction?: any) {
    await ServerInviteLink.destroy({ where: { serverId }, transaction });
  }
}
