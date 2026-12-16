import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent } from "livekit-client";

import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { canPlaySounds, soundboardPlayer } from "../lib/soundboardPlayer";
import { soundboardVolumePercent } from "../lib/soundVolume";
import { SoundboardDataBridge } from "./SoundboardDataBridge";

/**
 * Hands the running call to the soundboard player, and takes it back (with
 * the soundboard's track) when the call ends. Also keeps how loud you hear your
 * own sounds in step with your soundboard volume and deafening.
 */
export function SoundboardBridge() {
  const room = useRoomContext();
  const { isDeafened } = useLivekit();
  const { preferences } = usePreferences();
  const level = isDeafened ? 0 : soundboardVolumePercent(preferences.soundboardVolume) / 100;

  useEffect(() => {
    if (!room) return;
    soundboardPlayer.attach(room);
    return () => soundboardPlayer.detach();
  }, [room]);

  // Publish the manual soundboard track once the call allows it, so listeners
  // have time to subscribe before the first clip. Entrances use data messages.
  useEffect(() => {
    if (!room) return;
    const prepare = () => {
      if (room.state === ConnectionState.Connected && canPlaySounds(room)) void soundboardPlayer.prepare();
    };
    room.on(RoomEvent.ConnectionStateChanged, prepare);
    room.on(RoomEvent.ParticipantPermissionsChanged, prepare);
    prepare();
    return () => {
      room.off(RoomEvent.ConnectionStateChanged, prepare);
      room.off(RoomEvent.ParticipantPermissionsChanged, prepare);
    };
  }, [room]);

  useEffect(() => {
    soundboardPlayer.setMonitorLevel(level);
  }, [level]);

  return <SoundboardDataBridge />;
}
