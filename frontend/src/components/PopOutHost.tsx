import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Minus, Square, X } from "lucide-react";
import { TrackRefContext, useMaybeRoomContext, useTracks, VideoTrack } from "@livekit/components-react";
import { Track, type RemoteParticipant, type RemoteTrackPublication, type Room } from "livekit-client";

import { useLivekit } from "../contexts/LivekitContext";
import { MIRRORED_VIDEO_CLASS, useMirrorCamera } from "../hooks/useMirrorCamera";
import { usePopOuts } from "../hooks/usePopOut";
import { useShownStream } from "../hooks/useShownStream";
import { callStreamViews, streamPictureInPicture, watchedStream } from "../lib/floatingPlayer";
import { popOuts, type PopOut, type PopOutTarget } from "../lib/popOut";
import { CallRoomProvider } from "./CallRoomProvider";
import { cn } from "./ui/utils";

type MediaTarget = Exclude<PopOutTarget, { kind: "activity" }>;
type MediaPopOut = PopOut & { target: MediaTarget };

const isMedia = (entry: PopOut): entry is MediaPopOut => entry.target.kind !== "activity";

/** how long a stream or camera may be missing (a reconnect, a track republished) before its window closes */
const GONE_GRACE_MS = 2000;

const SCREEN_SOURCES = new Set<Track.Source>([Track.Source.ScreenShare, Track.Source.ScreenShareAudio]);

/** a remote share's video and sound, received or not, as the stage decides */
function setShareReceived(room: Room, identity: string, received: boolean) {
  const participant: RemoteParticipant | undefined = room.remoteParticipants.get(identity);
  if (!participant) return;
  for (const publication of participant.trackPublications.values()) {
    if (SCREEN_SOURCES.has(publication.source) && publication.isDesired !== received)
      publication.setSubscribed(received);
  }
}

/**
 * The streams and cameras popped out into windows of their own (desktop app,
 * lib/popOut.ts), drawn into those windows from here, wherever the person is
 * in the app. The call's activity is ActivityHost's to draw; its window's
 * title bar is drawn here with the others.
 */
export function PopOutHost() {
  // the call's room for livekit's hooks: the app above it does not load livekit
  return (
    <>
      <PopOutTitleBars />
      <CallRoomProvider>
        <PopOutSurface />
      </CallRoomProvider>
    </>
  );
}

// the pop-out's document is blank, with no address of its own to find the picture from
const appIcon = () => new URL(`${import.meta.env.BASE_URL}brand/grey/icon-64.png`, document.baseURI).href;

const TITLE_BAR_BUTTON = "h-full px-3.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

/** Every pop-out's title bar, where its window comes without the system's (lib/popOut.ts). */
function PopOutTitleBars() {
  return (
    <>
      {usePopOuts().map(
        (entry) =>
          entry.titleBar && createPortal(<PopOutTitleBar entry={entry} />, entry.titleBar, `title:${entry.key}`),
      )}
    </>
  );
}

/**
 * The app's own title bar (ElectronTitleBar) in a pop-out: what it shows, and
 * the window's buttons. The bar is what the window is dragged by; its right
 * click still opens the window's menu, with Stay on Top.
 */
function PopOutTitleBar({ entry }: { entry: PopOut }) {
  const control = (action: "minimize" | "maximize") => window.electronAPI?.controlPopOut?.(entry.name, action);
  return (
    <div
      className="electron-title-bar flex h-full items-center justify-between border-b border-border bg-background text-foreground select-none"
      style={{ WebkitAppRegion: "drag" } as CSSProperties}>
      <div className="flex min-w-0 items-center gap-2 px-3">
        <img src={appIcon()} alt="" className="h-4 w-4 shrink-0" draggable={false} />
        <span className="truncate text-xs font-medium">{entry.title}</span>
      </div>
      <div className="flex h-full shrink-0" style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
        <button type="button" className={TITLE_BAR_BUTTON} aria-label="Minimize" onClick={() => control("minimize")}>
          <Minus className="h-3 w-3" />
        </button>
        <button type="button" className={TITLE_BAR_BUTTON} aria-label="Maximize" onClick={() => control("maximize")}>
          <Square className="h-3 w-3" />
        </button>
        <button
          type="button"
          className="h-full px-3.5 text-muted-foreground transition-colors hover:bg-red-600 hover:text-white"
          aria-label="Close"
          // back into the app, as closing the window any other way does
          onClick={() => popOuts.close(entry.key)}>
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

function PopOutSurface() {
  const room = useMaybeRoomContext();
  const entries = usePopOuts().filter(isMedia);

  // A share whose window closed while its call's stage is away is received only
  // if the floating player is to show it; otherwise nothing is left drawing it.
  // On the stage, the stage decides (useStageView).
  const shown = useRef<MediaPopOut[]>([]);
  useEffect(() => {
    const before = shown.current;
    shown.current = entries;
    if (!room) return;
    for (const entry of before) {
      const { target } = entry;
      if (target.kind !== "screen" || entries.some((each) => each.key === entry.key)) continue;
      if (callStreamViews.onPage(String(target.channelId))) continue;
      const floating = [streamPictureInPicture.get(), watchedStream.get()].some(
        (stream) => stream?.channelId === target.channelId && stream.trackSid === target.trackSid,
      );
      if (!floating) setShareReceived(room, target.identity, false);
    }
  });

  if (!room) return null;
  return <>{entries.map((entry) => createPortal(<PopOutMedia entry={entry} room={room} />, entry.root, entry.key))}</>;
}

function PopOutMedia({ entry, room }: { entry: MediaPopOut; room: Room }) {
  const { target } = entry;
  const [mirrorCamera] = useMirrorCamera();
  const { connectedChannelId } = useLivekit();
  const tracks = useTracks(
    [{ source: target.kind === "screen" ? Track.Source.ScreenShare : Track.Source.Camera, withPlaceholder: false }],
    { onlySubscribed: false },
  );
  const video = tracks.find(
    (track) =>
      track.participant.identity === target.identity &&
      (target.kind === "camera" || track.publication?.trackSid === target.trackSid),
  );
  const isLocal = !!video?.participant.isLocal;
  const live = !!video?.publication && !video.publication.isMuted;
  const missing = !video || target.channelId !== connectedChannelId;

  // a share out here is received, sound and all, whatever the stage does
  const desired = video?.publication && !isLocal ? (video.publication as RemoteTrackPublication).isDesired : true;
  useEffect(() => {
    if (target.kind === "screen" && video && !isLocal && !desired) setShareReceived(room, target.identity, true);
  }, [room, target, video, isLocal, desired]);
  // and counts as watching it, as the stage would
  useShownStream(target.kind === "screen" && video && !isLocal ? target.identity : undefined);

  // the share ended, the camera's person left, or the call did: the window goes
  useEffect(() => {
    if (!missing) return;
    const timer = window.setTimeout(() => popOuts.close(entry.key), GONE_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [missing, entry.key]);

  return (
    <div className="flex h-full w-full items-center justify-center bg-black text-white">
      {video && live ? (
        <TrackRefContext.Provider value={video}>
          <VideoTrack
            className={cn(
              "h-full w-full object-contain",
              target.kind === "camera" && isLocal && mirrorCamera && MIRRORED_VIDEO_CLASS,
            )}
          />
        </TrackRefContext.Provider>
      ) : (
        <p role="status" className="px-4 text-center text-sm text-white/60">
          {missing ? "This has ended." : target.kind === "camera" ? "The camera is off." : "The stream is paused."}
        </p>
      )}
    </div>
  );
}
