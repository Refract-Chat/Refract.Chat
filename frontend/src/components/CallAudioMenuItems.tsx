import { Mic, SlidersHorizontal, Volume2 } from "lucide-react";

import {
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ui/context-menu";
import { CallVolumeControls } from "./CallVolumeControls";
import { InputModeChoice, SensitivityChoice, VoiceSettingsMenuItem } from "./VoiceProcessingMenuItems";
import { useLivekit, type AudioDeviceKind } from "../contexts/LivekitContext";
import { getDeviceLabel, useMediaDevices } from "../hooks/useMediaDevices";

/** the radio value standing for "whatever the system picks" */
const SYSTEM_DEFAULT = "__default__";

// choosing an output needs setSinkId on the audio context, which calls play through
const canChooseOutput = typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;

function DeviceChoice({
  kind,
  label,
  fallback,
  devices,
}: {
  kind: AudioDeviceKind;
  label: string;
  fallback: string;
  devices: MediaDeviceInfo[];
}) {
  const { audioInputDeviceId, audioOutputDeviceId, setAudioDevice } = useLivekit();
  const current = kind === "audioinput" ? audioInputDeviceId : audioOutputDeviceId;
  const Icon = kind === "audioinput" ? Mic : Volume2;

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <Icon size={16} />
        {label}
      </ContextMenuSubTrigger>

      <ContextMenuSubContent className="w-64">
        <ContextMenuRadioGroup
          value={current || SYSTEM_DEFAULT}
          onValueChange={(value) => void setAudioDevice(kind, value === SYSTEM_DEFAULT ? "" : value)}>
          <ContextMenuRadioItem value={SYSTEM_DEFAULT} className="cursor-pointer">
            System default
          </ContextMenuRadioItem>

          {devices.length > 0 && <ContextMenuSeparator />}

          {devices.map((device, index) => (
            <ContextMenuRadioItem key={device.deviceId} value={device.deviceId} className="cursor-pointer">
              <span className="truncate">{getDeviceLabel(device, index, fallback)}</span>
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/**
 * Which devices the call uses, how loud each direction is, and when your
 * microphone is sent. Noise suppression and the rest are on the settings
 * screen, a click away at the end.
 *
 * Only mounted while a menu is open, so listing devices - which can prompt for
 * microphone access - never happens just because the sidebar rendered.
 *
 * Shared by every right-click that leads to the call: your own row in a voice
 * channel, and the connection panel that stays on screen for the whole call.
 * `inputMode` adds the choice between voice activity and push to talk, for the
 * right-click that lands on the panel's microphone.
 */
export function CallAudioMenuItems({ inputMode = false }: { inputMode?: boolean }) {
  const { audioInputs, audioOutputs } = useMediaDevices();

  return (
    <>
      <DeviceChoice kind="audioinput" label="Input device" fallback="Microphone" devices={audioInputs} />
      {canChooseOutput && (
        <DeviceChoice kind="audiooutput" label="Output device" fallback="Speaker" devices={audioOutputs} />
      )}

      <ContextMenuSeparator />

      <ContextMenuSub>
        <ContextMenuSubTrigger className="cursor-pointer">
          <SlidersHorizontal size={16} />
          Volume controls
        </ContextMenuSubTrigger>

        <ContextMenuSubContent
          className="w-72 max-h-(--radix-context-menu-content-available-height) overflow-y-auto"
          onFocus={(event) => {
            if (event.target === event.currentTarget) {
              event.currentTarget.querySelector<HTMLInputElement>('input[type="range"]')?.focus();
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            event.preventDefault();
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('input[type="range"], button:not(:disabled)'),
            );
            const current = controls.indexOf(document.activeElement as HTMLElement);
            controls[(current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
          }}>
          <CallVolumeControls />
        </ContextMenuSubContent>
      </ContextMenuSub>
      <SensitivityChoice />

      {inputMode && (
        <>
          <ContextMenuSeparator />
          <InputModeChoice />
        </>
      )}

      <ContextMenuSeparator />

      <VoiceSettingsMenuItem />
    </>
  );
}
