import {
  ChannelType,
  FriendshipStatus,
  IFederatedServerInvite,
  IFederatedServerSnapshot,
  IMessageServerInvite,
  ServerInviteStatus,
  SocketEventType,
  guidInstance,
} from "@refract-chat/sdk";

import database from "../../models";
const { ServerInvite, Server, ServerMember, ChannelMember, Channel, Message, Media, User } = database;
import { transformMediaObject } from "../lib/media";
import { ApplicationError } from "../lib/applicationError";
import { generateGuid } from "../lib/utils";
import { withLock } from "../redis/locks";
import redisStorage from "../redis/redis";
import FederationClient, { FederationRequestError } from "../federation/client";
import FederationMedia from "../federation/media";
import FederationMessages from "../federation/messages";
import FederationServers from "../federation/servers";
import FederationSoundboard from "../federation/soundboard";
import FederationPolicy from "../federation/policy";
import FederationShadows from "../federation/shadows";
import { withCopyLock } from "../federation/locks";
import InstanceRegistry from "../federation/registry";
import Outbox, { createActivity } from "../federation/outbox";
import { InboxRejection } from "../federation/inbox";
import ChannelService from "./channel";
import FriendshipService from "./friendship";
import MediaService from "./media";
import MessageService from "./message";
import ModerationService from "./moderation";
import PermissionService from "./permission";
import ServerMemberService from "./serverMember";
import SocketService from "./socket";

export type InviteProblem = {
  code:
    | "invalid_user_id"
    | "user_not_found"
    | "server_not_found"
    | "can_only_invite_friends"
    | "insufficient_permissions"
    | "already_member"
    | "user_banned"
    | "invite_already_sent"
    | "invite_not_found"
    | "invite_no_longer_valid";
  message: string;
  status: number;
};
export type ResolvedInvite = { channelId: number; messageId: number; invite: IMessageServerInvite };
const problem = (code: InviteProblem["code"], message: string, status: number): { problem: InviteProblem } => ({
  problem: { code, message, status },
});
const missing = () => problem("invite_not_found", "that invite is no longer open", 404);

/** Private, recipient-bound invitations. The server owner alone decides their outcome. */
export default class ServerInviteService {
  static async canInvite(serverId: number, inviterId: number): Promise<boolean> {
    const [membership, inviter] = await Promise.all([
      ServerMember.findOne({ where: { serverId, userId: inviterId }, attributes: ["id"] }),
      User.findByPk(inviterId, { attributes: ["id", "instanceRole", "instanceId"] }),
    ]);
    if (!membership || !inviter) return false;
    if (!inviter.instanceId && inviter.instanceRole === "ADMIN") return true;
    return PermissionService.checkUserHasServerPermission(serverId, inviterId, "create_invites");
  }

  static async listPendingServerIds(inviterId: number, inviteeId: number): Promise<number[]> {
    const rows = await ServerInvite.findAll({
      where: { inviterId, inviteeId, status: "pending" },
      attributes: ["serverId"],
    });
    return rows.map((row) => row.serverId);
  }

  /** Called at the server's owner, including when the inviter lives elsewhere. */
  static async issue(serverId: number, inviterId: number, inviteeId: number, requestId?: string) {
    return withLock(`server-invite:${serverId}:${inviteeId}`, async () => {
      if (inviterId === inviteeId) return problem("invalid_user_id", "you cannot invite yourself", 400);
      if (requestId) {
        const previous = await ServerInvite.findOne({ where: { requestId, instanceId: null } });
        if (previous) {
          if (previous.serverId !== serverId || previous.inviterId !== inviterId || previous.inviteeId !== inviteeId)
            return problem("invite_not_found", "invitation request belongs to a different recipient", 404);
          return { invite: previous, wire: await this.toWire(previous) };
        }
      }
      const server = await Server.findOne({ where: { id: serverId, instanceId: null } });
      if (!server) return problem("server_not_found", "server not found", 404);
      if (!(await User.findByPk(inviteeId))) return problem("user_not_found", "user not found", 404);
      if (!(await this.canInvite(serverId, inviterId)))
        return problem("insufficient_permissions", "you cannot invite people to this server", 403);
      if (await ServerMemberService.checkMembership(serverId, inviteeId))
        return problem("already_member", "they are already in this server", 409);
      if (await ModerationService.isBanned(serverId, inviteeId))
        return problem("user_banned", "that user is banned from this server", 403);
      if (await ServerInvite.findOne({ where: { serverId, inviterId, inviteeId, status: "pending" } }))
        return problem("invite_already_sent", "you have already invited them to this server", 409);
      const invite = await ServerInvite.create({
        guid: generateGuid("invite"),
        requestId: requestId ?? null,
        serverId,
        inviterId,
        inviteeId,
        status: "pending",
      });
      return { invite, wire: await this.toWire(invite) };
    });
  }

