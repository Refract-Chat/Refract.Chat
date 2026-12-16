import { AudioSession } from "@livekit/react-native";
import { Platform } from "react-native";

import { withTimeout } from "./rtcAuthorization";

/** Release Android's route before a replacement call can start its audio switch. */
export async function stopCallAudioSession(): Promise<void> {
  await AudioSession.stopAudioSession();
  if (Platform.OS !== "android") return;

  // LiveKit's Android stopAudioSession bridge returns before its main-thread
  // AudioSwitch teardown. Starting again while that switch still exists skips
  // startup, then the queued stop removes the new call's route. An empty output
  // list confirms the switch has actually been cleared (LiveKit RN 3.x).
  const released = async () => {
    const deadline = Date.now() + 2_000;
    while ((await AudioSession.getAudioOutputs()).length > 0) {
      if (Date.now() >= deadline) throw new Error("The previous call's audio route did not close.");
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
  };
  await withTimeout(released(), 2_500, "The previous call's audio route did not close.");
}
