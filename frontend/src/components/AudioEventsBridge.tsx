import { useEffect, useRef } from "react";

import { appAudio } from "../lib/audio";
import { notificationVolumePercent } from "../lib/soundVolume";
import { useLivekit } from "../contexts/LivekitContext";
import { useOwnStatus } from "../hooks/useCurrentUser";
import { usePreferences } from "../contexts/PreferencesContext";
import { useActivitySession } from "../hooks/useActivitySession";
import { activitySessions } from "../lib/activities";

function getSetDiff<T>(next: Set<T>, prev: Set<T>): T[] {
  return Array.from(next).filter((value) => !prev.has(value));
}

export function AudioEventsBridge(): null {
  const currentUserStatus = useOwnStatus();
  useEffect(() => {
    appAudio.setMuted(currentUserStatus === "dnd");
    return () => appAudio.setMuted(false);
  }, [currentUserStatus]);
  const { participants, isConnected, connectionState, connectedChannelId } = useLivekit();
  const { preferences } = usePreferences();
  const activityChannelId = isConnected && connectionState === "connected" ? connectedChannelId : null;
  // Keep the connected call current even while its stage/launcher is out of view.
  useActivitySession(activityChannelId);

  useEffect(
    () =>
      activitySessions.subscribe(({ channelId, previous, session, source }) => {
        if (channelId !== activityChannelId || source === "snapshot") return;
        if (previous?.id !== session?.id) {
          // Starting, replacing or ending the session has its own cue, including the last person leaving.
          appAudio.play(session ? "activityStart" : "activityStop", { interrupt: true });
          return;
        }
        if (!previous || !session) return;

        // Membership changes within a continuing activity sound once per kind of change.
        // Comparing sets keeps repeated events, reordered lists and metadata updates quiet.
        const previousParticipants = new Set(previous.participantIds);
        const nextParticipants = new Set(session.participantIds);
        if (getSetDiff(nextParticipants, previousParticipants).length > 0) {
          appAudio.play("activityJoin", { interrupt: true });
        }
        if (getSetDiff(previousParticipants, nextParticipants).length > 0) {
          appAudio.play("activityLeave", { interrupt: true });
        }
      }),
    [activityChannelId],
  );

  // every app sound - messages, calls, joins and leaves - follows the notification volume
  const notificationVolume = notificationVolumePercent(preferences.notificationVolume);
  useEffect(() => {
    appAudio.setVolume(notificationVolume / 100);
  }, [notificationVolume]);

  const wasConnectedRef = useRef(false);
  const participantDiffPrimedRef = useRef(false);
  const prevRemoteParticipantSidsRef = useRef<Set<string>>(new Set());
  const prevScreenShareSidsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const nowConnected = isConnected && connectionState === "connected";

    if (nowConnected && !wasConnectedRef.current) {
      appAudio.play("voiceJoin", { interrupt: true });
    } else if (!nowConnected && wasConnectedRef.current) {
      appAudio.play("voiceLeave", { interrupt: true });
    }

    if (!nowConnected) {
      participantDiffPrimedRef.current = false;
      prevRemoteParticipantSidsRef.current = new Set();
      prevScreenShareSidsRef.current = new Set();
    }

    wasConnectedRef.current = nowConnected;
  }, [isConnected, connectionState]);

  useEffect(() => {
    const nowConnected = isConnected && connectionState === "connected";
    if (!nowConnected) return;

    const remoteParticipantSids = new Set(
      participants.filter((participant) => !participant.isLocal).map((participant) => participant.sid),
    );
    const screenShareSids = new Set(
      participants.filter((participant) => participant.hasScreenShare).map((participant) => participant.sid),
    );

    if (!participantDiffPrimedRef.current) {
      prevRemoteParticipantSidsRef.current = remoteParticipantSids;
      prevScreenShareSidsRef.current = screenShareSids;
      participantDiffPrimedRef.current = true;
      return;
    }

    const joinedSids = getSetDiff(remoteParticipantSids, prevRemoteParticipantSidsRef.current);
    const leftSids = getSetDiff(prevRemoteParticipantSidsRef.current, remoteParticipantSids);

    // An entrance clip supplements the presence cue, even if it fails to load.
    if (joinedSids.length > 0) {
      appAudio.play("voiceJoin", { interrupt: true });
    }
    if (leftSids.length > 0) {
      appAudio.play("voiceLeave", { interrupt: true });
    }

    const startedScreenShareSids = getSetDiff(screenShareSids, prevScreenShareSidsRef.current);
    const stoppedScreenShareSids = getSetDiff(prevScreenShareSidsRef.current, screenShareSids);

    if (startedScreenShareSids.length > 0) {
      appAudio.play("streamStart", { interrupt: true });
    }
    if (stoppedScreenShareSids.length > 0) {
      appAudio.play("streamStop", { interrupt: true });
    }

    prevRemoteParticipantSidsRef.current = remoteParticipantSids;
    prevScreenShareSidsRef.current = screenShareSids;
  }, [participants, isConnected, connectionState]);

  return null;
}
