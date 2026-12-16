import { useMemo } from "react";
import { ClientKind, type IChannelLiveUser } from "@refract-chat/sdk";

import { useUserLookup } from "./useUsers";
import { useDisplayName } from "./useDisplayName";
import { useCurrentUser } from "./useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { useLiveChannel } from "./useLiveChannels";
import { useChannel } from "./useChannels";

/** someone in the call this client is connected to */
export interface CallPerson {
  sid: string;
  /** their voice identity, which is their user guid */
  identity: string;
  userId?: number;
  /** their nickname in the call's server, or their username */
  name: string;
  /** voice only knows their username */
  username: string;
  isLocal: boolean;
  isBot?: boolean;
  speaking: boolean;
  entrance?: boolean;
  soundboard?: boolean;
  muted: boolean;
  deafened: boolean;
  afk?: boolean;
  camera: boolean;
  screen: boolean;
  /** in the call from the mobile app */
  mobile?: boolean;
}

/** how someone is in a call, for labels and screen readers: "Muted, Sharing screen" */
export function voiceStatus(
  person: Pick<
    CallPerson,
    "muted" | "deafened" | "speaking" | "entrance" | "soundboard" | "camera" | "screen" | "afk" | "mobile"
  >,
  inActivity = false,
) {
  const sound = person.entrance
    ? "Playing entrance sound"
    : person.muted && person.deafened
      ? "Muted and deafened"
      : person.deafened
        ? "Deafened"
        : person.muted
          ? "Muted"
          : person.speaking
            ? "Speaking"
            : "Listening";
  return [
    sound,
    person.soundboard && "Playing soundboard",
    person.afk && "AFK",
    person.camera && "Camera on",
    person.screen && "Sharing screen",
    inActivity && "In the activity",
    person.mobile && "On mobile",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Everyone in the connected call, with who they are in Refract.
 *
 * Voice knows people by identity and username; every view of the call - the
 * stage, its people, the sidebar - shows their account and their nickname in
 * the call's server, worked out here once.
 */
export function useCallPeople() {
  const { participants, connectedChannelId, localParticipantSid, isDeafened } = useLivekit();
  const connectedChannel = useChannel(connectedChannelId);
  const { getUserIdByGuid } = useUserLookup();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const live = useLiveChannel(connectedChannelId);
  const serverId = connectedChannel?.serverId ?? live?.serverId;

  // the same list until someone in it changes, so the stage's effects only run when they do
  const people = useMemo(() => {
    const known: IChannelLiveUser[] = live?.users ?? [];
    return participants.map((participant): CallPerson => {
      const isLocal = participant.isLocal || participant.sid === localParticipantSid;
      const voiceUser = known.find((user) => user.guid === participant.identity);
      const userId = isLocal ? currentUser?.id : (getUserIdByGuid(participant.identity) ?? voiceUser?.id);
      const username = participant.name || voiceUser?.username || participant.identity;
      const deafened = isLocal ? !!isDeafened : !!voiceUser?.isDeaf;
      // Deafening mutes your own microphone; for others the call record says, and a deafened bot may still play.
      const muted = !participant.isMicrophoneEnabled || (isLocal ? deafened : !!voiceUser?.isMuted);
      return {
        sid: participant.sid,
        identity: participant.identity,
        userId,
        name: userId != null ? getDisplayName(userId, serverId, username) : username,
        username,
        isLocal,
        isBot: voiceUser?.isBot,
        // The profile lights for an intro even with its microphone muted. Raw
        // microphone activity stays separate in LivekitContext for AFK tracking.
        speaking: (participant.isSpeaking && !muted) || !!participant.isEntranceSoundPlaying,
        entrance: !!participant.isEntranceSoundPlaying,
        soundboard: !!participant.isSoundboardPlaying,
        muted,
        deafened,
        afk: !!voiceUser?.isAfk,
        camera: participant.hasCamera,
        screen: participant.hasScreenShare,
        mobile: voiceUser?.client === ClientKind.MOBILE,
      };
    });
  }, [participants, live, serverId, localParticipantSid, isDeafened, currentUser?.id, getUserIdByGuid, getDisplayName]);

  return { people, channelId: connectedChannelId, serverId: serverId ?? undefined };
}
