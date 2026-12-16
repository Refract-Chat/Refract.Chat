import { useState, useEffect } from "react";
import { Video } from "lucide-react";
import { Switch } from "../ui/switch";
import { useLivekit } from "../../contexts/LivekitContext";
import { useMediaDevices } from "../../hooks/useMediaDevices";
import { useCameraPreview } from "../../hooks/useCameraPreview";
import { MIRRORED_VIDEO_CLASS, useMirrorCamera } from "../../hooks/useMirrorCamera";
import { MediaDeviceSelect } from "./MediaDeviceSelect";
import { InfoHint } from "../ui/info-hint";

export function VideoSettings() {
  const devices = useMediaDevices();
  return <VideoSettingsPanel devices={devices} />;
}

export function VideoSettingsPanel({ devices }: { devices: ReturnType<typeof useMediaDevices> }) {
  const { videoInputs, loading } = devices;
  const { setCameraDevice } = useLivekit();
  const [mirrorCamera, setMirrorCamera] = useMirrorCamera();
  const hasVideoDevices = videoInputs.length > 0;
  const [selectedCameraDeviceId, setSelectedCameraDeviceId] = useState(() => {
    if (typeof window === "undefined") return "__none";
    return window.localStorage.getItem("chat-app-selected-camera-device") || "__none";
  });

  useEffect(() => {
    if (videoInputs.length === 0) {
      setSelectedCameraDeviceId("__none");
      return;
    }

    const hasSelectedCamera = videoInputs.some((device) => device.deviceId === selectedCameraDeviceId);
    if (!hasSelectedCamera) {
      setSelectedCameraDeviceId(videoInputs[0].deviceId);
    }
  }, [videoInputs, selectedCameraDeviceId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.localStorage.setItem("chat-app-selected-camera-device", selectedCameraDeviceId);
  }, [selectedCameraDeviceId]);

  const preview = useCameraPreview(selectedCameraDeviceId === "__none" ? "" : selectedCameraDeviceId);

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Video Settings</h3>
      <div className="space-y-4">
        <div className="aspect-video bg-foreground/5 rounded-xl border border-foreground/10 flex items-center justify-center relative overflow-hidden">
          {preview.stream ? (
            <video
              ref={preview.videoRef}
              autoPlay
              muted
              playsInline
              aria-label="Your camera"
              data-mirrored={mirrorCamera || undefined}
              className={`h-full w-full object-cover ${mirrorCamera ? MIRRORED_VIDEO_CLASS : ""}`}
            />
          ) : (
            <>
              <div className="absolute inset-0 bg-gradient-to-br from-indigo-900/20 to-purple-900/20" />
              <div className="text-center z-10 px-4">
                <div className="w-16 h-16 bg-foreground/10 rounded-full flex items-center justify-center mx-auto mb-3">
                  <Video size={32} className="text-foreground/80" />
                </div>
                <p className="text-foreground/60">
                  {preview.error ?? (preview.running ? "Opening your camera..." : "See how you look before a call")}
                </p>
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          disabled={loading || !hasVideoDevices}
          onClick={preview.running ? preview.stop : preview.start}
          className="rounded-lg border border-foreground/15 bg-foreground/10 px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/15 disabled:opacity-50">
          {preview.running ? "Stop camera test" : "Test camera"}
        </button>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Mirror my camera</h4>
              <InfoHint>
                Show your own camera flipped, like a mirror. Only you see it this way: everyone else sees it the right
                way round.
              </InfoHint>
            </div>
          </div>
          <Switch checked={mirrorCamera} onCheckedChange={setMirrorCamera} aria-label="Mirror my camera" />
        </div>

        <div className="space-y-2">
          <label className="text-xs font-semibold text-foreground/70">CAMERA</label>
          <MediaDeviceSelect
            devices={videoInputs}
            loading={loading}
            value={selectedCameraDeviceId}
            onValueChange={(deviceId) => {
              setSelectedCameraDeviceId(deviceId);
              // a camera that is on in a call moves over to it straight away
              void setCameraDevice(deviceId === "__none" ? "" : deviceId);
            }}
            placeholder="Select Camera"
            emptyLabel="No cameras found"
            deviceLabel="Camera"
          />
        </div>

        {!loading && !hasVideoDevices ? (
          <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/10">
            <h4 className="text-foreground font-medium text-sm">No Camera Devices Detected</h4>
            <p className="text-foreground/60 text-sm mt-1">
              Check your camera connection and allow camera access for Refract.Chat in your browser or app settings.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
