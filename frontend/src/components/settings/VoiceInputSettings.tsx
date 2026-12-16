import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { MAX_MASTER_VOLUME_PERCENT, MIN_VOLUME_PERCENT, VOLUME_STEP_PERCENT } from "@refract-chat/sdk";

import { Slider } from "../ui/slider";
import { Switch } from "../ui/switch";
import { cn } from "../ui/utils";
import type { MicLevel, useMicPreview } from "../../hooks/useMicPreview";
import {
  MAX_PUSH_TO_TALK_RELEASE_MS,
  MAX_SENSITIVITY_DB,
  MIN_SENSITIVITY_DB,
  normalizeVoiceInput,
  useEnhancedAvailability,
  type NoiseSuppressionMode,
  type PushToTalkBinding,
  type VoiceInputSettings as VoiceInputSettingsValues,
} from "../../lib/micPipeline";
import { keyBinding, mouseBinding, setRecordingBinding, typesCharacter } from "../../lib/pushToTalk";
import { getVoiceFilterFailure, subscribeVoiceFilterFailure } from "../../lib/voiceFilters";
import { DEFAULT_VOICE_FILTER_OPTIONS, VOICE_FILTER_CONTROLS } from "../../lib/voiceFilterSettings";
import { appAudio } from "../../lib/audio";
import { InfoHint } from "../ui/info-hint";

type MicPreview = ReturnType<typeof useMicPreview>;

interface VoiceSettingsProps {
  settings: VoiceInputSettingsValues;
  onChange: (settings: Partial<VoiceInputSettingsValues>) => void;
}

const SECTION_HEADING = "text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4";
const BUTTON =
  "bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 px-4 py-2 rounded-lg text-sm font-medium transition-opacity disabled:opacity-50 disabled:cursor-not-allowed";

const METER_BARS = 40;
const meterFraction = (db: number) =>
  Math.min(1, Math.max(0, (db - MIN_SENSITIVITY_DB) / (MAX_SENSITIVITY_DB - MIN_SENSITIVITY_DB)));

