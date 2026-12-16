import { useEffect, useRef } from "react";

import { useCall } from "../contexts/CallContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { appAudio } from "../lib/appAudio";
import { callSoundsBetween, callSoundState, type CallSoundState } from "../lib/sounds";

/**
 * The call's sounds, as the web's AudioEventsBridge and IncomingCallBridge:
 * joining and leaving, others joining and leaving, screen shares starting and
 * stopping, and the ring of an incoming call.
 */
export function useCallSounds(): void {
  const { status, participants, incomingCall, outgoingCallChannelId, audioSessionActive } = useCall();
  const { preferences } = usePreferences();
  // a reconnect is still the same call, so it neither leaves nor joins
  const joined = status === "connected" || status === "reconnecting";

  const wasJoined = useRef(false);
  const leaving = useRef(false);
  const previous = useRef<CallSoundState | null>(null);

  useEffect(() => {
    if (joined && !wasJoined.current) appAudio.play("voiceJoin");
    if (!joined && wasJoined.current) leaving.current = true;
    if (!joined) previous.current = null;
    wasJoined.current = joined;
  }, [joined]);

  // Your own leave plays once the call has let go of the audio: LiveKit shutting
  // the session down would cut it off.
  useEffect(() => {
    if (!leaving.current || audioSessionActive) return;
    leaving.current = false;
    appAudio.play("voiceLeave");
  }, [joined, audioSessionActive]);

  useEffect(() => {
    // while reconnecting, people drop out and come back without having left
    if (status !== "connected") return;
    const next = callSoundState(participants);
    const before = previous.current;
    previous.current = next;
    // whoever was already there when you arrived isn't news
    if (before) callSoundsBetween(before, next).forEach((sound) => appAudio.play(sound));
  }, [status, participants]);

  const ringing = incomingCall?.channelId ?? null;
  useEffect(() => {
    if (ringing === null) return;
    appAudio.play("call", { loop: true });
    return () => appAudio.stop("call");
  }, [ringing]);

  useEffect(() => {
    if (outgoingCallChannelId === null || !(preferences.enableCallRinging ?? true)) return;
    appAudio.play("ringback", { loop: true });
    return () => appAudio.stop("ringback");
  }, [outgoingCallChannelId, preferences.enableCallRinging]);
}