  static async send(
    serverId: number,
    inviterId: number,
    inviteeId: number,
  ): Promise<{ problem: InviteProblem } | { channel: any; message: any; announced?: boolean }> {
    return withLock(`send-invite:${serverId}:${inviterId}:${inviteeId}`, () =>
      this.sendNow(serverId, inviterId, inviteeId),
    );
  }

  private static async sendNow(
    serverId: number,
    inviterId: number,
    inviteeId: number,
  ): Promise<{ problem: InviteProblem } | { channel: any; message: any; announced?: boolean }> {
    if (inviteeId === inviterId) return problem("invalid_user_id", "you cannot invite yourself", 400);
    const [server, inviter, invitee] = await Promise.all([
      Server.findByPk(serverId),
      User.findByPk(inviterId),
      User.findByPk(inviteeId),
    ]);
    if (!server) return problem("server_not_found", "server not found", 404);
    if (!invitee) return problem("user_not_found", "user not found", 404);
    if ((await FriendshipService.getFriendshipStatus(inviterId, inviteeId)).status !== FriendshipStatus.ACCEPTED)
      return problem("can_only_invite_friends", "you can only invite your friends", 403);
    const pending = await ServerInvite.findOne({ where: { serverId, inviterId, inviteeId, status: "pending" } });
    if (pending?.messageId) return problem("invite_already_sent", "you have already invited them to this server", 409);
    // Start/restore the DM before issuing the invitation, so a blocked conversation cannot strand one.
    const createdChannel = await ChannelService.createPrivateChannel([inviterId, inviteeId]);
    const channel = await Channel.findByPk(createdChannel.id);
    const requestKey = `refract:directed-invite-request:${inviter.guid}:${server.guid}:${invitee.guid}`;
    // retries of this request share its id; one interrupted before clearing it doesn't pin it forever
    await redisStorage.client.set(requestKey, generateGuid("message"), { NX: true, EX: 60 * 60 });
    const requestId = (await redisStorage.client.get(requestKey))!;
    let invite: any;
    let wire: IFederatedServerInvite;
    if (server.instanceId) {
      const domain = guidInstance(server.guid)!;
      const answer = await FederationClient.request(
        domain,
        "POST",
        `/servers/${encodeURIComponent(server.guid)}/directed-invites`,
        { actor: inviter.guid, body: { inviteeGuid: invitee.guid, requestId }, expect: "directedInvite" },
      );
      wire = answer.invite;
      if (wire.server.guid !== server.guid || wire.inviterGuid !== inviter.guid || wire.inviteeGuid !== invitee.guid)
        throw new InboxRejection("invitation does not match its request");
      invite = await this.mirror(await InstanceRegistry.resolve(domain), wire);
    } else {
      const issued = await this.issue(serverId, inviterId, inviteeId, requestId);
      if ("problem" in issued) return issued;
      ({ invite, wire } = issued);
    }
    if (wire.status !== "pending") {
      await redisStorage.client.del(requestKey);
      return problem("invite_no_longer_valid", "that invitation request has already ended; please try again", 410);
    }
    try {
      const content = `Invited you to join ${wire.server.name}`;
      if (channel.instanceId) {
        const message = await FederationMessages.forwardSend(
          inviter,
          channel,
          { content },
          { inviteGuid: wire.guid, messageGuid: requestId },
        );
        await this.bindMessage(invite, message.id);
        await redisStorage.client.del(requestKey);
        return { channel: createdChannel, message, announced: true };
      }
      const created =
        (await Message.findOne({ where: { guid: requestId, channelId: channel.id, createdBy: inviterId } })) ??
        (await MessageService.create({
          guid: requestId,
          channelId: channel.id,
          createdBy: inviterId,
          content,
          ...this.columns(invite, wire),
        }));
      await this.bindMessage(invite, created.id);
      const [message] = await this.attachToMessages([await MessageService.getByIdWithAuthor(created.id)]);
      await redisStorage.client.del(requestKey);
      return { channel: createdChannel, message };
    } catch (error) {
      // An issued invitation without a delivered card must not block the next attempt forever.
      // If the DM owner stored it but lost both replies, this also withdraws that uncertain card.
      try {
        if (server.instanceId) {
          const state = await FederationClient.request(
            guidInstance(wire.guid)!,
            "POST",
            `/directed-invites/${encodeURIComponent(wire.guid)}/cancel`,
            { actor: inviter.guid, expect: "directedInvite" },
          );
          await this.applyUpdate(await InstanceRegistry.resolve(guidInstance(wire.guid)!), state.invite);
        } else await this.cancel(invite.id, inviterId);
        await redisStorage.client.del(requestKey);
      } catch {
        /* Preserve the delivery error; owner outages can be retried later. */
      }
      throw error;
    }
  }

