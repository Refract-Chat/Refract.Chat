import { Music } from "lucide-react";
import { useMediaPlayback } from "../../hooks/useMediaPlayback";
import { MediaControls, PlayPauseButton } from "./MediaControls";
import { MediaDownloadButton, MediaFileName } from "./MediaFileInfo";

interface AudioPlayerProps {
  /** the downloaded file; null until Play fetches it */
  src: string | null;
  name: string;
  size: string;
  loading: boolean;
  /** the browser refused it, so it can only be downloaded */
  unplayable: boolean;
  onRequestPlay: () => void;
  onError: () => void;
  onDownload: () => void;
}

/**
 * An audio attachment: play, name, size and download, with the seek bar and
 * volume beneath. Nothing is fetched until Play, so the length shows once it is.
 */
export function AudioPlayer({
  src,
  name,
  size,
  loading,
  unplayable,
  onRequestPlay,
  onError,
  onDownload,
}: AudioPlayerProps) {
  const { ref, mediaProps, playback } = useMediaPlayback<HTMLAudioElement>();

  return (
    <div className="@container flex w-[24rem] max-w-full flex-col gap-1 rounded-lg border border-white/20 bg-white/10 py-2 pl-2 pr-2">
      {/* no controls attribute: the element is hidden and driven by the controls below */}
      <audio
        ref={ref}
        src={src ?? undefined}
        autoPlay
        preload="metadata"
        aria-label={name}
        onError={src ? onError : undefined}
        {...mediaProps}
      />
      <div className="flex min-w-0 items-center gap-3">
        {unplayable ? (
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white/60">
            <Music size={18} />
          </span>
        ) : (
          <PlayPauseButton
            name={name}
            playing={playback.playing}
            loading={loading && !src}
            onClick={src ? playback.togglePlay : onRequestPlay}
            className="h-9 w-9 rounded-full bg-white/15 text-white hover:bg-white/25"
          />
        )}
        <MediaFileName name={name} size={size} />
        <MediaDownloadButton name={name} onDownload={onDownload} downloading={loading} />
      </div>
      {unplayable ? (
        <p className="flex min-h-7 items-center px-1 text-xs text-white/60">
          This can't be played here. Download it to open it.
        </p>
      ) : (
        <MediaControls name={name} playback={playback} showPlay={false} disabled={!src} />
      )}
    </div>
  );
}
