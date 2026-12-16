import { useEffect, useMemo } from "react";
import { useParticipants, useRoomContext } from "@livekit/components-react";
import { ParticipantEvent, RoomEvent, Track, type RemoteParticipant } from "livekit-client";
import { CLIENT_KIND_ATTRIBUTE, parseClientKind } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { usePeerSettings } from "../hooks/usePeerSettings";
import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { soundboardVolumePercent } from "../lib/soundVolume";
import { masterVolumePercent } from "@refract-chat/sdk";
import { callVolumePercent, peerVolumePercent } from "../lib/callVolume";

const DEFAULT_VOLUME_PERCENT = 100;

// livekit only re-applies a stored level to a newly attached track when it is
// truthy, so an exact 0 is lost and a muted track (re)subscribed afterwards
// plays at full volume. This is -100 dB: silent, but not falsy.
const SILENT_GAIN = 0.00001;
const toGain = (gain: number) => Math.max(SILENT_GAIN, gain);

/**
 * Applies per-user playback volume, and deafening, to the live room.
 *
 * Volume above 100% is only possible because the room is created with
 * `webAudioMix`, which routes remote audio through a GainNode instead of an
 * audio element - an element's volume is capped at 1.0 by the browser, so
 * without it every "louder" setting would silently do nothing.
 *
 * That same routing is why deafening runs through here rather than by muting
 * audio elements: with the mix enabled those elements are deliberately muted by
 * livekit and are no longer the audio path.
 *
 * The call-wide output level is applied here too, for the same reason: it is
 * the one place that already owns every remote participant's gain, so the
 * per-person setting and the master cannot end up fighting each other.
 *
 * Each person has a volume for the desktop app and one for the mobile app,
 * and their token says which they joined from (the participant's `client`
 * attribute), so someone turned up for a quiet headset is not deafening when
 * they call from their phone.
 */
export function ParticipantVolumeBridge(): null {
  const participants = useParticipants();
  const room = useRoomContext();
  const { getUserIdByGuid, users } = useUserLookup();
  const { peerSettings } = usePeerSettings();
  const { isDeafened, audioSettings, streamVolumes } = useLivekit();
  const { preferences } = usePreferences();
  const soundboardGain = soundboardVolumePercent(preferences.soundboardVolume) / 100;

  // the call-wide level, multiplied with whatever each person is set to so that
  // turning the call down does not flatten the individual adjustments
  const masterGain = masterVolumePercent(audioSettings.outputVolume) / 100;
  // each kind's own level, under the call-wide one
  const voiceGain = masterVolumePercent(audioSettings.voiceVolume) / 100;
  const streamGain = masterVolumePercent(audioSettings.streamVolume) / 100;

  // livekit identifies a participant by the user's guid, so the guid is what
  // maps a participant back to the person whose settings apply to them
  const userIdByUsername = useMemo(() => {
    const map = new Map<string, number>();
    users.forEach((user) => {
      if (user.username) map.set(user.username, user.id);
    });
    return map;
  }, [users]);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    participants.forEach((participant) => {
      if (participant.isLocal) return;

      const remote = participant as RemoteParticipant;
      if (typeof remote.setVolume !== "function") return;

      // guid first; the username is a fallback for a participant whose user is
      // not in the local cache yet
      const userId =
        getUserIdByGuid(participant.identity) ??
        (participant.name ? userIdByUsername.get(participant.name) : undefined);

      const client = parseClientKind(participant.attributes?.[CLIENT_KIND_ATTRIBUTE]);
      const volumePercent =
        userId !== undefined ? peerVolumePercent(peerSettings[userId], client) : DEFAULT_VOLUME_PERCENT;

      // deafening silences every kind, including a shared screen's audio
      const outputGain = isDeafened ? 0 : masterGain;
      const peerGain = callVolumePercent(volumePercent) / 100;
      const soundboardMuted = userId !== undefined && !!peerSettings[userId]?.soundboardMuted;
      const personGain = peerGain * outputGain;
      // a stream is managed by its own slider rather than the person's level,
      // so turning someone's voice down leaves what they are sharing alone
      const streamPercent = streamVolumes[participant.identity] ?? DEFAULT_VOLUME_PERCENT;

      const gains = new Map<Track.Source, number>([
        [Track.Source.Microphone, personGain * voiceGain],
        [Track.Source.ScreenShareAudio, outputGain * streamGain * (callVolumePercent(streamPercent) / 100)],
        // A boost for a quiet microphone must not amplify full-level clips.
        // Keep per-person reductions and mute, under the listener's controls.
        [Track.Source.Unknown, soundboardMuted ? 0 : Math.min(1, peerGain) * outputGain * soundboardGain],
      ]);
      const sync = () => {
        gains.forEach((gain, source) => {
          // LiveKit accepts and remembers every source, including soundboard Unknown.
          remote.setVolume(toGain(gain), source as Track.Source.Microphone);
        });
        remote.audioTrackPublications.forEach((publication) => {
          const track = publication.track;
          const gain = gains.get(publication.source);
          if (!track || gain === undefined) return;
          // LiveKit fades every newly attached GainNode down from unity. Gain
          // alone therefore leaks a brief burst while deafened or at zero.
          // Disable the receiving track as well so its samples are actual zero,
          // without changing subscriptions, sender mute state, or output devices.
          track.mediaStreamTrack.enabled = gain > 0 && !track.isMuted;
        });
      };
      sync();
      // Reapply before a new track is attached, and after LiveKit changes the
      // receiving track's enabled flag for a sender mute/unmute notification.
      remote.on(ParticipantEvent.TrackSubscribed, sync);
      remote.on(ParticipantEvent.TrackMuted, sync);
      remote.on(ParticipantEvent.TrackUnmuted, sync);
      cleanups.push(() => {
        remote.off(ParticipantEvent.TrackSubscribed, sync);
        remote.off(ParticipantEvent.TrackMuted, sync);
        remote.off(ParticipantEvent.TrackUnmuted, sync);
      });
    });
    return () => cleanups.forEach((cleanup) => cleanup());
  }, [
    participants,
    peerSettings,
    isDeafened,
    masterGain,
    voiceGain,
    streamGain,
    soundboardGain,
    streamVolumes,
    getUserIdByGuid,
    userIdByUsername,
  ]);

  // Browsers refuse to start an AudioContext without a gesture, and with the
  // web audio mix a suspended context means silence rather than a quiet call.
  // Joining is itself a gesture, so this only fires in the cases where that was
  // not enough, and it resolves on the next thing the user does.
  useEffect(() => {
    if (!room) return;

    const resumeOnGesture = () => {
      void room.startAudio().catch(() => {
        /* the next gesture will try again */
      });
    };

    const handlePlaybackChanged = () => {
      if (room.canPlaybackAudio) return;

      window.addEventListener("pointerdown", resumeOnGesture, { once: true });
      window.addEventListener("keydown", resumeOnGesture, { once: true });
    };

    room.on(RoomEvent.AudioPlaybackStatusChanged, handlePlaybackChanged);
    handlePlaybackChanged();

    return () => {
      room.off(RoomEvent.AudioPlaybackStatusChanged, handlePlaybackChanged);
      window.removeEventListener("pointerdown", resumeOnGesture);
      window.removeEventListener("keydown", resumeOnGesture);
    };
  }, [room]);

  return null;
}