  static columns(invite: any, wire: IFederatedServerInvite) {
    return { inviteServerId: invite.serverId, inviteStatus: wire.status, inviteData: JSON.stringify(wire) };
  }

  /** Old pending invites acquire their portable identity when first read after upgrading. */
  static async toWire(invite: any, transaction?: any): Promise<IFederatedServerInvite> {
    if (!invite.guid) {
      await ServerInvite.update(
        { guid: generateGuid("invite") },
        { where: { id: invite.id, guid: null }, transaction },
      );
      await invite.reload({ transaction });
    }
    const [server, inviter, invitee] = await Promise.all([
      Server.findByPk(invite.serverId, { transaction }),
      User.findByPk(invite.inviterId, { transaction }),
      User.findByPk(invite.inviteeId, { transaction }),
    ]);
    const [icon, banner] = await Promise.all(
      [server.icon, server.banner].map((id) => (id ? Media.findByPk(id, { transaction }) : null)),
    );
    return {
      guid: invite.guid,
      server: {
        guid: server.guid,
        name: server.name,
        icon: icon ? FederationMedia.toRef(icon) : null,
        banner: banner ? FederationMedia.toRef(banner) : null,
      },
      inviterGuid: inviter.guid,
      inviteeGuid: invitee.guid,
      status: invite.status,
      updatedAt: new Date(invite.remoteVersion ?? invite.updatedAt).toISOString(),
    };
  }

  static async wireForMessage(message: any): Promise<IFederatedServerInvite | null> {
    if (!message.inviteServerId && !message.inviteData) return null;
    const invite = await ServerInvite.findOne({ where: { messageId: message.id } });
    if (invite) return this.toWire(invite);
    return message.inviteData ? JSON.parse(message.inviteData) : null;
  }

  /** Only the inviter and recipient may inspect this private invitation. */
  static async readOwn(guid: string, userId: number) {
    const invite = await ServerInvite.findOne({ where: { guid, instanceId: null } });
    if (!invite || (invite.inviterId !== userId && invite.inviteeId !== userId)) return null;
    return invite;
  }

