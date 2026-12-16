import { SocketEventType } from "@refract-chat/sdk";
import { ApplicationError } from "../lib/applicationError";
import storage from "../redis/redis";
import LivekitRoomService, { liveUserFromParticipant } from "./livekitRoom";
import SocketService from "./socket";
import VoiceAfkService from "./voiceAfk";

/** Self-reported indicators; only the connected participant may update their own state. */
export default class VoiceStateService {
  /**
   * A person's client mutes their microphone when they deafen, so deafened reads as muted. A bot can play while
   * deafened (it isn't listening), so its two indicators stay separate.
   */
  static validate(requested: any, isBot = false): { isMuted: boolean; isDeaf: boolean; participantSid?: string } {
    if (
      typeof requested?.isMuted !== "boolean" ||
      typeof requested?.isDeaf !== "boolean" ||
      (requested.participantSid !== undefined &&
        (typeof requested.participantSid !== "string" ||
          !requested.participantSid ||
          requested.participantSid.length > 128))
    ) {
      throw new ApplicationError(
        "invalid_parameters",
        "Voice state requires boolean isMuted and isDeaf indicators.",
        400,
      );
    }
    return {
      isMuted: requested.isMuted || (requested.isDeaf && !isBot),
      isDeaf: requested.isDeaf,
      ...(requested.participantSid !== undefined ? { participantSid: requested.participantSid } : {}),
    };
  }

  static async set(
    channel: any,
    user: { id: number; guid: string; username: string; isBot?: boolean },
    requested: unknown,
  ) {
    const { isMuted, isDeaf, participantSid } = this.validate(requested, !!user.isBot);
    await VoiceAfkService.assertAccess(channel, user.id);
    let participant;
    try {
      participant = await LivekitRoomService.getClient().getParticipant(channel.guid, user.guid);
    } catch (error) {
      if ((error as any)?.code === "not_found") {
        throw new ApplicationError("insufficient_permissions", "You must be in this call to change voice status.", 403);
      }
      throw error;
    }
    if (participantSid !== undefined && participant.sid !== participantSid) {
      throw new ApplicationError("insufficient_permissions", "This voice connection has been replaced.", 403);
    }
    const current = await storage.channelLive.getChannelLive(channel.id);
    const existing = current?.users.find((member) => member.id === user.id);
    // Repeated reports refresh the snapshot too: clients periodically repair
    // missed socket updates and live records rebuilt after an outage.
    const live = existing
      ? await storage.channelLive.updateUserState(channel.id, user.id, { isMuted, isDeaf })
      : await storage.channelLive.addUserToChannel(
          channel.id,
          channel.guid,
          { ...liveUserFromParticipant(user, participant), isMuted, isDeaf },
          channel.serverId ?? undefined,
        );
    if (live) {
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_LIVE_UPDATED, {
        channelId: channel.id,
        channelGuid: channel.guid,
        channelLive: live,
      });
    }
    return { isMuted, isDeaf };
  }
}
