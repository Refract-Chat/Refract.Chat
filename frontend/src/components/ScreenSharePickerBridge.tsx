import { useEffect, useId, useMemo, useState } from "react";
import { OptionTab, OptionTabList } from "./ui/option-tabs";
import { AppWindow, Monitor } from "lucide-react";

import { electronAPI, type ScreenSharePickRequest, type ScreenShareSource } from "../lib/electron";
import {
  defaultShareAudio,
  desktopShareDraft,
  hasAutomaticShareAudio,
  shareAudioAnswer,
  type ShareAudioChoice,
} from "../lib/screenShare";
import type { ScreenShareQualitySettings } from "../contexts/LivekitContext";
import { ScreenShareVideoSettings } from "./ScreenShareVideoSettings";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalFooter,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { cn } from "./ui/utils";

/** only a picture the desktop app made is drawn; anything else shows the fallback icon */
const isImageData = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.startsWith("data:image/");

/** a source's preview, or its kind's icon when the system gave none */
function SourcePreview({ source }: { source: ScreenShareSource }) {
  if (isImageData(source.thumbnail))
    return <img src={source.thumbnail} alt="" className="h-full w-full object-contain" />;
  return source.kind === "screen" ? (
    <Monitor size={28} className="text-foreground/30" />
  ) : (
    <AppWindow size={28} className="text-foreground/30" />
  );
}

function SourceName({ source }: { source: ScreenShareSource }) {
  return (
    <>
      {isImageData(source.icon) && <img src={source.icon} alt="" className="h-4 w-4 shrink-0" />}
      <span className="truncate" title={source.name}>
        {source.name}
      </span>
    </>
  );
}

/**
 * The desktop app's screen share picker: what can be shared, with a preview
 * of each screen and window. The app asks when a share starts; closing this
 * without choosing shares nothing. Renders nothing in a browser, which has its
 * own picker.
 *
 * With sound enabled, Windows automatically uses the chosen window's app
 * audio, including apps that have not started playback. Users can override it.
 *
 * Offered a single source (all a Wayland desktop gives, its own portal having
 * asked already), it only asks for the sound to go with it. The desktop app
 * shares a single source without asking at all when there is no sound to pick.
 */
