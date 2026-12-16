import type { ComponentType } from "react";
import { Bell, Megaphone, Mic, MonitorUp, Speech, Volume2 } from "lucide-react";
import {
  DEFAULT_VOLUME_PERCENT,
  MAX_MASTER_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
  VOLUME_STEP_PERCENT,
  masterVolumePercent,
} from "@refract-chat/sdk";

import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { notificationVolumePercent, soundboardVolumePercent } from "../lib/soundVolume";
import { Slider } from "./ui/slider";

interface LevelSliderProps {
  icon: ComponentType<{ size?: number }>;
  label: string;
  hint: string;
  value: number;
  disabled?: boolean;
  layout?: "menu" | "settings";
  onChange: (value: number) => void;
}

function LevelSlider({ icon: Icon, label, hint, value, disabled, layout = "menu", onChange }: LevelSliderProps) {
  const settingsLayout = layout === "settings";
  return (
    <div className={settingsLayout ? "space-y-3 min-w-0" : "space-y-1.5 px-2 py-1.5"} role="group" aria-label={label}>
      <div className={settingsLayout ? "flex items-baseline justify-between gap-2" : "flex items-center gap-2 text-sm"}>
        {!settingsLayout && <Icon size={16} />}
        <span className={settingsLayout ? "text-xs font-semibold uppercase text-foreground/70" : undefined}>
          {label}
        </span>
        <output
          className={
            settingsLayout ? "text-xs tabular-nums text-foreground/50" : "ml-auto tabular-nums text-foreground/70"
          }>
          {value}%
        </output>
      </div>

      {settingsLayout ? (
        <Slider
          value={[value]}
          onValueChange={([next]) => onChange(masterVolumePercent(next))}
          min={MIN_VOLUME_PERCENT}
          max={MAX_MASTER_VOLUME_PERCENT}
          step={VOLUME_STEP_PERCENT}
          disabled={disabled}
          aria-label={label}
          formatValue={(next) => `${next}%`}
          showValueTooltip={false}
        />
      ) : (
        <input
          type="range"
          aria-label={label}
          title={hint}
          min={MIN_VOLUME_PERCENT}
          max={MAX_MASTER_VOLUME_PERCENT}
          step={VOLUME_STEP_PERCENT}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(masterVolumePercent(Number(event.target.value)))}
          className="w-full cursor-pointer accent-[var(--primary)] disabled:opacity-50"
        />
      )}

      <div
        className={
          settingsLayout
            ? "flex items-start justify-between gap-3 text-[11px] text-foreground/40"
            : "flex items-center justify-between text-xs text-foreground/50"
        }>
        <span>{hint}</span>
        {(!settingsLayout || value !== DEFAULT_VOLUME_PERCENT) && (
          <button
            type="button"
            onClick={() => onChange(DEFAULT_VOLUME_PERCENT)}
            disabled={disabled || value === DEFAULT_VOLUME_PERCENT}
            className="text-foreground/60 hover:text-foreground disabled:opacity-40 disabled:hover:text-foreground/60">
            Reset
          </button>
        )}
      </div>
    </div>
  );
}

export type CallVolumeLevel =
  | "inputVolume"
  | "outputVolume"
  | "voiceVolume"
  | "streamVolume"
  | "soundboardVolume"
  | "notificationVolume";

interface CallVolumeControlsProps {
  levels?: readonly CallVolumeLevel[];
  layout?: "menu" | "settings";
  inputDisabled?: boolean;
}

/**
 * Every level that shapes a call, in one place: what goes out of your
 * microphone, what comes back in overall, and each kind of incoming audio on
 * its own - voices, shared screens, the soundboard and app sounds - so any one
 * can be turned down without touching the others.
 *
 * Rendered inside a context menu, so the arrow and Home/End keys are held back
 * from the menu's own roving focus - otherwise dragging a slider by keyboard
 * would move the menu selection instead.
 */
export function CallVolumeControls({ levels, layout = "menu", inputDisabled = false }: CallVolumeControlsProps) {
  const { audioSettings, updateAudioSettings } = useLivekit();
  const { preferences, updatePreferences } = usePreferences();

  const controls: (LevelSliderProps & { id: CallVolumeLevel })[] = [
    {
      id: "inputVolume",
      icon: Mic,
      label: "Input volume",
      hint: "How loud your microphone is sent.",
      value: masterVolumePercent(audioSettings.inputVolume),
      disabled: inputDisabled,
      onChange: (inputVolume) => updateAudioSettings({ inputVolume }),
    },
    {
      id: "outputVolume",
      icon: Volume2,
      label: "Output volume",
      hint: "How loud all incoming call audio plays.",
      value: masterVolumePercent(audioSettings.outputVolume),
      onChange: (outputVolume) => updateAudioSettings({ outputVolume }),
    },
    {
      id: "voiceVolume",
      icon: Speech,
      label: "Voices",
      hint: "How loud everyone talking is played.",
      value: masterVolumePercent(audioSettings.voiceVolume),
      onChange: (voiceVolume) => updateAudioSettings({ voiceVolume }),
    },
    {
      id: "streamVolume",
      icon: MonitorUp,
      label: "Streams",
      hint: "How loud shared-screen audio plays.",
      value: masterVolumePercent(audioSettings.streamVolume),
      onChange: (streamVolume) => updateAudioSettings({ streamVolume }),
    },
    {
      id: "soundboardVolume",
      icon: Megaphone,
      label: "Soundboard",
      hint: "How loud soundboard clips play.",
      value: soundboardVolumePercent(preferences.soundboardVolume),
      onChange: (soundboardVolume) => updatePreferences({ soundboardVolume }),
    },
    {
      id: "notificationVolume",
      icon: Bell,
      label: "Notifications",
      hint: "How loud message, call and join sounds play.",
      value: notificationVolumePercent(preferences.notificationVolume),
      onChange: (notificationVolume) => updatePreferences({ notificationVolume }),
    },
  ];

  return (
    <div
      className={
        layout === "settings"
          ? levels?.length === 1
            ? "grid grid-cols-1 gap-x-6 gap-y-6"
            : "grid grid-cols-1 gap-x-6 gap-y-6 sm:grid-cols-2"
          : undefined
      }
      onKeyDown={(event) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(event.key))
          event.stopPropagation();
      }}>
      {controls
        .filter(({ id }) => !levels || levels.includes(id))
        .map(({ id, ...control }) => (
          <LevelSlider key={id} {...control} layout={layout} />
        ))}
    </div>
  );
}