  /** Store owner-verified metadata using local IDs, without admitting anybody to the server. */
  static async mirror(instance: any, wire: IFederatedServerInvite) {
    return withLock(`invite-copy:${wire.guid}`, async () => {
      const existing = await ServerInvite.findOne({ where: { guid: wire.guid } });
      if (existing && existing.instanceId !== instance.id)
        throw new InboxRejection("invitation belongs to another owner");
      if (existing) {
        const current = await this.toWire(existing);
        if (
          current.server.guid !== wire.server.guid ||
          current.inviterGuid !== wire.inviterGuid ||
          current.inviteeGuid !== wire.inviteeGuid
        )
          throw new InboxRejection("invitation cannot change its server or participants");
        if (
          Date.parse(current.updatedAt) >= Date.parse(wire.updatedAt) ||
          (existing.status !== "pending" && wire.status === "pending")
        )
          return existing;
        await existing.update({ status: wire.status, remoteVersion: new Date(wire.updatedAt) });
        await this.refreshCopy(await Server.findByPk(existing.serverId), wire);
        return existing;
      }
      const [inviter, invitee] = await Promise.all([
        FederationShadows.resolveUser(instance, wire.inviterGuid),
        FederationShadows.resolveUser(instance, wire.inviteeGuid),
      ]);
      if (!inviter || !invitee) throw new InboxRejection("invitation participants could not be resolved");
      let server = await Server.findOne({ where: { guid: wire.server.guid } });
      if (server && server.instanceId !== instance.id)
        throw new InboxRejection("invitation server belongs to another owner");
      if (server) await this.refreshCopy(server, wire);
      else {
        const icon = wire.server.icon ? await FederationMedia.upsertRef(wire.server.icon) : null;
        const banner = wire.server.banner ? await FederationMedia.upsertRef(wire.server.banner) : null;
        [server] = await Server.findOrCreate({
          where: { guid: wire.server.guid },
          defaults: {
            name: wire.server.name,
            icon: icon?.id ?? null,
            banner: banner?.id ?? null,
            instanceId: instance.id,
          },
        });
      }
      return ServerInvite.create({
        guid: wire.guid,
        instanceId: instance.id,
        serverId: server.id,
        inviterId: inviter.id,
        inviteeId: invitee.id,
        status: wire.status,
        remoteVersion: new Date(wire.updatedAt),
      });
    });
  }

  /**
   * The owner sends snapshots of a server only while someone here is in it.
   * Otherwise its copy here was made for an invitation card, or left behind
   * when the last of them left, and the owner's invitations are the newest word
   * on what it looks like. Their name and pictures replace the copy's, unless
   * the owner's last snapshot is newer than the invitation.
   */
  private static async refreshCopy(server: any, wire: IFederatedServerInvite) {
    if (!server?.instanceId) return;
    await withCopyLock(`server:${server.guid}`, async () => {
      await server.reload();
      if (server.remoteVersion && new Date(server.remoteVersion).getTime() > Date.parse(wire.updatedAt)) return;
      const members = await ServerMember.findAll({ where: { serverId: server.id }, attributes: ["userId"] });
      const userIds = members.map((member: any) => member.userId);
      if (userIds.length && (await User.count({ where: { id: userIds, instanceId: null } }))) return;
      const previous = [server.icon, server.banner];
      const icon = wire.server.icon ? await FederationMedia.upsertRef(wire.server.icon) : null;
      const changes: Record<string, unknown> = { name: wire.server.name, icon: icon?.id ?? null };
      // an older owner doesn't send its banner: the copy keeps the one it has
      if (wire.server.banner !== undefined)
        changes.banner = wire.server.banner
          ? ((await FederationMedia.upsertRef(wire.server.banner))?.id ?? null)
          : null;
      await server.update(changes);
      const replaced = previous.filter((id) => id && id !== server.icon && id !== server.banner);
      if (replaced.length)
        await MediaService.purgeRemoved(
          (await MediaService.markMedia(replaced, "removed")).map((media: any) => media.id),
        );
    });
  }

