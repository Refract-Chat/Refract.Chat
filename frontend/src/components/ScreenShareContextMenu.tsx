import { useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  Gauge,
  Maximize,
  Minimize,
  Monitor,
  MonitorOff,
  MonitorPlay,
  MonitorX,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import {
  MAX_CALL_VOLUME,
  MIN_CALL_VOLUME,
  useLivekit,
  type QualityPreset,
  type ScreenShareQualitySettings,
} from "../contexts/LivekitContext";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./ui/context-menu";

export interface ScreenShareViewerControls {
  sharerName: string;
  isLocal: boolean;
  volume: number;
  hasAudio: boolean;
  isWatching: boolean;
  isFullscreen: boolean;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onToggleWatching: () => void;
  onToggleFullscreen: () => void;
  onWatchOnly?: () => void;
}

/** Each viewer controls their playback; publishing controls belong only to the sharer. */
export function ScreenShareContextMenu({
  children,
  disabled = false,
  portalContainer,
  viewer,
}: {
  children: ReactNode;
  disabled?: boolean;
  portalContainer?: HTMLElement | null;
  viewer?: ScreenShareViewerControls;
}) {
  const {
    isScreenSharing,
    screenShareSettings,
    restartScreenShareWithCurrentSource,
    switchScreenShareSource,
    stopScreenShare,
  } = useLivekit();
  const applying = useRef(false);
  const [isApplying, setIsApplying] = useState(false);
  const volumeInput = useRef<HTMLInputElement>(null);
  const afterClose = useRef<(() => void) | undefined>(undefined);

  const applySettings = async (settings: Partial<ScreenShareQualitySettings>) => {
    if (applying.current) return;
    applying.current = true;
    setIsApplying(true);
    try {
      await restartScreenShareWithCurrentSource(settings);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update screen share settings.");
    } finally {
      applying.current = false;
      setIsApplying(false);
    }
  };

  const switchSource = () =>
    void switchScreenShareSource().catch((error) =>
      toast.error(error instanceof Error ? error.message : "Could not change what you're sharing."),
    );

  const canPublish = isScreenSharing && (!viewer || viewer.isLocal);
  if (disabled || (!viewer && !canPublish)) return <>{children}</>;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-60"
        portalContainer={portalContainer}
        onCloseAutoFocus={(event) => {
          if (!afterClose.current) return;
          // Give focus to the picker after this menu releases its focus scope.
          event.preventDefault();
          const action = afterClose.current;
          afterClose.current = undefined;
          action();
        }}>
        <ContextMenuLabel className="truncate">
          {viewer ? `${viewer.sharerName}'s stream` : "Stream settings"}
        </ContextMenuLabel>
        {viewer && (
          <>
            {!viewer.isLocal && viewer.hasAudio && (
              <>
                <ContextMenuItem
                  className="block"
                  onSelect={(event) => event.preventDefault()}
                  onFocus={(event) => {
                    if (event.target === event.currentTarget) volumeInput.current?.focus();
                  }}>
                  <label className="flex flex-col gap-2 py-1">
                    <span className="flex items-center justify-between gap-3 text-xs">
                      Stream volume
                      <output className="tabular-nums text-muted-foreground">{viewer.volume}%</output>
                    </span>
                    <input
                      ref={volumeInput}
                      type="range"
                      min={MIN_CALL_VOLUME}
                      max={MAX_CALL_VOLUME}
                      step={5}
                      value={viewer.volume}
                      aria-label={`${viewer.sharerName}'s stream volume`}
                      aria-valuetext={`${viewer.volume}%`}
                      className="w-full cursor-pointer accent-[var(--primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onChange={(event) => viewer.onVolumeChange(Number(event.target.value))}
                      onKeyDown={(event) => {
                        // The native range owns its adjustment keys, rather than
                        // letting the menu use them to move to a different item.
                        if (
                          [
                            "ArrowLeft",
                            "ArrowRight",
                            "ArrowUp",
                            "ArrowDown",
                            "Home",
                            "End",
                            "PageUp",
                            "PageDown",
                          ].includes(event.key)
                        ) {
                          event.stopPropagation();
                        } else if (event.key === "Tab") {
                          event.preventDefault();
                          event.stopPropagation();
                          const item = event.currentTarget.closest('[role="menuitem"]');
                          const menu = event.currentTarget.closest('[role="menu"]');
                          const items = Array.from(
                            menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])') ?? [],
                          );
                          const index = items.findIndex((candidate) => candidate === item);
                          items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
                        }
                      }}
                    />
                  </label>
                </ContextMenuItem>
                <ContextMenuItem onSelect={viewer.onToggleMute}>
                  {viewer.volume === 0 ? <Volume2 size={16} /> : <VolumeX size={16} />}
                  {viewer.volume === 0 ? "Unmute stream" : "Mute stream"}
                </ContextMenuItem>
                <ContextMenuSeparator />
              </>
            )}
            {viewer.onWatchOnly && (
              <ContextMenuItem onSelect={viewer.onWatchOnly}>
                <MonitorPlay size={16} />
                Watch only this stream
              </ContextMenuItem>
            )}
            {viewer.isWatching && (
              <ContextMenuItem onSelect={viewer.onToggleFullscreen}>
                {viewer.isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
                {viewer.isFullscreen ? "Exit full screen" : "Full screen"}
              </ContextMenuItem>
            )}
            {!viewer.isLocal && (
              <ContextMenuItem onSelect={viewer.onToggleWatching}>
                {viewer.isWatching ? <MonitorOff size={16} /> : <MonitorPlay size={16} />}
                {viewer.isWatching ? "Stop watching" : "Watch stream"}
              </ContextMenuItem>
            )}
            {canPublish && <ContextMenuSeparator />}
          </>
        )}
        {canPublish && (
          <>
            <ContextMenuItem
              disabled={isApplying}
              onSelect={() => {
                // once the menu has let go of focus, for the desktop app's picker to take it
                afterClose.current = switchSource;
              }}>
              <AppWindow size={16} />
              Change window
            </ContextMenuItem>
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={isApplying}>
                <Monitor size={16} />
                Quality
                <span className="ml-auto text-xs text-muted-foreground">{screenShareSettings.quality}</span>
              </ContextMenuSubTrigger>
              <ContextMenuSubContent portalContainer={portalContainer}>
                <ContextMenuRadioGroup
                  value={screenShareSettings.quality}
                  onValueChange={(quality) => void applySettings({ quality: quality as QualityPreset })}>
                  {(["720p", "1080p", "1440p"] as const).map((quality) => (
                    <ContextMenuRadioItem key={quality} value={quality} disabled={isApplying}>
                      {quality}
                    </ContextMenuRadioItem>
                  ))}
                </ContextMenuRadioGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuSub>
              <ContextMenuSubTrigger disabled={isApplying}>
                <Gauge size={16} />
                Frame rate
                <span className="ml-auto text-xs text-muted-foreground">{screenShareSettings.frameRate} FPS</span>
              </ContextMenuSubTrigger>
              <ContextMenuSubContent portalContainer={portalContainer}>
                <ContextMenuRadioGroup
                  value={String(screenShareSettings.frameRate)}
                  onValueChange={(value) => void applySettings({ frameRate: value === "60" ? 60 : 30 })}>
                  {([30, 60] as const).map((frameRate) => (
                    <ContextMenuRadioItem key={frameRate} value={String(frameRate)} disabled={isApplying}>
                      {frameRate} FPS
                    </ContextMenuRadioItem>
                  ))}
                </ContextMenuRadioGroup>
              </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              disabled={isApplying}
              onSelect={() => void stopScreenShare().catch(() => toast.error("Could not end the stream."))}>
              <MonitorX size={16} />
              End stream
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
