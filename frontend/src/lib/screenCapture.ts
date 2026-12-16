import { LocalAudioTrack, LocalVideoTrack, Track } from "livekit-client";

export interface ScreenCaptureOptions {
  width: number;
  height: number;
  frameRate: number;
  audioEnabled: boolean;
}

// These standard display-capture hints are not yet in every TypeScript DOM
// version. Browsers may ignore them when their platform lacks audio capture.
type ScreenDisplayMediaOptions = DisplayMediaStreamOptions & {
  systemAudio: "include" | "exclude";
  windowAudio: "window" | "exclude";
};

/** The raw tracks of a picked surface, for a running share to switch over to. */
export interface ScreenSource {
  video: MediaStreamTrack;
  /** the surface's own sound, when one was asked for and the browser gave it */
  audio: MediaStreamTrack | null;
}

/** Ask for a surface with its sound, without microphone processing. */
export async function captureScreenSource({
  width,
  height,
  frameRate,
  audioEnabled,
}: ScreenCaptureOptions): Promise<ScreenSource> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error("Screen sharing is not supported in this browser.");
  }

  // Capped as well as asked for, so the browser captures at the chosen size
  // and rate rather than a 4K or HiDPI screen at its full size, scaled down
  // again on every frame. Which way up the surface is is only known once it
  // is picked, so both sides are held to the longer edge here, and
  // LivekitContext's constrainScreenCapture fits it to the box after.
  // (getDisplayMedia refuses min and exact.)
  const longEdge = Math.max(width, height);
  const options: ScreenDisplayMediaOptions = {
    video: {
      width: { ideal: width, max: longEdge },
      height: { ideal: height, max: longEdge },
      frameRate: { ideal: frameRate, max: frameRate },
    },
    audio: audioEnabled
      ? {
          channelCount: { ideal: 2 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        }
      : false,
    systemAudio: audioEnabled ? "include" : "exclude",
    windowAudio: audioEnabled ? "window" : "exclude",
  };

  // The installed LiveKit helper drops windowAudio, so request the stream
  // directly and wrap it with the same screen-share sources as that helper.
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  const video = stream.getVideoTracks()[0];
  const audio = (audioEnabled && stream.getAudioTracks()[0]) || null;
  for (const track of stream.getTracks()) {
    if (track !== video && track !== audio) track.stop();
  }
  if (!video) {
    audio?.stop();
    throw new Error("The selected source did not provide a video track.");
  }
  return { video, audio };
}

/** Capture the selected surface with its sound, as tracks ready to publish. */
export async function captureScreenTracks(
  options: ScreenCaptureOptions,
): Promise<Array<LocalVideoTrack | LocalAudioTrack>> {
  const { video, audio } = await captureScreenSource(options);
  const videoTrack = new LocalVideoTrack(video, undefined, false);
  videoTrack.source = Track.Source.ScreenShare;
  if (!audio) return [videoTrack];
  const audioTrack = new LocalAudioTrack(audio, undefined, false);
  audioTrack.source = Track.Source.ScreenShareAudio;
  return [videoTrack, audioTrack];
}
