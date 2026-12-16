import type { ReactNode } from "react";
import { Loader, Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import type { MediaPlayback } from "../../hooks/useMediaPlayback";
import { formatMediaTime } from "../../lib/mediaPlayback";
import { cn } from "../ui/utils";

export const mediaControlButton =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/80 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-50 disabled:hover:bg-transparent";

export function PlayPauseButton({
  name,
  playing,
  loading,
  disabled,
  onClick,
  className,
}: {
  name: string;
  playing: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      onClick={onClick}
      aria-label={`${playing ? "Pause" : "Play"} ${name}`}
      title={playing ? "Pause" : "Play"}
      className={cn(mediaControlButton, className)}>
      {loading ? (
        <Loader size={16} className="animate-spin" />
      ) : playing ? (
        <Pause size={16} />
      ) : (
        <Play size={16} className="ml-0.5" />
      )}
    </button>
  );
}

/**
 * Seek bar, position and length, and volume for one player. It keeps its size
 * before the media has loaded, so a player does not change height on Play.
 */
export function MediaControls({
  name,
  playback,
  showPlay = true,
  disabled,
  children,
  className,
}: {
  name: string;
  playback: MediaPlayback;
  /** audio shows its play button beside the file name instead */
  showPlay?: boolean;
  /** nothing loaded to control yet */
  disabled?: boolean;
  /** further buttons at the end of the row */
  children?: ReactNode;
  className?: string;
}) {
  const { playing, currentTime, duration, volume, muted, togglePlay, seek, setVolume, toggleMute } = playback;
  const seekable = !disabled && Number.isFinite(duration) && duration > 0;
  const level = muted ? 0 : Math.round(volume * 100);
  const VolumeIcon = level === 0 ? VolumeX : level < 50 ? Volume1 : Volume2;

  return (
    <div className={cn("flex h-7 min-w-0 items-center gap-1.5 text-[11px] text-white/70", className)}>
      {showPlay && <PlayPauseButton name={name} playing={playing} disabled={disabled} onClick={togglePlay} />}
      <span className="w-9 shrink-0 text-right tabular-nums">{formatMediaTime(currentTime)}</span>
      <input
        type="range"
        min={0}
        max={seekable ? duration : 1}
        step="any"
        value={seekable ? Math.min(currentTime, duration) : 0}
        disabled={!seekable}
        onChange={(event) => seek(Number(event.target.value))}
        aria-label={`Seek ${name}`}
        aria-valuetext={`${formatMediaTime(currentTime)} of ${formatMediaTime(duration)}`}
        className="min-w-0 flex-1 cursor-pointer accent-[var(--primary)] disabled:cursor-default disabled:opacity-40"
      />
      <span className="w-9 shrink-0 tabular-nums">{formatMediaTime(duration)}</span>
      <button
        type="button"
        onClick={toggleMute}
        aria-label={`${level === 0 ? "Unmute" : "Mute"} ${name}`}
        title={level === 0 ? "Unmute" : "Mute"}
        className={mediaControlButton}>
        <VolumeIcon size={16} />
      </button>
      {/* a narrow player (its @container) gives this space to the seek bar and keeps the mute button */}
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={level}
        onChange={(event) => setVolume(Number(event.target.value) / 100)}
        aria-label={`${name} volume`}
        aria-valuetext={`${level}%`}
        className="w-16 shrink-0 cursor-pointer accent-[var(--primary)] @max-[22rem]:hidden"
      />
      {children}
    </div>
  );
}