  /** A DM owner may carry a reference, but only the server owner can authenticate it. */
  static async forMessage(source: any, channel: any, authorId: number, reference: string | IFederatedServerInvite) {
    if (channel.type !== ChannelType.PRIVATE || channel.serverId)
      throw new InboxRejection("invitations belong only in direct conversations");
    const guid = typeof reference === "string" ? reference : reference.guid;
    const domain = guidInstance(guid)!;
    const members = await ChannelMember.findAll({ where: { channelId: channel.id }, attributes: ["userId"] });
    if (members.length !== 2 || !members.some((member) => member.userId === authorId))
      throw new InboxRejection("invalid invitation conversation");
    let invite: any;
    let wire: IFederatedServerInvite;
    if (FederationPolicy.isLocal(domain)) {
      invite = await this.readOwn(guid, authorId);
      if (!invite) throw new InboxRejection("invitation was not issued here for its author");
      wire = await this.toWire(invite);
    } else {
      // Signed reads must act for a local participant, never impersonate a third instance's user.
      const local = await User.findOne({ where: { id: members.map((member) => member.userId), instanceId: null } });
      if (!local) throw new InboxRejection("invitation has no local conversation participant");
      if (typeof reference !== "string" && source?.baseUrl === domain) wire = reference;
      else
        wire = (
          await FederationClient.request(domain, "GET", `/directed-invites/${encodeURIComponent(guid)}`, {
            actor: local.guid,
            expect: "directedInvite",
          })
        ).invite;
      if (wire.guid !== guid) throw new InboxRejection("invitation response has a different identity");
      invite = await this.mirror(await InstanceRegistry.resolve(domain), wire);
      // Keep a terminal/newer owner event even if an older message arrives afterwards.
      wire = await this.toWire(invite);
    }
    if (invite.inviterId !== authorId || !members.some((member) => member.userId === invite.inviteeId))
      throw new InboxRejection("invitation is not addressed to this conversation");
    return { invite, wire, columns: this.columns(invite, wire) };
  }

  static async bindMessage(invite: any, messageId: number) {
    await ServerInvite.update({ messageId }, { where: { id: invite.id, messageId: null }, silent: true });
    await invite.reload();
    if (invite.messageId !== messageId) throw new InboxRejection("invitation already belongs to another message");
  }

  /** An issuer can withdraw a pending invite, including after message delivery failed. */
  static async cancel(inviteId: number, userId: number): Promise<any> {
    const invite = await ServerInvite.findOne({ where: { id: inviteId, inviterId: userId, instanceId: null } });
    if (!invite) return missing();
    const result = await withLock(`server-invite:${invite.serverId}:${invite.inviteeId}`, async () => {
      await invite.reload();
      const resolved =
        invite.status === "pending"
          ? await this.resolve([invite], "cancelled")
          : await this.cardsFor([invite.messageId].filter(Boolean));
      return { invite, resolved };
    });
    if (!("problem" in result)) await this.publish(await this.toWire(invite));
    return result;
  }

  static async accept(inviteId: number, userId: number): Promise<any> {
    const invite = await ServerInvite.findByPk(inviteId);
    if (
      !invite ||
      invite.inviteeId !== userId ||
      (invite.instanceId && invite.status !== "pending" && invite.status !== "accepted")
    )
      return { ...missing(), resolved: [] };
    if (invite.instanceId) return this.answerRemote(invite, userId, "accept");
    const result = await withLock(`server-invite:${invite.serverId}:${userId}`, async () => {
      await invite.reload();
      if (invite.status === "accepted") {
        if (!(await ServerMemberService.checkMembership(invite.serverId, userId)))
          return { ...problem("invite_no_longer_valid", "that invite has already been used", 410), resolved: [] };
        return {
          serverId: invite.serverId,
          joined: false,
          messageId: invite.messageId,
          resolved: await this.cardsFor([invite.messageId].filter(Boolean)),
        };
      }
      if (invite.status !== "pending") return { ...missing(), resolved: [] };
      if (!(await this.canInvite(invite.serverId, invite.inviterId)))
        return {
          ...problem("invite_no_longer_valid", "that invite is no longer valid", 410),
          resolved: await this.resolve([invite], "cancelled"),
        };
      if (await ModerationService.isBanned(invite.serverId, userId))
        return {
          ...problem("user_banned", "you are banned from this server", 403),
          resolved: await this.resolve([invite], "cancelled"),
        };
      const joined = !(await ServerMemberService.checkMembership(invite.serverId, userId));
      if (joined) await ServerMemberService.addMember(invite.serverId, userId);
      const open = await ServerInvite.findAll({
        where: { serverId: invite.serverId, inviteeId: userId, status: "pending" },
      });
      return {
        serverId: invite.serverId,
        joined,
        messageId: invite.messageId,
        resolved: await this.resolve(open, "accepted"),
      };
    });
    // Publishing after the lock avoids deadlocking an inline peer that reads the owner back.
    await this.publishForRecipient(invite.serverId, userId);
    return result;
  }

