import { createRoot } from "react-dom/client";
import type { Room } from "livekit-client";
import { api } from "@refract-chat/sdk";
import { SoundboardPopover } from "../../src/components/soundboard/SoundboardPopover";
import { DataStoresBridge } from "../../src/components/DataStoresBridge";
import { soundboardPlayer } from "../../src/lib/soundboardPlayer";
import { deliver } from "./contexts";
import "./styles.css";

api.setBaseURL("/api/v1");
api.setToken("soundboard-regression-session");

// Only publishing crosses the network; decoding, playback and stopping are the player's own.
const room = {
  localParticipant: {
    publishTrack: async () => {},
    unpublishTrack: async (track: { stop(): void }) => track.stop(),
  },
} as unknown as Room;

Object.assign(window, {
  soundboardPicker: {
    deliver,
    /** as SoundboardBridge does when a call starts; clips are sent but not heard on this machine */
    joinCall() {
      soundboardPlayer.setMonitorLevel(0);
      soundboardPlayer.attach(room);
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <div style={{ padding: 40 }}>
    <DataStoresBridge />
    <SoundboardPopover serverId={1} trigger={<button>Open soundboard</button>} />
  </div>,
);
