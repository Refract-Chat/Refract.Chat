import { ReactNode, useMemo, useState } from "react";
import { AppWindow, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { useLivekit } from "../contexts/LivekitContext";
import { normalizeScreenShareCodec } from "../lib/screenShareCodec";
import { electronAPI } from "../lib/electron";
import { ScreenShareVideoSettings } from "./ScreenShareVideoSettings";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Switch } from "./ui/switch";

interface ScreenShareSettingsPopoverProps {
  trigger: ReactNode;
  isSharing: boolean;
  /** Called once a new share has started, not when settings are only applied to a running one. */
  onStarted?: () => void;
  align?: "start" | "center" | "end";
  portalContainer?: HTMLElement | null;
}

export function ScreenShareSettingsPopover({
  trigger,
  isSharing,
  onStarted,
  align = "end",
  portalContainer,
}: ScreenShareSettingsPopoverProps) {
  const {
    screenShareSettings,
    startScreenShare,
    stopScreenShare,
    restartScreenShareWithCurrentSource,
    switchScreenShareSource,
  } = useLivekit();
  const { streamingLimits } = useInstanceConfig();

  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSelectOpen, setIsSelectOpen] = useState(false);
  const [quality, setQuality] = useState<"720p" | "1080p" | "1440p">(screenShareSettings.quality);
  const [frameRate, setFrameRate] = useState<30 | 60>(screenShareSettings.frameRate);
  const [audioEnabled, setAudioEnabled] = useState(screenShareSettings.audioEnabled);
  const savedCodec = normalizeScreenShareCodec(screenShareSettings.codec);
  const [codec, setCodec] = useState(savedCodec);

  const isDirty = useMemo(
    () =>
      quality !== screenShareSettings.quality ||
      frameRate !== screenShareSettings.frameRate ||
      audioEnabled !== screenShareSettings.audioEnabled ||
      codec !== savedCodec,
    [quality, frameRate, audioEnabled, codec, savedCodec, screenShareSettings],
  );

  const needsRestartForAudioEnable = isSharing && !screenShareSettings.audioEnabled && audioEnabled;

  const resetDraft = () => {
    setQuality(screenShareSettings.quality);
    setFrameRate(screenShareSettings.frameRate);
    setAudioEnabled(screenShareSettings.audioEnabled);
    setCodec(savedCodec);
  };

  const handleConfirm = async () => {
    if (isSubmitting) return;

    setIsSubmitting(true);

    try {
      const nextSettings = {
        quality,
        frameRate,
        codec,
        audioEnabled,
      };

      if (isSharing) {
        if (needsRestartForAudioEnable) {
          await stopScreenShare();
          await startScreenShare(nextSettings);
        } else {
          await restartScreenShareWithCurrentSource(nextSettings);
        }
      } else {
        if (await startScreenShare(nextSettings)) onStarted?.();
      }

      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update screen share settings.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // straight from the click, which the window picker needs; the popover gets out of its way
  const handleSwitchSource = () => {
    setOpen(false);
    void switchScreenShareSource().catch((error) =>
      toast.error(error instanceof Error ? error.message : "Could not change what you're sharing."),
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isSelectOpen) {
          return;
        }
        if (nextOpen && !isSharing && electronAPI.hasScreenSharePicker()) {
          void startScreenShare()
            .then((started) => {
              if (started) onStarted?.();
            })
            .catch((error) => toast.error(error instanceof Error ? error.message : "Could not start screen sharing."));
          return;
        }
        setOpen(nextOpen);
        if (nextOpen) {
          resetDraft();
        }
      }}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        portalContainer={portalContainer}
        onInteractOutside={(event) => {
          const target = event.target as HTMLElement | null;
          if (
            target?.closest("[data-slot='select-content']") ||
            target?.closest("[data-slot='select-item']") ||
            target?.closest("[role='listbox']")
          ) {
            event.preventDefault();
          }
        }}
        className="w-80 bg-black/70 border-foreground/25 p-4 text-foreground rounded-xl shadow-2xl shadow-black/40">
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-foreground">Screen Share Settings</h4>
          </div>

          <ScreenShareVideoSettings
            value={{ quality, frameRate, audioEnabled, codec }}
            maxBitrate={streamingLimits.screenShareMaxBitrate}
            portalContainer={portalContainer}
            onSelectOpenChange={setIsSelectOpen}
            onChange={(next) => {
              if (next.quality) setQuality(next.quality);
              if (next.frameRate) setFrameRate(next.frameRate);
              if (next.codec) setCodec(next.codec);
            }}
          />
          <div className="flex items-center justify-between rounded-lg border border-foreground/15 bg-foreground/5 px-3 py-2">
            <div>
              <div className="text-xs font-semibold text-foreground/90">Share System Audio</div>
              <div className="text-[11px] text-foreground/60">Include sound from the shared window or screen</div>
            </div>
            <Switch
              aria-label="Share system audio"
              checked={audioEnabled}
              onCheckedChange={setAudioEnabled}
              className="data-[state=checked]:bg-primary"
            />
          </div>

          {isSharing && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleSwitchSource}
              className="w-full py-2 rounded-md border border-foreground/15 bg-foreground/5 hover:bg-foreground/10 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2">
              <AppWindow size={14} />
              Change window
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting || (isSharing && !isDirty)}
            onClick={handleConfirm}
            className="w-full py-2 rounded-md bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2">
            {isSubmitting && <Loader2 size={14} className="animate-spin" />}
            {isSharing ? (needsRestartForAudioEnable ? "Apply & Restart" : "Apply Settings") : "Start Sharing"}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