  static async decline(inviteId: number, userId: number): Promise<any> {
    const invite = await ServerInvite.findByPk(inviteId);
    if (
      !invite ||
      invite.inviteeId !== userId ||
      (invite.instanceId && invite.status !== "pending" && invite.status !== "declined")
    )
      return missing();
    if (invite.instanceId) return this.answerRemote(invite, userId, "decline");
    const result = await withLock(`server-invite:${invite.serverId}:${userId}`, async () => {
      await invite.reload();
      if (invite.status === "declined") return { resolved: await this.cardsFor([invite.messageId].filter(Boolean)) };
      if (invite.status !== "pending") return missing();
      return { resolved: await this.resolve([invite], "declined") };
    });
    await this.publishForRecipient(invite.serverId, userId);
    return result;
  }

  private static async answerRemote(invite: any, userId: number, action: "accept" | "decline") {
    const user = await User.findByPk(userId);
    const domain = guidInstance(invite.guid)!;
    const instance = await InstanceRegistry.resolve(domain);
    let answer: { invite: IFederatedServerInvite; snapshot?: IFederatedServerSnapshot; messages?: any[] };
    try {
      answer = await FederationClient.request(
        domain,
        "POST",
        `/directed-invites/${encodeURIComponent(invite.guid)}/${action}`,
        { actor: user.guid, expect: "directedInviteAnswer" },
      );
    } catch (error) {
      // A refused accept may also have cancelled the invitation; repair the card immediately.
      let state: { invite: IFederatedServerInvite } | null = null;
      try {
        state = await FederationClient.request(domain, "GET", `/directed-invites/${encodeURIComponent(invite.guid)}`, {
          actor: user.guid,
          expect: "directedInvite",
        });
        await this.applyUpdate(instance, state!.invite);
      } catch {
        /* keep the original refusal */
      }
      // The owner can have let them in before its answer was lost, or found unusable here. They
      // have just said yes, so the server is taken as the owner holds it now, below, rather than
      // leaving them listed there and missing here. The owner saying no (a 4xx) stands, even
      // for an invitation once accepted: that is no consent to join again after leaving.
      const answerLost = !(error instanceof FederationRequestError) || error.status >= 500;
      if (action !== "accept" || !answerLost || state?.invite.status !== "accepted") throw error;
      answer = { invite: state.invite };
    }
    const issued = await this.toWire(invite);
    if (
      answer.invite.guid !== invite.guid ||
      answer.invite.inviteeGuid !== user.guid ||
      answer.invite.inviterGuid !== issued.inviterGuid ||
      answer.invite.server.guid !== issued.server.guid
    )
      throw new InboxRejection("answer belongs to a different invitation");
    const joined = !(await ServerMemberService.checkMembership(invite.serverId, userId));
    if (action === "accept") {
      if (answer.invite.status !== "accepted") throw new InboxRejection("accept returned a different outcome");
      if (answer.snapshot && answer.snapshot.server.guid !== answer.invite.server.guid)
        throw new InboxRejection("accepted invitation requires its server snapshot");
      // the owner's own answer: whatever we last heard about this server, it is here now
      await redisStorage.federation.clearTombstone(issued.server.guid);
      if (answer.snapshot) {
        await FederationServers.applySnapshot(instance, answer.snapshot, { admit: userId });
        await FederationMessages.applyLatest(
          instance,
          answer.snapshot.channels.map((channel) => channel.guid),
          answer.messages ?? [],
          answer.snapshot.version,
        );
      }
      if (!(await ServerMemberService.checkMembership(invite.serverId, userId))) {
        // A newer owner snapshot can win the race against a delayed answer, and an answer
        // that was lost or unusable here brings none.
        const latest = await FederationClient.request(
          domain,
          "GET",
          `/servers/${encodeURIComponent(issued.server.guid)}`,
          { actor: user.guid, expect: "server" },
        );
        if (latest.snapshot.server.guid !== issued.server.guid)
          throw new InboxRejection("snapshot belongs to a different server");
        await FederationServers.applySnapshot(instance, latest.snapshot, { admit: userId });
        await FederationMessages.applyLatest(
          instance,
          latest.snapshot.channels.map((channel) => channel.guid),
          latest.messages,
          latest.snapshot.version,
        );
        if (!(await ServerMemberService.checkMembership(invite.serverId, userId)))
          throw new ApplicationError(
            "federation_instance_unreachable",
            "could not confirm the accepted server membership",
            502,
          );
      }
      const server = await Server.findByPk(invite.serverId);
      if (server) FederationSoundboard.syncInBackground(server, user.guid);
    } else if (answer.invite.status !== "declined") throw new InboxRejection("decline returned a different outcome");
    await this.applyUpdate(instance, answer.invite);
    const resolved = await this.cardsFor([invite.messageId].filter(Boolean));
    return { serverId: invite.serverId, joined: action === "accept" && joined, messageId: invite.messageId, resolved };
  }

