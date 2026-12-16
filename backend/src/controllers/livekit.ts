import { appLogger } from "../middleware/logging";

import TokenService from "../services/token";
import VoiceMoveService, { VoiceMoveError } from "../services/voiceMove";
import ChannelService from "../services/channel";
import ServerMemberService from "../services/serverMember";
import ChannelMemberService from "../services/channelMember";
import SocketService from "../services/socket";
import PushService from "../services/push";
import PermissionService from "../services/permission";
import BotAccessService from "../services/botAccess";
import LivekitRoomService from "../services/livekitRoom";
import VoiceAfkService from "../services/voiceAfk";
import VoiceStateService from "../services/voiceState";

import storage from "../redis/redis";
import { LIVEKIT_ENABLE_ENCRYPTION } from "../lib/const";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { userIdsFromGuids } from "../middleware/userGuid";
import {
  ChannelType,
  CLIENT_KIND_HEADER,
  normalizeInstanceDomain,
  ILivekitTokenResponse,
  parseClientKind,
  SocketEventType,
  type IClientKind,
  type IErrorCode,
} from "@refract-chat/sdk";
import FederationEvents from "../federation/events";
import FederationVoice from "../federation/voice";
import FederationCall from "../federation/call";
import FederationPolicy from "../federation/policy";

const refuse = (code: IErrorCode, message?: string, status?: number) => ({ ok: false as const, code, message, status });

export default class LivekitController {
  static setVoiceState = async (request, response, next) => {
    try {
      const channelId = Number(request.params.channelId);
      if (!Number.isSafeInteger(channelId) || channelId <= 0) return sendError(response, "invalid_channel_id");
      const state = VoiceStateService.validate(request.body, !!request.user.isBot);
      const channel = await ChannelService.getById(channelId);
      if (!channel) return sendError(response, "channel_not_found", undefined, 404);
      await VoiceAfkService.assertAccess(channel, request.user.id);
      const result = !FederationPolicy.isLocal(await FederationCall.host(channel))
        ? await FederationVoice.requestVoiceState(request.user.id, channel, state)
        : await VoiceStateService.set(channel, request.user, state);
      return sendSuccess<{ success: boolean; isMuted: boolean; isDeaf: boolean }>(response, result);
    } catch (error) {
      next(error);
    }
  };

  static setAfk = async (request, response, next) => {
    try {
      const channelId = Number(request.params.channelId);
      if (!Number.isSafeInteger(channelId) || channelId <= 0) return sendError(response, "invalid_channel_id");
      if (typeof request.body?.isAfk !== "boolean") {
        return sendError(response, "invalid_parameters", "isAfk must be a boolean.");
      }
      const channel = await ChannelService.getById(channelId);
      if (!channel) return sendError(response, "channel_not_found", undefined, 404);
      await VoiceAfkService.assertAccess(channel, request.user.id);
      const result = !FederationPolicy.isLocal(await FederationCall.host(channel))
        ? await FederationVoice.requestAfk(request.user.id, channel, request.body.isAfk)
        : await VoiceAfkService.set(channel, request.user, request.body.isAfk);
      return sendSuccess<{ success: boolean; isAfk: boolean }>(response, result);
    } catch (error) {
      next(error);
    }
  };

