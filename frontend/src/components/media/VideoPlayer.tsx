import { Film, Loader, Maximize, Minimize, PictureInPicture2, Play } from "lucide-react";
import { useFullscreen } from "../../hooks/useFullscreen";
import { useMediaPlayback } from "../../hooks/useMediaPlayback";
import { cn } from "../ui/utils";
import { MediaControls, mediaControlButton } from "./MediaControls";
import { MediaFrame } from "./MediaFileInfo";

interface VideoPlayerProps {
  /** the downloaded video; null until it has been fetched */
  src: string | null;
  name: string;
  size: string;
  autoPlay: boolean;
  loading: boolean;
  /** the browser refused it, so it can only be downloaded */
  unplayable: boolean;
  onRequestPlay: () => void;
  onError: () => void;
  onDownload: () => void;
}

/**
 * A video attachment in a 16:9 frame that keeps its size while the video is
 * fetched, plays, or turns out to be unplayable, so the chat does not jump.
 */
export function VideoPlayer({
  src,
  name,
  size,
  autoPlay,
  loading,
  unplayable,
  onRequestPlay,
  onError,
  onDownload,
}: VideoPlayerProps) {
  const { ref, element, mediaProps, playback } = useMediaPlayback<HTMLVideoElement>();
  const { ref: frame, isFullscreen: fullscreen, toggle: toggleFullscreen } = useFullscreen<HTMLDivElement>();

  const togglePictureInPicture = () => {
    if (!element) return;
    if (document.pictureInPictureElement === element) document.exitPictureInPicture().catch(() => {});
    else element.requestPictureInPicture().catch(() => {});
  };

  return (
    <MediaFrame
      icon={<Film size={18} />}
      name={name}
      size={size}
      onDownload={onDownload}
      downloading={loading}
      className="w-[28rem]">
      <div
        ref={frame}
        className="group @container relative flex aspect-video w-full items-center justify-center bg-black">
        {unplayable ? (
          <p className="px-6 text-center text-xs text-white/60">This can't be played here. Download it to open it.</p>
        ) : src ? (
          <>
            <video
              ref={ref}
              src={src}
              autoPlay={autoPlay}
              preload="metadata"
              playsInline
              aria-label={name}
              onError={onError}
              onClick={playback.togglePlay}
              onDoubleClick={toggleFullscreen}
              // out of flow, so a video of another shape letterboxes instead of resizing the frame
              className="absolute inset-0 h-full w-full cursor-pointer object-contain"
              {...mediaProps}
            />
            {!playback.playing && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inline-flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white">
                <Play size={20} className="ml-0.5" />
              </span>
            )}
            <div
              className={cn(
                "absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2 pb-1.5 pt-6 transition-opacity",
                playback.playing && "opacity-0 focus-within:opacity-100 group-hover:opacity-100",
              )}>
              <MediaControls name={name} playback={playback} className="text-white/80">
                {document.pictureInPictureEnabled && (
                  <button
                    type="button"
                    onClick={togglePictureInPicture}
                    aria-label={`Picture in picture ${name}`}
                    title="Picture in picture"
                    className={mediaControlButton}>
                    <PictureInPicture2 size={16} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  aria-label={`${fullscreen ? "Exit full screen" : "Full screen"} ${name}`}
                  title={fullscreen ? "Exit full screen" : "Full screen"}
                  className={mediaControlButton}>
                  {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
                </button>
              </MediaControls>
            </div>
          </>
        ) : (
          // too large to fetch just for being seen, or still on its way
          <button
            type="button"
            disabled={loading}
            onClick={onRequestPlay}
            aria-label={`Play ${name}`}
            title="Play"
            className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 disabled:opacity-60">
            {loading ? <Loader size={20} className="animate-spin" /> : <Play size={20} className="ml-0.5" />}
          </button>
        )}
      </div>
    </MediaFrame>
  );
}
