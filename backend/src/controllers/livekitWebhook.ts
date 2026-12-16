import { TrackSource } from "livekit-server-sdk";

import { SocketEventType } from "@refract-chat/sdk";

import UserService from "../services/user";
import ChannelService from "../services/channel";
import SocketService from "../services/socket";
import storage from "../redis/redis";
import LivekitRoomService, { liveUserFromParticipant } from "../services/livekitRoom";
import AutoBadgeService from "../services/autoBadge";
import ActivityService from "../services/activity";
import FederationCall from "../federation/call";
import { withLock } from "../redis/locks";

const TRACK_EVENTS = {
  [TrackSource.MICROPHONE]: {
    type: "audio",
    start: SocketEventType.CHANNEL_USER_AUDIO_START,
    stop: SocketEventType.CHANNEL_USER_AUDIO_STOP,
  },
  [TrackSource.CAMERA]: {
    type: "webcam",
    start: SocketEventType.CHANNEL_USER_WEBCAM_START,
    stop: SocketEventType.CHANNEL_USER_WEBCAM_STOP,
    badge: "webcam",
  },
  [TrackSource.SCREEN_SHARE]: {
    type: "screen",
    start: SocketEventType.CHANNEL_USER_SCREEN_START,
    stop: SocketEventType.CHANNEL_USER_SCREEN_STOP,
    badge: "screen_share",
  },
} as const;

/**
 * handle incoming livekit webhook events
 */