export function VoiceFilterSettings({ settings, onChange }: VoiceSettingsProps) {
  const voice = normalizeVoiceInput(settings);
  const enabled = voice.voiceFilter !== "off";
  const failure = useSyncExternalStore(subscribeVoiceFilterFailure, getVoiceFilterFailure, () => null);
  const unsupported = typeof AudioWorkletNode === "undefined" || typeof WebAssembly === "undefined";
  const unavailable = !!failure || unsupported;
  return (
    <div className="space-y-4" role="group" aria-label="Voice mods">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center">
          <h3 className={SECTION_HEADING + " !mb-0"}>Voice Mods</h3>
          {/* about the sliders, so with them: switched off, the block is its name and its switch */}
          {enabled && (
            <InfoHint>
              Adjust your voice with the sliders, then use Mic Check to hear it. Your settings also apply in calls, and
              are processed on your device.
            </InfoHint>
          )}
        </div>
        <Switch
          checked={enabled}
          disabled={unavailable && !enabled}
          onCheckedChange={(checked) =>
            onChange({ voiceFilter: checked ? "custom" : "off", voiceFilterOptions: voice.voiceFilterOptions })
          }
          aria-label="Enable voice mods"
        />
      </div>
      {enabled && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5 rounded-xl border border-foreground/10 bg-foreground/5 p-4">
            {VOICE_FILTER_CONTROLS.map((control) => {
              const amount = voice.voiceFilterOptions[control.key];
              const format = (value: number) =>
                control.unit === "%"
                  ? `${Math.round(value)}%`
                  : `${value > 0 ? "+" : ""}${Number(value.toFixed(2))} ${control.unit}`;
              return (
                <div key={control.key} className={cn("space-y-2", unavailable && "opacity-50")}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm text-foreground font-medium">{control.label}</span>
                    <output className="text-xs text-foreground/60 tabular-nums">{format(amount)}</output>
                  </div>
                  <Slider
                    value={[amount]}
                    min={control.min}
                    max={control.max}
                    step={control.step}
                    disabled={unavailable}
                    aria-label={control.label}
                    formatValue={format}
                    onValueChange={([value]) =>
                      onChange({
                        voiceFilter: "custom",
                        voiceFilterOptions: { ...voice.voiceFilterOptions, [control.key]: value },
                      })
                    }
                  />
                  <div className="flex justify-between text-[11px] text-foreground/40">
                    <span>{control.low}</span>
                    <span>{control.high}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              className={BUTTON}
              aria-label="Reset voice mods"
              onClick={() =>
                onChange({ voiceFilter: voice.voiceFilter, voiceFilterOptions: { ...DEFAULT_VOICE_FILTER_OPTIONS } })
              }>
              Reset
            </button>
          </div>
        </>
      )}
      {failure ? (
        <p role="status" className="text-amber-400/90 text-xs">
          Voice filters couldn't start. Your ordinary voice is used with your input mode still applied. Reload to try
          again.
        </p>
      ) : unsupported ? (
        <p role="status" className="text-amber-400/90 text-xs">
          Voice filters aren't supported in this browser. Try Chrome, Edge or the desktop app.
        </p>
      ) : null}
    </div>
  );
}

/** Sidetone has its own section so it stays compact when voice mods are off. */
export function SidetoneSettings({ settings, onChange }: VoiceSettingsProps) {
  const voice = normalizeVoiceInput(settings);
  const enabled = voice.voiceFilter !== "off";
  const failure = useSyncExternalStore(subscribeVoiceFilterFailure, getVoiceFilterFailure, () => null);
  const unavailable = !!failure || typeof AudioWorkletNode === "undefined" || typeof WebAssembly === "undefined";
  return (
    <div className="space-y-3 rounded-xl border border-foreground/10 p-4" role="group" aria-label="Sidetone">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="flex items-center">
            <h3 className={SECTION_HEADING + " !mb-0"}>Sidetone</h3>
            <InfoHint>Hear your filtered voice in calls. Use headphones to prevent feedback.</InfoHint>
          </div>
          {!enabled && <p className="text-xs text-foreground/40 mt-1">Enable Voice Mods to use sidetone.</p>}
        </div>
        <Switch
          checked={voice.voiceFilterSidetone}
          disabled={!enabled || unavailable}
          aria-label="Enable sidetone"
          onCheckedChange={(checked) => onChange({ voiceFilterSidetone: checked })}
        />
      </div>
      {voice.voiceFilterSidetone && enabled && (
        <div className={cn("space-y-2", unavailable && "opacity-50")}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-sm text-foreground/70">Sidetone volume</span>
            <output className="text-xs text-foreground/60 tabular-nums">
              {Math.round(voice.voiceFilterSidetoneVolume)}%
            </output>
          </div>
          <Slider
            value={[voice.voiceFilterSidetoneVolume]}
            showValueTooltip={false}
            formatValue={(value) => `${value}%`}
            min={MIN_VOLUME_PERCENT}
            max={MAX_MASTER_VOLUME_PERCENT}
            step={VOLUME_STEP_PERCENT}
            disabled={unavailable}
            aria-label="Sidetone volume"
            onValueChange={([value]) => onChange({ voiceFilterSidetoneVolume: value })}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The mic level on the same scale as the sensitivity slider, so the threshold
 * marker sits over the slider's thumb. Green is what would be sent; amber is
 * what the gate or push to talk is holding back.
 */
export function LevelMeter({ level, threshold }: { level: MicLevel; threshold?: number | null }) {
  const lit = Math.round(meterFraction(level.db) * METER_BARS);
  return (
    <div
      className="relative h-3 bg-foreground/5 rounded-full overflow-hidden flex items-center"
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={MIN_SENSITIVITY_DB}
      aria-valuemax={MAX_SENSITIVITY_DB}
      aria-valuenow={Math.round(level.db)}>
      <div className="h-full w-full flex gap-[2px] items-center px-1">
        {Array.from({ length: METER_BARS }).map((_, i) => (
          <div
            key={i}
            className={cn(
              "h-1/2 flex-1 min-w-0 rounded-full transition-colors duration-75",
              i < lit ? (level.open ? "bg-green-500" : "bg-amber-500/80") : "bg-foreground/10",
            )}
          />
        ))}
      </div>
      {threshold !== undefined && threshold !== null && (
        <div
          className="absolute top-0 bottom-0 w-0.5 bg-foreground/70"
          style={{ left: `${meterFraction(threshold) * 100}%` }}
          aria-hidden
        />
      )}
    </div>
  );
}

export function MicTestCard({
  preview,
  disabled,
  threshold,
}: {
  preview: MicPreview;
  disabled: boolean;
  threshold: number | null;
}) {
  return (
    <div className="bg-foreground/5 rounded-xl p-4 border border-foreground/10">
      <div className="flex items-center justify-between mb-4 gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Mic Check</h4>
            <InfoHint>
              Hear yourself the way others do, with your voice filter, noise suppression and input mode applied.
            </InfoHint>
          </div>
        </div>
        <button
          onClick={() => (preview.testing ? preview.stop() : void preview.start())}
          disabled={disabled}
          className={cn(BUTTON, "shrink-0")}>
          {preview.testing ? "Stop Check" : "Let's Check"}
        </button>
      </div>
      <LevelMeter level={preview.level} threshold={preview.testing ? threshold : null} />
      <div className="flex items-center justify-between mt-3 gap-4">
        {preview.error ? (
          <p className="text-red-400 text-xs">{preview.error}</p>
        ) : (
          <p className="text-foreground/40 text-xs">
            {preview.testing ? "Listening to microphone input..." : "Start a mic check to verify your input level."}
          </p>
        )}
        <div className="flex shrink-0 items-center">
          <label className="flex items-center gap-2 text-xs text-foreground/60">
            Play my voice back
            <Switch checked={preview.playback} onCheckedChange={preview.setPlayback} aria-label="Play my voice back" />
          </label>
          <InfoHint>Use headphones, or your speakers will feed back into the mic.</InfoHint>
        </div>
      </div>
    </div>
  );
}

const NOISE_MODES: { value: NoiseSuppressionMode; label: string; description: string }[] = [
  {
    value: "enhanced",
    label: "Enhanced",
    description:
      "Reduces keyboards, fans and background noise on your device. Automatic sensitivity uses speech detection to keep noise from opening your mic. Other people's voices may still be heard.",
  },
  {
    value: "standard",
    label: "Standard",
    description: "Your browser's built-in noise suppression, with lower processing overhead.",
  },
  {
    value: "off",
    label: "Off",
    description:
      "Disables noise suppression. Input sensitivity and push to talk still control when your mic sends audio.",
  },
];

export function NoiseSuppressionSettings({
  settings,
  onChange,
}: {
  settings: VoiceInputSettingsValues & { echoCancellation?: boolean; autoGainControl?: boolean };
  onChange: (
    settings: Partial<VoiceInputSettingsValues & { echoCancellation: boolean; autoGainControl: boolean }>,
  ) => void;
}) {
  const mode = normalizeVoiceInput(settings).noiseSuppressionMode;
  const availability = useEnhancedAvailability();

  let fallback: string | null = null;
  if (mode === "enhanced" && availability.available === false) {
    fallback =
      availability.reason === "sample-rate"
        ? `Enhanced needs 48 kHz audio, and this browser runs your audio at ${(availability.sampleRate ?? 0) / 1000} kHz, so Standard is used instead. Chrome, Edge or the desktop app can run it.`
        : availability.reason === "unsupported"
          ? "This browser can't run Enhanced, so Standard is used instead."
          : "Enhanced couldn't load, so Standard is used instead. Reloading the app may fix it.";
  }

  return (
    <div className="space-y-4">
      <h3 className={SECTION_HEADING}>Noise Suppression</h3>
      <div className="space-y-4" role="radiogroup" aria-label="Noise suppression">
        {NOISE_MODES.map((option) => (
          <div key={option.value} className="flex items-start gap-3">
            <div className="mt-1">
              <input
                type="radio"
                name="noise-suppression"
                id={`noise-${option.value}`}
                checked={mode === option.value}
                onChange={() => onChange({ noiseSuppressionMode: option.value })}
                className="accent-indigo-500 w-4 h-4"
              />
            </div>
            <div>
              <div className="flex items-center">
                <label htmlFor={`noise-${option.value}`} className="text-foreground font-medium block">
                  {option.label}
                </label>
                <InfoHint>{option.description}</InfoHint>
              </div>
            </div>
          </div>
        ))}
      </div>
      {fallback && <p className="text-amber-400/90 text-xs">{fallback}</p>}
      {typeof settings.echoCancellation === "boolean" && (
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <label htmlFor="mic-echo-cancellation" className="text-foreground font-medium">
                Echo cancellation
              </label>
              <InfoHint>Reduces call audio from your speakers being picked up by the mic.</InfoHint>
            </div>
          </div>
          <Switch
            id="mic-echo-cancellation"
            checked={settings.echoCancellation}
            onCheckedChange={(echoCancellation) => onChange({ echoCancellation })}
          />
        </div>
      )}
      {typeof settings.autoGainControl === "boolean" && (
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <label htmlFor="mic-auto-gain" className="text-foreground font-medium">
                Automatic microphone volume
              </label>
              <InfoHint>Keeps your voice level steady. May also raise residual background noise.</InfoHint>
            </div>
          </div>
          <Switch
            id="mic-auto-gain"
            checked={settings.autoGainControl}
            onCheckedChange={(autoGainControl) => onChange({ autoGainControl })}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Click, then press the key or mouse button to use. Escape cancels. The main
 * and secondary mouse buttons are left alone so the screen stays clickable.
 *
 * Listening happens on the window in the capture phase, ahead of the settings
 * dialog, which would otherwise close on Escape.
 *
 * Push to mute's key is chosen the same way; `name` says which this is.
 */
export function PushToTalkKeyInput({
  value,
  onChange,
  recording,
  onRecordingChange,
  name = "push to talk",
}: {
  value: PushToTalkBinding | null;
  onChange: (binding: PushToTalkBinding | null) => void;
  recording: boolean;
  onRecordingChange: (recording: boolean) => void;
  name?: "push to talk" | "push to mute";
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onRecordingChangeRef = useRef(onRecordingChange);
  onRecordingChangeRef.current = onRecordingChange;

  useEffect(() => {
    if (!recording) return;
    setRecordingBinding(true);
    let swallowButton: number | null = null;

    const finish = (binding: PushToTalkBinding | null) => {
      if (binding) onChangeRef.current(binding);
      onRecordingChangeRef.current(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") return finish(null);
      const binding = keyBinding(event);
      if (binding) finish(binding);
    };
    const onMouseDown = (event: MouseEvent) => {
      const binding = mouseBinding(event);
      if (!binding) {
        // clicking anywhere else gives up, clicking the button itself keeps listening
        if (!buttonRef.current?.contains(event.target as Node)) finish(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      // the matching mouseup would otherwise go back a page
      swallowButton = event.button;
      finish(binding);
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === swallowButton) event.preventDefault();
    };
    const cancel = () => finish(null);

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      setRecordingBinding(false);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("blur", cancel);
      // left a moment longer, for the mouseup of the button just bound
      setTimeout(() => window.removeEventListener("mouseup", onMouseUp, true), 1000);
    };
  }, [recording]);

  return (
    <div className="flex items-center gap-2">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => onRecordingChange(true)}
        aria-label={recording ? "Press a key or mouse button" : `Change ${name} key`}
        className={cn(
          "min-w-44 h-10 px-4 rounded-lg border text-sm font-medium text-left transition-colors",
          recording
            ? "border-indigo-400 bg-indigo-500/10 text-foreground animate-pulse"
            : "border-foreground/10 bg-foreground/5 text-foreground hover:bg-foreground/10",
        )}>
        {recording ? "Press a key or mouse button…" : (value?.label ?? "Click to set a key")}
      </button>
      {value && !recording && (
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label={`Clear ${name} key`}
          className="h-10 w-10 flex items-center justify-center rounded-lg text-foreground/50 hover:text-foreground hover:bg-foreground/10">
          <X size={16} />
        </button>
      )}
    </div>
  );
}

const SENSITIVITY_MODES = [
  {
    id: "sensitivity-auto",
    auto: true,
    title: "Automatic",
    description: "Enhanced detects speech. Standard and Off adjust the threshold to your background noise.",
  },
  {
    id: "sensitivity-manual",
    auto: false,
    title: "Manual",
    description: "You choose the level with the slider. Below it, you aren't transmitted.",
  },
] as const;

/** the desktop app hears the key through the system (lib/globalPushToTalk), a browser only while focused */
const hearsKeyEverywhere = () =>
  typeof window !== "undefined" &&
  typeof (window as { electronAPI?: { setPushToTalkBinding?: unknown } }).electronAPI?.setPushToTalkBinding ===
    "function";

export function InputModeSettings({ settings, onChange, preview }: VoiceSettingsProps & { preview: MicPreview }) {
  const voice = normalizeVoiceInput(settings);
  const pushToTalk = voice.inputMode === "pushToTalk";
  const [recording, setRecording] = useState(false);
  const [recordingMuteKey, setRecordingMuteKey] = useState(false);

  const choosePushToTalk = () => {
    onChange({ inputMode: "pushToTalk" });
    // there is nothing to press yet, so go straight to choosing something
    if (!voice.pushToTalkKey) setRecording(true);
  };

  return (
    <div className="space-y-4">
      <h3 className={SECTION_HEADING}>Input Mode</h3>

      <div className="space-y-4" role="radiogroup" aria-label="Input mode">
        <div className="flex items-start gap-3">
          <div className="mt-1">
            <input
              type="radio"
              name="input-mode"
              id="voice-activity"
              checked={!pushToTalk}
              onChange={() => onChange({ inputMode: "voiceActivity" })}
              className="accent-indigo-500 w-4 h-4"
            />
          </div>
          <div>
            <div className="flex items-center">
              <label htmlFor="voice-activity" className="text-foreground font-medium block">
                Voice Activity
              </label>
              <InfoHint>Transmit whenever you're speaking.</InfoHint>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <div className="mt-1">
            <input
              type="radio"
              name="input-mode"
              id="ptt"
              checked={pushToTalk}
              onChange={choosePushToTalk}
              className="accent-indigo-500 w-4 h-4"
            />
          </div>
          <div>
            <div className="flex items-center">
              <label htmlFor="ptt" className="text-foreground font-medium block">
                Push to Talk
              </label>
              <InfoHint>Only transmit voice while a key is held.</InfoHint>
            </div>
          </div>
        </div>
      </div>

      {!pushToTalk && (
        <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium text-sm">Input Sensitivity</h4>
              <InfoHint>How loud you have to be before you're transmitted.</InfoHint>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Input sensitivity">
            {SENSITIVITY_MODES.map((option) => (
              <label
                key={option.id}
                htmlFor={option.id}
                className="flex items-start gap-3 rounded-lg border border-foreground/10 p-3 cursor-pointer transition-colors hover:bg-foreground/5 has-[:checked]:border-indigo-400/70 has-[:checked]:bg-indigo-500/10">
                <input
                  type="radio"
                  name="input-sensitivity"
                  id={option.id}
                  checked={voice.autoSensitivity === option.auto}
                  onChange={() => onChange({ autoSensitivity: option.auto })}
                  aria-labelledby={`${option.id}-title`}
                  aria-describedby={`${option.id}-description`}
                  className="accent-indigo-500 w-4 h-4 mt-0.5 shrink-0"
                />
                <span className="flex items-center">
                  <span id={`${option.id}-title`} className="text-foreground font-medium text-sm block">
                    {option.title}
                  </span>
                  <InfoHint id={`${option.id}-description`} label={`About ${option.title}`}>
                    {option.description}
                  </InfoHint>
                </span>
              </label>
            ))}
          </div>

          <div className="space-y-3">
            {!voice.autoSensitivity && (
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-semibold text-foreground/70">THRESHOLD</span>
                <output className="text-xs tabular-nums text-foreground/50">
                  {voice.sensitivityDb <= MIN_SENSITIVITY_DB ? "Always on" : `${voice.sensitivityDb} dB`}
                </output>
              </div>
            )}
            <LevelMeter
              level={preview.level}
              // automatic: where the threshold has settled for the room, once the mic check is running
              threshold={
                voice.autoSensitivity ? (preview.testing ? preview.level.threshold : null) : voice.sensitivityDb
              }
            />
            {!voice.autoSensitivity && (
              <Slider
                value={[voice.sensitivityDb]}
                onValueChange={([value]) => onChange({ sensitivityDb: value })}
                min={MIN_SENSITIVITY_DB}
                max={MAX_SENSITIVITY_DB}
                step={1}
                aria-label="Input sensitivity threshold"
                className="w-full"
              />
            )}
            <p className="text-[11px] text-foreground/40">
              {preview.testing
                ? "Speak normally: the bar should go green when you talk and stay amber when you don't."
                : "Run the mic check above to see your level against the threshold."}
              {!voice.autoSensitivity && " All the way left sends everything your mic picks up."}
            </p>
          </div>
        </div>
      )}

      {/* push to talk the other way round, so it is offered where push to talk is not in use */}
      {!pushToTalk && (
        <div
          className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-4"
          role="group"
          aria-label="Push to mute">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium text-sm">Push to Mute</h4>
              <InfoHint>
                Hold a key to mute your microphone for as long as it is down, for a cough or a word to someone in the
                room. Nothing is muted until you choose one.
              </InfoHint>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-2">
              <span className="flex items-center">
                <span className="text-xs font-semibold text-foreground/70 block">SHORTCUT</span>
                <InfoHint>
                  {hearsKeyEverywhere()
                    ? "Push to mute also works while Refract.Chat is in the background."
                    : "Push to mute works while this tab is focused. Browsers don't let a page hear keys pressed in other windows, so leaving the tab ends the mute."}
                  {voice.pushToMuteKey && typesCharacter(voice.pushToMuteKey)
                    ? " It doesn't trigger while you're typing in a text box."
                    : ""}
                </InfoHint>
              </span>
              <PushToTalkKeyInput
                name="push to mute"
                value={voice.pushToMuteKey}
                onChange={(binding) => onChange({ pushToMuteKey: binding })}
                recording={recordingMuteKey}
                onRecordingChange={setRecordingMuteKey}
              />
            </div>
            {voice.pushToMuteKey && (
              <span
                className={cn(
                  "flex items-center gap-2 text-xs font-medium rounded-full px-3 py-1",
                  preview.pushToMuteHeld ? "bg-amber-500/15 text-amber-400" : "bg-foreground/5 text-foreground/50",
                )}
                aria-live="polite">
                <span
                  className={cn("w-2 h-2 rounded-full", preview.pushToMuteHeld ? "bg-amber-500" : "bg-foreground/30")}
                />
                {preview.pushToMuteHeld ? "Muted" : "Not muted"}
              </span>
            )}
          </div>
        </div>
      )}

      {pushToTalk && (
        <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-2">
              <span className="flex items-center">
                <label className="text-xs font-semibold text-foreground/70 block">SHORTCUT</label>
                <InfoHint>
                  {hearsKeyEverywhere()
                    ? "Push to talk also works while Refract.Chat is in the background."
                    : "Push to talk works while this tab is focused. Browsers don't let a page hear keys pressed in other windows."}
                  {voice.pushToTalkKey && typesCharacter(voice.pushToTalkKey)
                    ? " It doesn't trigger while you're typing in a text box."
                    : ""}
                </InfoHint>
              </span>
              <PushToTalkKeyInput
                value={voice.pushToTalkKey}
                onChange={(binding) => onChange({ pushToTalkKey: binding })}
                recording={recording}
                onRecordingChange={setRecording}
              />
            </div>
            {voice.pushToTalkKey && (
              <span
                className={cn(
                  "flex items-center gap-2 text-xs font-medium rounded-full px-3 py-1",
                  preview.pushToTalkHeld ? "bg-green-500/15 text-green-400" : "bg-foreground/5 text-foreground/50",
                )}
                aria-live="polite">
                <span
                  className={cn("w-2 h-2 rounded-full", preview.pushToTalkHeld ? "bg-green-500" : "bg-foreground/30")}
                />
                {preview.pushToTalkHeld ? "Transmitting" : "Not transmitting"}
              </span>
            )}
          </div>

          {!voice.pushToTalkKey && !recording && (
            <p className="text-amber-400/90 text-xs">Choose a key. Until you do, nobody can hear you.</p>
          )}

          <div className="space-y-3" role="group" aria-label="Push to talk sound">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center">
                  <label htmlFor="ptt-sound-enabled" className="text-sm font-medium text-foreground">
                    PTT blip
                  </label>
                  <InfoHint>Play a short sound when you press and release PTT.</InfoHint>
                </div>
              </div>
              <Switch
                id="ptt-sound-enabled"
                checked={voice.pushToTalkSoundEnabled}
                onCheckedChange={(pushToTalkSoundEnabled) => onChange({ pushToTalkSoundEnabled })}
              />
            </div>
            <div className={cn("space-y-2", !voice.pushToTalkSoundEnabled && "opacity-50")}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="flex items-center">
                  <span className="text-sm text-foreground/70">Blip volume</span>
                  <InfoHint>Also follows your notification volume.</InfoHint>
                </span>
                <output className="text-xs text-foreground/60 tabular-nums">
                  {Math.round(voice.pushToTalkSoundVolume)}%
                </output>
              </div>
              <Slider
                value={[voice.pushToTalkSoundVolume]}
                onValueChange={([pushToTalkSoundVolume]) => onChange({ pushToTalkSoundVolume })}
                min={0}
                max={100}
                step={1}
                disabled={!voice.pushToTalkSoundEnabled}
                aria-label="PTT blip volume"
                formatValue={(value) => `${value}%`}
                showValueTooltip={false}
              />
            </div>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                className={BUTTON}
                disabled={!voice.pushToTalkSoundEnabled || voice.pushToTalkSoundVolume === 0}
                onClick={() => {
                  appAudio.stop("pushToTalkRelease");
                  appAudio.play("pushToTalkPress", { interrupt: true, volume: voice.pushToTalkSoundVolume / 100 });
                }}>
                Preview blip
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-baseline justify-between">
              <span className="flex items-center">
                <label className="text-xs font-semibold text-foreground/70">RELEASE DELAY</label>
                <InfoHint>How long you stay on after letting go, so the end of your last word isn't cut off.</InfoHint>
              </span>
              <output className="text-xs tabular-nums text-foreground/50">{voice.pushToTalkReleaseMs} ms</output>
            </div>
            <Slider
              value={[voice.pushToTalkReleaseMs]}
              onValueChange={([value]) => onChange({ pushToTalkReleaseMs: value })}
              min={0}
              max={MAX_PUSH_TO_TALK_RELEASE_MS}
              step={20}
              aria-label="Push to talk release delay"
              className="w-full"
            />
          </div>
        </div>
      )}
    </div>
  );
}