  private static async resolve(invites: any[], status: ServerInviteStatus): Promise<ResolvedInvite[]> {
    for (const invite of invites) {
      // Millisecond monotonic versions keep rapid answers ahead of their pending snapshots.
      const updatedAt = new Date(Math.max(Date.now(), new Date(invite.updatedAt).getTime() + 1));
      await invite.update({ status, updatedAt });
      if (invite.messageId)
        await Message.update(this.columns(invite, await this.toWire(invite)), { where: { id: invite.messageId } });
    }
    return this.cardsFor(invites.map((invite) => invite.messageId).filter(Boolean));
  }

  private static async publishForRecipient(serverId: number, userId: number) {
    const rows = await ServerInvite.findAll({ where: { serverId, inviteeId: userId, instanceId: null } });
    for (const row of rows) if (row.status !== "pending") await this.publish(await this.toWire(row));
  }

  private static async publish(wire: IFederatedServerInvite) {
    await Outbox.publish(
      createActivity("server.invite.updated", { invite: wire }),
      [guidInstance(wire.inviterGuid)!, guidInstance(wire.inviteeGuid)!].filter(
        (domain) => !FederationPolicy.isLocal(domain),
      ),
    );
  }

  static async applyUpdate(instance: any, wire: IFederatedServerInvite) {
    if (guidInstance(wire.guid) !== instance.baseUrl)
      throw new InboxRejection("only the server owner may update an invitation");
    const existing = await ServerInvite.findOne({ where: { guid: wire.guid, instanceId: instance.id } });
    // Events never create unsolicited invitations or server membership.
    if (!existing) return;
    const invite = await this.mirror(instance, wire);
    if (!invite.messageId) return;
    const current = await this.toWire(invite);
    await Message.update(this.columns(invite, current), { where: { id: invite.messageId } });
    for (const card of await this.cardsFor([invite.messageId]))
      await SocketService.emitToChannel(card.channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, card);
  }

  static async forgetMessage(messageId: number): Promise<void> {
    // Keep owner decisions for retries, but remove the association to the deleted DM message.
    const rows = await ServerInvite.findAll({ where: { messageId } });
    for (const row of rows) {
      if (!row.instanceId && row.status === "pending") {
        await this.cancel(row.id, row.inviterId);
      } else if (row.instanceId && row.status === "pending") {
        const inviter = await User.findByPk(row.inviterId);
        if (inviter && !inviter.instanceId) {
          const domain = guidInstance(row.guid)!;
          const answer = await FederationClient.request(
            domain,
            "POST",
            `/directed-invites/${encodeURIComponent(row.guid)}/cancel`,
            { actor: inviter.guid, expect: "directedInvite" },
          );
          if (answer.invite.guid !== row.guid || answer.invite.status === "pending")
            throw new InboxRejection("withdrawal did not cancel this invitation");
          await this.mirror(await InstanceRegistry.resolve(domain), answer.invite);
        } else {
          // The author home also receives the message deletion and withdraws it
          // at the server owner. Stop accepting the deleted local card meanwhile.
          await row.update({ status: "cancelled" });
        }
      }
      await ServerInvite.update({ messageId: null }, { where: { id: row.id }, silent: true });
    }
  }

