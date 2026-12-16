import { useLivekit } from "../../contexts/LivekitContext";
import { useMediaDevices } from "../../hooks/useMediaDevices";
import { useMicPreview } from "../../hooks/useMicPreview";
import { CallVolumeControls } from "../CallVolumeControls";
import { MediaDeviceSelect } from "./MediaDeviceSelect";
import {
  InputModeSettings,
  MicTestCard,
  NoiseSuppressionSettings,
  SidetoneSettings,
  VoiceFilterSettings,
} from "./VoiceInputSettings";

const SECTION_HEADING = "text-foreground/90 font-medium uppercase text-xs tracking-wider";

export function AudioSettings() {
  const devices = useMediaDevices();
  return <AudioSettingsPanel devices={devices} />;
}

export function AudioSettingsPanel({ devices }: { devices: ReturnType<typeof useMediaDevices> }) {
  const { audioInputs, audioOutputs, loading } = devices;
  const { audioInputDeviceId, audioOutputDeviceId, setAudioDevice, audioSettings, updateAudioSettings } = useLivekit();
  // Preview uses the same settings and microphone processing as the running call.
  const micPreview = useMicPreview(audioSettings, audioInputDeviceId, audioOutputDeviceId);
  const voiceThreshold =
    audioSettings.inputMode === "pushToTalk"
      ? null
      : audioSettings.autoSensitivity
        ? micPreview.level.threshold
        : audioSettings.sensitivityDb;
  const hasInputDevices = audioInputs.length > 0;

  return (
    <div className="space-y-6">
      <section className="space-y-6" aria-labelledby="voice-settings-heading">
        <h3 id="voice-settings-heading" className={SECTION_HEADING}>
          Voice settings
        </h3>
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <section className="space-y-2" aria-labelledby="audio-input-heading">
            <h4 id="audio-input-heading" className="text-xs font-semibold uppercase text-foreground/70">
              Input device
            </h4>
            <MediaDeviceSelect
              devices={audioInputs}
              loading={loading}
              value={audioInputDeviceId || "__none"}
              onValueChange={(deviceId) => void setAudioDevice("audioinput", deviceId === "__none" ? "" : deviceId)}
              placeholder="Select Input Device"
              emptyLabel="No input devices found"
              deviceLabel="Microphone"
              includeSystemDefault
            />
          </section>

          <section className="space-y-2" aria-labelledby="audio-output-heading">
            <h4 id="audio-output-heading" className="text-xs font-semibold uppercase text-foreground/70">
              Output device
            </h4>
            <MediaDeviceSelect
              devices={audioOutputs}
              loading={loading}
              value={audioOutputDeviceId || "__none"}
              onValueChange={(deviceId) => void setAudioDevice("audiooutput", deviceId === "__none" ? "" : deviceId)}
              placeholder="Select Output Device"
              emptyLabel="No output devices found"
              deviceLabel="Speaker"
              includeSystemDefault
            />
          </section>
        </div>

        <CallVolumeControls layout="settings" />
      </section>
      {!loading && !hasInputDevices ? (
        <p className="text-sm text-foreground/60">
          Connect a microphone and allow microphone access to run a mic check.
        </p>
      ) : null}

      <MicTestCard preview={micPreview} disabled={loading || !hasInputDevices} threshold={voiceThreshold} />

      <InputModeSettings settings={audioSettings} onChange={updateAudioSettings} preview={micPreview} />

      <SidetoneSettings settings={audioSettings} onChange={updateAudioSettings} />

      <VoiceFilterSettings settings={audioSettings} onChange={updateAudioSettings} />

      <NoiseSuppressionSettings settings={audioSettings} onChange={updateAudioSettings} />
    </div>
  );
}
