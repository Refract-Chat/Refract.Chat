/**
 * Everything the call needs from livekit and the capture code at run time,
 * kept out of the page's first download: it is loaded when a call or a share
 * starts (lib/voice/loadEngine.ts), not when the app opens. Modules the app
 * loads at startup import livekit for its types only.
 */
export {
  ConnectionState,
  createLocalVideoTrack,
  LocalAudioTrack,
  RoomEvent,
  supportsAV1,
  supportsVP9,
} from "livekit-client";
export { captureScreenSource, captureScreenTracks } from "../screenCapture";
