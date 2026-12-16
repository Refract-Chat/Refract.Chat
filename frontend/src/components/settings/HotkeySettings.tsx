import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { normalizeHotkeys, sameHotkey, type HotkeyAction, type IHotkeyBinding } from "@refract-chat/sdk";

import { cn } from "../ui/utils";
import { useLivekit } from "../../contexts/LivekitContext";
import { usePreferences } from "../../contexts/PreferencesContext";
import { electronAPI } from "../../lib/electron";
import {
  assignHotkey,
  globalHotkeys,
  HOTKEY_CONTROLS,
  hotkeyFromKey,
  hotkeyFromMouse,
  hotkeyTypes,
} from "../../lib/hotkeys";
import { normalizeVoiceInput } from "../../lib/micPipeline";
import { setRecordingBinding } from "../../lib/pushToTalk";
import { PushToTalkKeyInput } from "./VoiceInputSettings";
import { InfoHint } from "../ui/info-hint";

const SECTION_HEADING = "text-foreground/90 font-medium uppercase text-xs tracking-wider";

/**
 * Click, then press the key or mouse button to use, with Ctrl, Alt, Shift or
 * the system key held if wanted. Escape cancels, and so does clicking anywhere
 * else. The main and secondary mouse buttons are left alone so the screen
 * stays clickable.
 *
 * Listening happens on the window in the capture phase, ahead of the settings
 * dialog, which would otherwise close on Escape, and ahead of the hotkeys
 * already bound, which are not run while a new one is being chosen.
 */
