import { Activity, SlidersHorizontal } from "lucide-react";

import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ui/context-menu";
import { openUserSettings } from "./SettingsDialog";
import { useLivekit } from "../contexts/LivekitContext";
import { MAX_SENSITIVITY_DB, MIN_SENSITIVITY_DB, normalizeVoiceInput, type InputMode } from "../lib/micPipeline";

// arrow and Home/End keys belong to the slider, not the menu's roving focus
const keepKeysForSlider = (event: React.KeyboardEvent) => {
  if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(event.key)) {
    event.stopPropagation();
  }
};

/**
 * Automatic or manual voice activity, and the manual threshold. Choosing
 * keeps the submenu open, so picking Manual leads straight to its slider; your
 * speaking ring shows whether you are getting through as you move it.
 */
export function SensitivityChoice() {
  const { audioSettings, updateAudioSettings } = useLivekit();
  const voice = normalizeVoiceInput(audioSettings);
  // push to talk goes by the key, so there is no level to set
  if (voice.inputMode === "pushToTalk") return null;

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <Activity size={16} />
        Input sensitivity
      </ContextMenuSubTrigger>

      <ContextMenuSubContent className="w-64">
        <ContextMenuRadioGroup
          value={voice.autoSensitivity ? "auto" : "manual"}
          onValueChange={(value) => updateAudioSettings({ autoSensitivity: value === "auto" })}>
          <ContextMenuRadioItem value="auto" onSelect={(event) => event.preventDefault()} className="cursor-pointer">
            <span className="flex flex-col">
              <span>Automatic</span>
              <span className="text-xs text-foreground/50">Follows the background noise</span>
            </span>
          </ContextMenuRadioItem>
          <ContextMenuRadioItem value="manual" onSelect={(event) => event.preventDefault()} className="cursor-pointer">
            <span className="flex flex-col">
              <span>Manual</span>
              <span className="text-xs text-foreground/50">You set the level</span>
            </span>
          </ContextMenuRadioItem>
        </ContextMenuRadioGroup>

        {!voice.autoSensitivity && (
          <div className="space-y-1.5 px-2 py-1.5" role="group" aria-label="Threshold" onKeyDown={keepKeysForSlider}>
            <div className="flex items-center text-sm">
              <span>Threshold</span>
              <output className="ml-auto tabular-nums text-foreground/70">
                {voice.sensitivityDb <= MIN_SENSITIVITY_DB ? "Always on" : `${voice.sensitivityDb} dB`}
              </output>
            </div>
            <input
              type="range"
              aria-label="Input sensitivity threshold"
              min={MIN_SENSITIVITY_DB}
              max={MAX_SENSITIVITY_DB}
              step={1}
              value={voice.sensitivityDb}
              onChange={(event) => updateAudioSettings({ sensitivityDb: Number(event.target.value) })}
              className="w-full cursor-pointer accent-[var(--primary)]"
            />
            <p className="text-xs text-foreground/50">Your ring lights while you're getting through.</p>
          </div>
        )}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/**
 * Voice activity or push to talk, for the right-click on the call panel's
 * microphone. Push to talk with no key yet would leave nobody able to hear
 * you, so choosing it then opens the settings screen to bind one. Voice
 * activity names its push to mute key, when there is one.
 */
export function InputModeChoice() {
  const { audioSettings, updateAudioSettings } = useLivekit();
  const voice = normalizeVoiceInput(audioSettings);

  return (
    <>
      <ContextMenuLabel>Voice input mode</ContextMenuLabel>
      <ContextMenuRadioGroup
        value={voice.inputMode}
        onValueChange={(value) => {
          const inputMode = value as InputMode;
          updateAudioSettings({ inputMode });
          if (inputMode === "pushToTalk" && !voice.pushToTalkKey) openUserSettings("audio");
        }}>
        <ContextMenuRadioItem value="voiceActivity" className="cursor-pointer">
          {voice.pushToMuteKey ? (
            <span className="flex flex-col">
              <span>Voice activity</span>
              <span className="text-xs text-foreground/50">Hold {voice.pushToMuteKey.label} to mute</span>
            </span>
          ) : (
            "Voice activity"
          )}
        </ContextMenuRadioItem>
        <ContextMenuRadioItem value="pushToTalk" className="cursor-pointer">
          <span className="flex flex-col">
            <span>Push to talk</span>
            <span className="text-xs text-foreground/50">
              {voice.pushToTalkKey ? `Hold ${voice.pushToTalkKey.label}` : "Choose a key in Voice settings"}
            </span>
          </span>
        </ContextMenuRadioItem>
      </ContextMenuRadioGroup>
    </>
  );
}

/** The rest - noise suppression, the push to talk and push to mute keys, the mic test - lives on the settings screen. */
export function VoiceSettingsMenuItem() {
  return (
    <ContextMenuItem onClick={() => openUserSettings("audio")} className="cursor-pointer">
      <SlidersHorizontal size={16} />
      Voice settings
    </ContextMenuItem>
  );
}