export default class LivekitWebhookController {
  static async handleRoomStarted(event: any) {
    const channelGuid = event.room?.name || null;

    if (!channelGuid) {
      console.error("[LK_Webhook] room started event missing room name (channel guid):", event.room?.name);
      return;
    }

    console.log(`[LK_Webhook] room started: ${channelGuid}`);

    try {
      const channel = await ChannelService.getByGuid(channelGuid);

      if (channel) {
        const rooms = await LivekitRoomService.getClient().listRooms([channel.guid]);
        if (!rooms.some((room) => room.sid === event.room?.sid)) return;
        await FederationCall.rememberRoom(channel, event.room.sid);
        await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_ROOM_STARTED, {
          channelId: channel.id,
          channelGuid: channel.guid,
        });
      }
    } catch (error) {
      console.error("[LK_Webhook] error dispatching room started event:", error);
    }
  }

  static async handleRoomFinished(event: any) {
    const channelGuid = event.room?.name || null;

    if (!channelGuid) {
      console.error("[LK_Webhook] room finished event missing room name (channel guid):", event.room?.name);
      return;
    }

    console.log(`[LK_Webhook] room finished: ${channelGuid}`);

    try {
      const channel = await ChannelService.getByGuid(channelGuid);
      if (channel) {
        await withLock(`call:${channel.guid}`, async () => {
          if (!(await FederationCall.matchesRoom(channel, event.room?.sid))) return;
          // Room names are reused. Even a valid old finish must not clear a newer
          // room; if LiveKit is unavailable, periodic reconciliation retries this.
          if ((await LivekitRoomService.getClient().listRooms([channel.guid])).length) return;
          await storage.channelLive.clearChannelLivekitData(channel.id);
          await ActivityService.end(channel.id);
          await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_ROOM_FINISHED, {
            channelId: channel.id,
            channelGuid: channel.guid,
          });

          // an empty room means nobody is left to answer, so stop anyone ringing
          if (!channel.serverId) {
            await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_CALL_CANCELLED, {
              channelId: channel.id,
              channelGuid: channel.guid,
              callerId: null,
            });
          }
        });
      }
    } catch (error) {
      console.error("[LK_Webhook] error dispatching room finished event:", error);
    }
  }

  static async handleParticipantJoined(event: any) {
    const channelGuid = event.room?.name || null;
    const userGuid = event.participant?.identity || null;
    const username = event.participant?.name || null;

    if (!channelGuid || !userGuid || !username) {
      console.error("[LK_Webhook] participant joined event missing required data", event);
      return;
    }

    console.log(`[LK_Webhook] participant joined: ${username} (${userGuid}) in room ${channelGuid}`);

    try {
      if (!(await LivekitRoomService.enforceParticipant(channelGuid, event.participant))) return;
      // one call at a time: this join ends whichever older call another of their devices is in
      try {
        await LivekitRoomService.endOtherCalls(channelGuid, event.participant);
      } catch (error) {
        // this join stands either way; the reconcile loop applies the rule again
        console.error("[LK_Webhook] could not end the participant's other calls:", error);
      }
      // fetch user and channel by guid
      const user = await UserService.getByGuid(userGuid);
      if (!user) {
        console.error("[LK_Webhook] user not found:", userGuid);
        return;
      }

      // fetch channel
      const channel = await ChannelService.getByGuid(channelGuid);
      if (!channel) {
        console.error("[LK_Webhook] channel not found:", channelGuid);
        return;
      }

      // create channel live user object
      const channelLiveUser = liveUserFromParticipant(user, event.participant);

      // add user to channel live data
      const updatedLive = await storage.channelLive.addUserToChannel(
        channel.id,
        channel.guid,
        channelLiveUser,
        channel.serverId,
        true,
      );

      // dispatch socket event to channel members
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PARTICIPANT_JOINED, {
        channelId: channel.id,
        channelGuid: channel.guid,
        user: channelLiveUser,
        channelLive: updatedLive,
      });
      AutoBadgeService.recordAction(user.id, "voice_join");
    } catch (error) {
      console.error("[LK_Webhook] error handling participant joined event:", error);
      throw error;
    }
  }

  static async handleParticipantLeft(event: any) {
    const channelGuid = event.room?.name || null;
    const userGuid = event.participant?.identity || null;
    const username = event.participant?.name || null;

    if (!channelGuid || !userGuid || !username) {
      console.error("[LK_Webhook] participant left event missing required data", event);
      return;
    }

    console.log(`[LK_Webhook] participant left: ${username} (${userGuid}) from room ${channelGuid}`);

    try {
      const observedAt = Date.now();
      // LiveKit reuses an identity when a device reconnects. A signed leave
      // describes the old connection, not necessarily the current occupant.
      // If the provider cannot answer, leave presence intact for reconciliation.
      try {
        await LivekitRoomService.getClient().getParticipant(channelGuid, userGuid);
        return;
      } catch (error) {
        if ((error as { code?: string })?.code !== "not_found") throw error;
      }
      // fetch user and channel by guid
      const user = await UserService.getByGuid(userGuid);
      if (!user) {
        console.error("[LK_Webhook] user not found:", userGuid);
        return;
      }

      // fetch channel
      const channel = await ChannelService.getByGuid(channelGuid);
      if (!channel) {
        console.error("[LK_Webhook] channel not found:", channelGuid);
        return;
      }

      // remove user from channel live data
      const updatedLive = await storage.channelLive.removeUserFromChannel(channel.id, user.id, observedAt);
      if (!updatedLive) return;
      await SocketService.emitToUser(user.id, SocketEventType.VOICE_ACCESS_REVOKED, { channelId: channel.id });
      // leaving the call closes its activity for them too
      await ActivityService.leave(channel.id, user.id);

      // dispatch socket event to channel members
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PARTICIPANT_LEFT, {
        channelId: channel.id,
        channelGuid: channel.guid,
        userId: user.id,
        userGuid: user.guid,
        channelLive: updatedLive,
      });

      // the caller hung up before it was answered - stop the ring rather than
      // leaving it to time out
      if (!channel.serverId && (updatedLive?.users?.length ?? 0) === 0) {
        await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_CALL_CANCELLED, {
          channelId: channel.id,
          channelGuid: channel.guid,
          callerId: user.id,
        });
      }
    } catch (error) {
      console.error("[LK_Webhook] error handling participant left event:", error);
    }
  }

  static handleTrackPublished(event: any) {
    return this.handleTrack(event, true);
  }

  static handleTrackUnpublished(event: any) {
    return this.handleTrack(event, false);
  }

  private static async handleTrack(event: any, published: boolean) {
    let track = event.track;
    const channelGuid = event.room?.name;
    const userGuid = event.participant?.identity;
    const trackSid = track?.sid;
    if (!channelGuid || !userGuid || !trackSid) return;
    try {
      // Enforce every publication, including soundboard and screen audio,
      // even though only the three visible sources below enter presence.
      if (published && !(await LivekitRoomService.enforceParticipant(channelGuid, event.participant))) return;
      const stream = TRACK_EVENTS[track.source as keyof typeof TRACK_EVENTS];
      if (!stream) return;
      if (published) {
        const participant = await LivekitRoomService.getClient().getParticipant(channelGuid, userGuid);
        track = participant.tracks.find((current) => current.sid === trackSid);
        if (participant.sid !== event.participant.sid || !track) return;
      }
      const [user, channel] = await Promise.all([
        UserService.getByGuid(userGuid),
        ChannelService.getByGuid(channelGuid),
      ]);
      if (!user || !channel) return;
      const channelLive = published
        ? await storage.channelLive.addUserMediaStream(
            channel.id,
            user.id,
            { streamType: stream.type, streamData: { trackSid } },
            Boolean(track.muted),
          )
        : await storage.channelLive.removeUserMediaStream(channel.id, user.id, stream.type, trackSid);
      if (!channelLive) return;
      if (published && "badge" in stream) AutoBadgeService.recordAction(user.id, stream.badge);
      await SocketService.emitToChannel(channel.id, published ? stream.start : stream.stop, {
        channelId: channel.id,
        channelGuid: channel.guid,
        userId: user.id,
        userGuid: user.guid,
        streamType: stream.type,
        channelLive,
      });
    } catch (error) {
      console.error(`[LK_Webhook] error handling track ${published ? "published" : "unpublished"}:`, error);
    }
  }
}