  static releaseTemporaryAccess = async (request, response, next) => {
    try {
      const channelId = Number(request.params.channelId);
      if (!Number.isSafeInteger(channelId) || channelId <= 0) return sendError(response, "invalid_channel_id");
      await storage.channelLive.revokeTemporaryVoiceAccess(channelId, request.user.id);
      await LivekitRoomService.reconcilePermissions({ id: channelId }, request.user.id);
      await SocketService.emitToUser(request.user.id, SocketEventType.VOICE_ACCESS_REVOKED, { channelId });
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };
  static moveMember = async (request, response, next) => {
    try {
      const [userId] = (await userIdsFromGuids([request.body?.userGuid])) ?? [];
      if (userId === undefined) return sendError(response, "user_not_found", undefined, 404);
      await VoiceMoveService.request(
        request.user.id,
        request.body?.sourceChannelId,
        Number(request.params.channelId),
        userId,
      );
      return sendSuccess(response, {});
    } catch (error) {
      if (error instanceof VoiceMoveError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };
  /**
   * A LiveKit token for `user` to join a channel we own, once they are known
   * to be in its server or conversation. People on other instances get theirs
   * here too, through their home instance, with `parentGuid` the FEDERATED
   * token standing in for a session. `client` is the app they join from, which
   * the others in the call are told so each can hear them at its own volume.
   */
  static async issueToken(
    user: { id: number; guid: string; username: string },
    channel: any,
    parentGuid: string,
    client: IClientKind = "desktop",
    sharedEncryptionKey?: string,
    announce = true,
    federatedEntranceSoundId?: number,
  ): Promise<
    | { ok: true; value: Omit<ILivekitTokenResponse, "success"> }
    | { ok: false; code: IErrorCode; message?: string; status?: number }
  > {
    const userId = user.id;
    const channelId = channel.id;
    // A full voice channel lets nobody else in, except members who can move
    // people - they can make room - and anyone a moderator moved there.
    if (channel.type === ChannelType.SERVER_VOICE && channel.userLimit > 0) {
      const live = await storage.channelLive.getChannelLive(channelId);
      const others = (live?.users ?? []).filter((user) => user.id !== userId).length;
      if (others >= channel.userLimit) {
        const exempt =
          (!(await BotAccessService.policy(userId)).isBot &&
            (await storage.channelLive.hasTemporaryVoiceAccess(channelId, userId))) ||
          (await PermissionService.checkUserHasAllChannelPermissions(channelId, userId, "move_members"));
        if (!exempt) {
          return refuse("channel_full", `This voice channel is full (${others}/${channel.userLimit}).`, 403);
        }
      }
    }

    appLogger.info("Generating Livekit token for user", userId, "channel", channelId);

    // generate livekit token using channel details from database
    const tokenData = await TokenService.generateLivekitToken(
      userId,
      user.guid,
      channelId,
      channel.guid,
      user.username,
      parentGuid,
      client,
      federatedEntranceSoundId,
    );

    if (!tokenData) {
      appLogger.error("Failed to generate Livekit token for user", new Error("Token generation failed"), {
        metadata: { userId, channel: "livekit", channelId: channelId },
      });
      return refuse("internal_server_error", undefined, 500);
    }

    let encryptionKey: string | undefined = sharedEncryptionKey;
    if (LIVEKIT_ENABLE_ENCRYPTION && !encryptionKey) {
      appLogger.info("Livekit encryption enabled, retrieving or generating encryption key for channel", channelId);
      encryptionKey = await storage.channelLive.getOrGenerateEncryptionKey(channelId, channel.guid, channel.serverId);
    } else if (!encryptionKey) {
      appLogger.warn("Livekit encryption not enabled, skipping encryption key retrieval/generation");
    }

    appLogger.debug("Generated Livekit token", { userId, channelId: channelId });

    if (announce) await this.announceCall(user, channel);
    return {
      ok: true,
      value: {
        participantToken: tokenData.token,
        serverUrl: tokenData.serverUrl,
        roomName: tokenData.roomName,
        encryptionKey,
      },
    };
  }

  static async announceCall(user: { id: number; guid: string; username: string }, channel: any) {
    const userId = user.id;
    const channelId = channel.id;

    // Ring the other members of a direct message.
    //
    // Only private channels ring: joining a server voice channel is something
    // the member chose to walk into, not a call placed to anyone.
    //
    // Only a call's start rings. Anyone joining while someone else is already
    // in it is answering (or walking in), and ringing from there would ring
    // the caller's other devices as though they were the one being called.
    // Which of their own devices should ring is still left to each client,
    // which knows whether it is in the call.
    // nor across a block: ringing someone who blocked you, or being rung by
    // someone you blocked, is exactly the contact a block is meant to stop
    const callBlocked = !channel.serverId && !!(await ChannelService.messagingRefusal(channelId, userId));
    const callUnderWay =
      !channel.serverId &&
      ((await storage.channelLive.getChannelLive(channelId))?.users ?? []).some((member) => member.id !== userId);

    if (!channel.serverId && !callBlocked && !callUnderWay) {
      try {
        await SocketService.emitToChannelExcept(channelId, userId, SocketEventType.CHANNEL_CALL_RINGING, {
          channelId: channelId,
          channelGuid: channel.guid,
          caller: {
            id: userId,
            guid: user.guid,
            username: user.username,
          },
          startedAt: Date.now(),
        });
      } catch (error) {
        // a call that cannot be announced is still a call the caller can make
        appLogger.error("Failed to dispatch call ringing event:", error);
      }
      // and on their phones, for those who are away
      PushService.queueCall(channelId, userId);
    }

    // the instances of anyone elsewhere in a conversation ring for them too
    if (!channel.serverId && !callBlocked && !callUnderWay) await FederationEvents.callRinging(channel, userId);
  }

  // generate livekit token for a channel
  static generateToken = async (request, response, next) => {
    appLogger.debug("Received request to generate Livekit token with body", request.body);
    try {
      const userId = request.user!.id;
      const userGuid = request.user!.guid;

      appLogger.debug("Generating Livekit token for user", userId, "with guid", userGuid);

      const channelId = request.params.channelId;
      if (!channelId) {
        return sendError(response, "channel_id_required");
      }

      appLogger.debug("Received channelId for Livekit token generation:", channelId);

      const parsedChannelId = parseInt(channelId);
      if (isNaN(parsedChannelId)) {
        return sendError(response, "invalid_channel_id");
      }
      console.debug("Parsed channelId:", parsedChannelId);

      appLogger.debug("Parsed channelId:", parsedChannelId);

      // get channel details and validate access
      const channel = await ChannelService.getById(parsedChannelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      appLogger.debug("Fetched channel details for Livekit token generation:", channel.id);

      // validate channel access
      if (channel.serverId) {
        // server channel - check server membership
        const membership = await ServerMemberService.checkMembership(channel.serverId, userId);
        if (!membership) {
          return sendError(response, "insufficient_permissions", undefined, 403);
        }
      } else {
        // private channel - check channel membership
        const channelMembership = await ChannelMemberService.checkMembership(parsedChannelId, userId);
        if (!channelMembership) {
          return sendError(response, "insufficient_permissions", undefined, 403);
        }
      }

      if (await FederationCall.applies(channel)) {
        await VoiceAfkService.assertAccess(channel, userId);
        return sendSuccess<ILivekitTokenResponse>(
          response,
          await FederationCall.token(
            request.user,
            channel,
            request.auth.guid,
            parseClientKind(request.get(CLIENT_KIND_HEADER)),
            // a new call's host, chosen by the caller; ignored when a call is already running
            typeof request.query.host === "string"
              ? (normalizeInstanceDomain(request.query.host) ?? undefined)
              : undefined,
          ),
        );
      }

      // Server channels continue using their owner's LiveKit.
      if (channel.instanceId) {
        const remote = await FederationVoice.requestToken(
          userId,
          channel,
          parseClientKind(request.get(CLIENT_KIND_HEADER)),
        );
        return sendSuccess<ILivekitTokenResponse>(response, remote);
      }

      const issued = await LivekitController.issueToken(
        { id: userId, guid: userGuid, username: request.user.username },
        channel,
        request.auth.guid,
        // the app says which it is; nothing rides on it but how loud the others hear it
        parseClientKind(request.get(CLIENT_KIND_HEADER)),
      );
      if (!issued.ok) return sendError(response, issued.code, issued.message, issued.status);
      return sendSuccess<ILivekitTokenResponse>(response, issued.value);
    } catch (error) {
      appLogger.error("Error generating Livekit token:", error);
      next(error);
    }
  };
}