  static async cancelForServer(serverId: number, transaction?: any): Promise<number[]> {
    const invites = await ServerInvite.findAll({ where: { serverId }, transaction });
    const wires: IFederatedServerInvite[] = [];
    for (const invite of invites) {
      if (invite.status === "pending") {
        const wire = await this.toWire(invite, transaction);
        wire.status = "cancelled";
        wire.updatedAt = new Date(Math.max(Date.now(), Date.parse(wire.updatedAt) + 1)).toISOString();
        if (!invite.instanceId) wires.push(wire);
        if (invite.messageId)
          await Message.update(
            { inviteStatus: "cancelled", inviteData: JSON.stringify(wire) },
            { where: { id: invite.messageId }, transaction },
          );
      }
    }
    await ServerInvite.destroy({ where: { serverId }, transaction });
    const publish = async () => {
      for (const wire of wires) await this.publish(wire);
    };
    if (transaction) transaction.afterCommit(publish);
    else await publish();
    return invites.map((invite) => invite.messageId).filter(Boolean);
  }

  static async cardsFor(messageIds: number[]): Promise<ResolvedInvite[]> {
    if (!messageIds.length) return [];
    const messages = await Message.findAll({ where: { id: messageIds }, raw: true });
    return (await this.attachToMessages(messages))
      .filter((message) => message.invite)
      .map((message) => ({ channelId: message.channelId, messageId: message.id, invite: message.invite }));
  }

  static async attachToMessages(messages: any[]): Promise<any[]> {
    const carrying = messages.filter((message) => message?.inviteServerId);
    if (!carrying.length) return messages;
    const [servers, rows, memberships] = await Promise.all([
      Server.findAll({
        where: { id: [...new Set(carrying.map((message) => message.inviteServerId))] },
        include: [
          { model: Media, as: "iconMedia" },
          { model: Media, as: "bannerMedia" },
        ],
      }),
      ServerInvite.findAll({ where: { messageId: carrying.map((message) => message.id) } }),
      ChannelMember.findAll({
        where: { channelId: [...new Set(carrying.map((message) => message.channelId))] },
        attributes: ["channelId", "userId"],
      }),
    ]);
    const serverById = new Map<number, any>(servers.map((server) => [server.id, server]));
    const inviteByMessage = new Map<number, any>(rows.map((row) => [row.messageId, row]));
    const membersByChannel = new Map<number, number[]>();
    for (const member of memberships)
      membersByChannel.set(member.channelId, [...(membersByChannel.get(member.channelId) ?? []), member.userId]);
    return messages.map((message) => {
      if (!message?.inviteServerId) return message;
      const server = serverById.get(Number(message.inviteServerId));
      const row = inviteByMessage.get(message.id);
      const members = membersByChannel.get(Number(message.channelId)) ?? [];
      let status: ServerInviteStatus = row?.status ?? message.inviteStatus ?? "cancelled";
      if (status === "pending" && (!row || !server)) status = "cancelled";
      const invite: IMessageServerInvite = {
        id: status === "pending" ? row.id : null,
        serverId: Number(message.inviteServerId),
        serverName: server?.name ?? null,
        serverIcon: server?.iconMedia ? transformMediaObject(server.iconMedia) : null,
        serverBanner: server?.bannerMedia ? transformMediaObject(server.bannerMedia) : null,
        status,
        inviterId: message.createdBy,
        inviteeId:
          row?.inviteeId ??
          (members.length === 2 ? (members.find((userId) => userId !== message.createdBy) ?? null) : null),
      };
      // inviteData is a transport/storage field, never part of the client contract.
      const { inviteData: _wire, ...visible } = message;
      return { ...visible, invite };
    });
  }
}
