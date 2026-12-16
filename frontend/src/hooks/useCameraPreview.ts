import { useCallback, useEffect, useState } from "react";

function previewError(error: unknown): string {
  const reason = error instanceof Error ? error.name : "";
  if (reason === "NotAllowedError") return "Allow camera access to see your camera here.";
  if (reason === "NotReadableError") return "Your camera is in use by another app.";
  if (reason === "NotFoundError" || reason === "OverconstrainedError") return "No camera was found.";
  return "Your camera couldn't be opened.";
}

/**
 * A look at a camera outside a call, while asked for.
 *
 * Nothing is opened until `start`, so the camera light only comes on when
 * someone wants to check how they look; it goes off again on `stop`, when the
 * component using it goes, and while switching to a different camera.
 */
export function useCameraPreview(deviceId: string) {
  const [running, setRunning] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let opened: MediaStream | null = null;
    setError(null);
    navigator.mediaDevices
      .getUserMedia({ video: deviceId ? { deviceId: { ideal: deviceId } } : true, audio: false })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        opened = media;
        setStream(media);
      })
      .catch((caught) => {
        if (cancelled) return;
        setError(previewError(caught));
        setRunning(false);
      });
    return () => {
      cancelled = true;
      opened?.getTracks().forEach((track) => track.stop());
      setStream(null);
    };
  }, [running, deviceId]);

  // the element is attached whenever it or the stream changes
  const videoRef = useCallback(
    (video: HTMLVideoElement | null) => {
      if (video && video.srcObject !== stream) video.srcObject = stream;
    },
    [stream],
  );

  return {
    running,
    stream,
    error,
    videoRef,
    start: useCallback(() => setRunning(true), []),
    stop: useCallback(() => setRunning(false), []),
  };
}
