import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

interface CallServiceModule {
  start(title: string, text: string, microphone: boolean, camera: boolean): boolean;
  stop(): void;
}

// Android only: iOS keeps a call alive through its audio and voip background
// modes. Optional, so a build made before this module existed still runs.
const native = Platform.OS === "android" ? requireOptionalNativeModule<CallServiceModule>("RefractCallService") : null;

/** Hold the call open in the background, with an ongoing notification. Safe to call again to update it. */
export function startCallService(title: string, text: string, uses: { microphone: boolean; camera: boolean }): void {
  try {
    native?.start(title, text, uses.microphone, uses.camera);
  } catch (error) {
    console.warn("couldn't start the call service", error);
  }
}

export function stopCallService(): void {
  try {
    native?.stop();
  } catch (error) {
    console.warn("couldn't stop the call service", error);
  }
}