export function ScreenSharePickerBridge() {
  const audioId = useId();
  const shareId = useId();
  const [request, setRequest] = useState<ScreenSharePickRequest | null>(null);
  const [tab, setTab] = useState<ScreenShareSource["kind"]>("window");
  const [selected, setSelected] = useState<string | null>(null);
  const [audio, setAudio] = useState<ShareAudioChoice>("none");
  const [draft, setDraft] = useState<ReturnType<typeof desktopShareDraft.get>>(null);
  const [videoSettings, setVideoSettings] = useState<ScreenShareQualitySettings | null>(null);

  useEffect(
    () =>
      electronAPI.onScreenSharePick((next) => {
        const operation = desktopShareDraft.get();
        setDraft(operation);
        setVideoSettings(operation ? { ...operation.settings } : null);
        setRequest(next);
        setSelected(next.sources.length === 1 ? next.sources[0].id : null);
        setAudio(operation?.settings.audioEnabled === false ? "none" : defaultShareAudio(next));
        setTab(next.sources.some((source) => source.kind === "window") ? "window" : "screen");
      }),
    [],
  );

  const sources = useMemo(() => request?.sources.filter((source) => source.kind === tab) ?? [], [request, tab]);
  const counts = useMemo(
    () => ({
      screen: request?.sources.filter((source) => source.kind === "screen").length ?? 0,
      window: request?.sources.filter((source) => source.kind === "window").length ?? 0,
    }),
    [request],
  );

  const single = request?.sources.length === 1 ? request.sources[0] : null;
  const automatic = request ? hasAutomaticShareAudio(request) : false;
  const selectedSource = request?.sources.find((source) => source.id === selected);
  const selectedApp = request?.apps?.find((app) => app.id === selectedSource?.audioAppId);
  const audioHelp =
    audio === "auto"
      ? selectedSource?.kind === "window"
        ? selectedApp
          ? `Shares ${selectedApp.name} audio automatically. Browser audio includes all tabs in that app.`
          : "Audio for this window is unavailable. Choose another sound source to include audio."
        : selectedSource?.kind === "screen"
          ? "Shares whole-system audio automatically."
          : "Window audio follows its app automatically; a whole screen shares system audio."
      : electronAPI.getPlatform() === "linux"
        ? "Apps are listed while they have sound playing. Browser audio includes all tabs in that app."
        : "Choose an app even before it plays sound. Browser audio includes all tabs in that app.";

  const answer = (sourceId: string | null) => {
    if (!request) return;
    const chosenAudio = shareAudioAnswer(audio, request, sourceId);
    if (sourceId && draft && videoSettings && desktopShareDraft.get() === draft) {
      Object.assign(draft.settings, videoSettings, { audioEnabled: chosenAudio !== false });
    }
    electronAPI.chooseScreenShareSource(request.requestId, sourceId, chosenAudio);
    setRequest(null);
  };

  return (
    <GlassModal open={!!request} onOpenChange={(open) => !open && answer(null)}>
      <GlassModalContent
        className="sm:max-w-[760px] max-h-[calc(100dvh-2rem)] overflow-y-auto bg-card/90 border-foreground/10"
        onOpenAutoFocus={(event) => {
          // with the source already picked, Share is all that is left to press
          if (!single) return;
          event.preventDefault();
          document.getElementById(shareId)?.focus();
        }}>
        <GlassModalHeader>
          <GlassModalTitle className="text-foreground">Share your screen</GlassModalTitle>
          <GlassModalDescription>
            {single
              ? draft
                ? "Choose the sound and video quality to share with it."
                : "Choose the sound to share with it."
              : `Choose a window or screen${draft ? " and how you want to share it" : ""}.`}
          </GlassModalDescription>
        </GlassModalHeader>

        {single ? (
          <div className="flex min-w-0 items-center gap-3 rounded-lg border border-foreground/10 p-2">
            <span className="grid aspect-video w-24 shrink-0 place-items-center overflow-hidden rounded bg-black/40">
              <SourcePreview source={single} />
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground/80">
              <SourceName source={single} />
            </span>
          </div>
        ) : (
          <>
            <OptionTabList aria-label="What to share">
              {(["window", "screen"] as const).map((kind) => (
                <OptionTab
                  key={kind}
                  selected={tab === kind}
                  disabled={counts[kind] === 0}
                  onClick={() => setTab(kind)}>
                  {kind === "screen" ? <Monitor size={14} /> : <AppWindow size={14} />}
                  {kind === "screen" ? "Screens" : "Windows"} ({counts[kind]})
                </OptionTab>
              ))}
            </OptionTabList>

            <div
              role="listbox"
              aria-label={tab === "screen" ? "Screens" : "Windows"}
              className="custom-scrollbar grid max-h-[38vh] grid-cols-2 gap-3 overflow-y-auto p-1 sm:grid-cols-3">
              {sources.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  role="option"
                  aria-selected={selected === source.id}
                  onClick={() => setSelected(source.id)}
                  onDoubleClick={() => answer(source.id)}
                  className={cn(
                    "flex min-w-0 flex-col gap-2 rounded-lg border p-2 text-left transition-colors",
                    selected === source.id
                      ? "border-[var(--button-bg)] bg-foreground/10"
                      : "border-foreground/10 hover:border-foreground/30",
                  )}>
                  <span className="grid aspect-video w-full place-items-center overflow-hidden rounded bg-black/40">
                    <SourcePreview source={source} />
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-foreground/80">
                    <SourceName source={source} />
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {draft && videoSettings && (
          <ScreenShareVideoSettings
            inline
            value={videoSettings}
            maxBitrate={draft.maxBitrate}
            onChange={(next) => setVideoSettings((current) => (current ? { ...current, ...next } : current))}
          />
        )}

        <GlassModalFooter className="flex-col gap-4 sm:items-end sm:justify-between">
          {request && (request.apps?.length || (request.audio && automatic)) ? (
            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2 text-sm text-foreground/80">
                <label htmlFor={audioId}>Sound</label>
                <select
                  id={audioId}
                  aria-describedby={`${audioId}-help`}
                  value={audio}
                  onChange={(event) => setAudio(event.target.value)}
                  className="min-w-0 max-w-[260px] px-3 py-1.5 bg-foreground/10 border border-foreground/20 rounded-lg text-foreground focus:outline-none focus:border-foreground/40">
                  {automatic && request.audio && <option value="auto">Automatic (follow shared source)</option>}
                  <option value="none">No sound</option>
                  {request.audio && <option value="system">Whole system</option>}
                  <optgroup label="Running apps">
                    {request.apps?.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
              <p id={`${audioId}-help`} className="max-w-sm text-xs text-foreground/60">
                {audioHelp}
              </p>
            </div>
          ) : request?.audio ? (
            <label className="flex items-center gap-2 text-sm text-foreground/80">
              <Checkbox
                checked={audio === "system"}
                onCheckedChange={(checked) => setAudio(checked === true ? "system" : "none")}
              />
              Share system audio
            </label>
          ) : (
            <span />
          )}
          <div className="flex shrink-0 justify-end gap-2">
            <Button variant="ghost" onClick={() => answer(null)}>
              Cancel
            </Button>
            <Button id={shareId} disabled={!selected} onClick={() => answer(selected)}>
              Share
            </Button>
          </div>
        </GlassModalFooter>
      </GlassModalContent>
    </GlassModal>
  );
}