function HotkeyInput({
  name,
  value,
  onChange,
}: {
  name: string;
  value: IHotkeyBinding | null;
  onChange: (binding: IHotkeyBinding | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!recording) return;
    setRecordingBinding(true);
    let swallowButton: number | null = null;

    const finish = (binding: IHotkeyBinding | null) => {
      if (binding) onChangeRef.current(binding);
      setRecording(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === "Escape") return finish(null);
      // a modifier on its way down is the start of a combination, not the whole of it
      const binding = hotkeyFromKey(event);
      if (binding) finish(binding);
    };
    const onMouseDown = (event: MouseEvent) => {
      const binding = hotkeyFromMouse(event);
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
        onClick={() => setRecording(true)}
        aria-label={recording ? `Press the keys for ${name}` : `Change hotkey for ${name}`}
        className={cn(
          "min-w-48 h-10 px-4 rounded-lg border text-sm font-medium text-left transition-colors",
          recording
            ? "border-indigo-400 bg-indigo-500/10 text-foreground animate-pulse"
            : value
              ? "border-foreground/10 bg-foreground/5 text-foreground hover:bg-foreground/10"
              : "border-foreground/10 bg-foreground/5 text-foreground/50 hover:bg-foreground/10 hover:text-foreground",
        )}>
        {recording ? "Press a key combination…" : (value?.label ?? "Not set")}
      </button>
      {/* always there, so the rows line up whether or not they are bound */}
      <button
        type="button"
        onClick={() => onChange(null)}
        disabled={!value || recording}
        aria-label={`Clear hotkey for ${name}`}
        className="h-10 w-10 flex items-center justify-center rounded-lg text-foreground/50 hover:text-foreground hover:bg-foreground/10 disabled:invisible">
        <X size={16} />
      </button>
    </div>
  );
}

/**
 * Hotkeys for the call's controls, and the keys of push to talk and push to
 * mute beside them: in the desktop app they are heard from anywhere on the
 * computer, not only while the app is in front. Nothing is bound until someone
 * chooses a key.
 */
export function HotkeySettings() {
  const { preferences, updatePreferences } = usePreferences();
  const { audioSettings, updateAudioSettings } = useLivekit();
  const bindings = useMemo(() => normalizeHotkeys(preferences.hotkeys), [preferences.hotkeys]);
  const voice = normalizeVoiceInput(audioSettings);
  const [recordingTalkKey, setRecordingTalkKey] = useState(false);
  const [recordingMuteKey, setRecordingMuteKey] = useState(false);
  const everywhere = useSyncExternalStore(globalHotkeys.subscribe, globalHotkeys.get, () => null);
  // the system lets the app hear nothing at all, as against one key it cannot watch
  const hookRefused = !!everywhere && everywhere.asked.length > 0 && everywhere.heard.length === 0;
  const talkKey = voice.pushToTalkKey;
  const muteKey = voice.pushToMuteKey;
  // a held key is pressed with nothing else, so only a hotkey without modifiers can be the same press
  const sameAsHeldKey = (binding: IHotkeyBinding | null, held: typeof talkKey) =>
    !!binding &&
    !!held &&
    !binding.ctrl &&
    !binding.alt &&
    !binding.shift &&
    !binding.meta &&
    sameHotkey(binding, held);

  const assign = (action: HotkeyAction, binding: IHotkeyBinding | null) =>
    updatePreferences({ hotkeys: assignHotkey(bindings, action, binding) });

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <section className="space-y-4" aria-labelledby="hotkeys-call-heading">
        <div>
          <div className="flex items-center">
            <h3 id="hotkeys-call-heading" className={cn(SECTION_HEADING, "mb-2")}>
              Call controls
            </h3>
            <InfoHint>
              Choose a key, a combination such as Ctrl + Shift + M, or a spare mouse button for each control. They work
              from anywhere on your computer, while you are in another app or a game. Nothing is set until you choose
              it.
            </InfoHint>
          </div>
        </div>

        {hookRefused && (
          <p role="status" className="text-amber-400/90 text-xs">
            Your system isn't letting Refract.Chat hear keys pressed in other apps, so these only work while its window
            is focused.
            {electronAPI.getPlatform() === "darwin"
              ? " Allow Refract.Chat under System Settings, Privacy & Security, Accessibility, then restart it."
              : ""}
          </p>
        )}

        <ul className="divide-y divide-foreground/10 rounded-xl border border-foreground/10 bg-foreground/5">
          {HOTKEY_CONTROLS.map((control) => {
            const binding = bindings[control.action] ?? null;
            const focusedOnly =
              !hookRefused &&
              !!everywhere?.asked.includes(control.action) &&
              !everywhere.heard.includes(control.action);
            const clashesWithTalkKey = sameAsHeldKey(binding, talkKey);
            const clashesWithMuteKey = sameAsHeldKey(binding, muteKey);
            return (
              <li key={control.action} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex items-center">
                    <h4 className="text-foreground font-medium">{control.label}</h4>
                    <InfoHint>{control.description}</InfoHint>
                  </div>
                  {binding && focusedOnly && (
                    <p role="status" className="text-amber-400/90 text-xs mt-1">
                      Your system can't watch this key in other apps, so it only works while Refract.Chat is focused.
                    </p>
                  )}
                  {binding && clashesWithTalkKey && (
                    <p className="text-amber-400/90 text-xs mt-1">This is also your push to talk key.</p>
                  )}
                  {binding && clashesWithMuteKey && (
                    <p className="text-amber-400/90 text-xs mt-1">This is also your push to mute key.</p>
                  )}
                  {binding && !clashesWithTalkKey && !clashesWithMuteKey && hotkeyTypes(binding) && (
                    <p className="text-foreground/40 text-xs mt-1">
                      This key also types, so it is left alone while you write in Refract.Chat. Other apps can't tell:
                      add Ctrl or Alt if it gets in the way.
                    </p>
                  )}
                </div>
                <HotkeyInput name={control.label} value={binding} onChange={(next) => assign(control.action, next)} />
              </li>
            );
          })}
        </ul>
      </section>

      <section className="space-y-4" aria-labelledby="hotkeys-talk-heading">
        <h3 id="hotkeys-talk-heading" className={SECTION_HEADING}>
          Push to talk
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-foreground/10 bg-foreground/5 p-4">
          <div className="min-w-0 flex-1 basis-48">
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Push to talk key</h4>
              <InfoHint>
                <span className="block">
                  Held to talk, so it is one key or mouse button on its own. The same key as under Audio and Video.
                </span>
                <span className="mt-1 block">
                  {voice.inputMode === "pushToTalk"
                    ? "Your input mode is Push to Talk."
                    : "Your input mode is Voice Activity, so this key is not in use."}
                </span>
              </InfoHint>
            </div>
          </div>
          <PushToTalkKeyInput
            value={talkKey}
            onChange={(binding) => updateAudioSettings({ pushToTalkKey: binding })}
            recording={recordingTalkKey}
            onRecordingChange={setRecordingTalkKey}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-foreground/40 text-xs">Its release delay and sound are with your input mode.</p>
          {voice.inputMode !== "pushToTalk" && (
            <button
              type="button"
              onClick={() => {
                updateAudioSettings({ inputMode: "pushToTalk" });
                // there is nothing to press yet, so go straight to choosing something
                if (!talkKey) setRecordingTalkKey(true);
              }}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 px-4 py-2 rounded-lg text-sm font-medium transition-opacity">
              Use Push to Talk
            </button>
          )}
        </div>
      </section>

      <section className="space-y-4" aria-labelledby="hotkeys-mute-heading">
        <h3 id="hotkeys-mute-heading" className={SECTION_HEADING}>
          Push to mute
        </h3>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-foreground/10 bg-foreground/5 p-4">
          <div className="min-w-0 flex-1 basis-48">
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Push to mute key</h4>
              <InfoHint>
                <span className="block">
                  Held to mute your microphone, so it is one key or mouse button on its own. The same key as under Audio
                  and Video.
                </span>
                <span className="mt-1 block">
                  {voice.inputMode === "voiceActivity"
                    ? "Your input mode is Voice Activity."
                    : "Your input mode is Push to Talk, so this key is not in use."}
                </span>
              </InfoHint>
            </div>
          </div>
          <PushToTalkKeyInput
            name="push to mute"
            value={muteKey}
            onChange={(binding) => updateAudioSettings({ pushToMuteKey: binding })}
            recording={recordingMuteKey}
            onRecordingChange={setRecordingMuteKey}
          />
        </div>
      </section>
    </div>
  );
}
