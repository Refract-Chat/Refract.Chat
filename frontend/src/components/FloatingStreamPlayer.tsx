import { TrackRefContext, useMaybeRoomContext, useTracks, VideoTrack } from "@livekit/components-react";
import { CallRoomProvider } from "./CallRoomProvider";
import type { TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { Track } from "livekit-client";
import type { RemoteTrackPublication } from "livekit-client";
import { Dock, EyeOff, Maximize2, MonitorOff, MonitorUp, MoveDiagonal2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useUserLookup } from "../hooks/useUsers";
import { useDisplayName } from "../hooks/useDisplayName";
import { useLivekit } from "../contexts/LivekitContext";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { useOpenConversation } from "../hooks/useOpenConversation";
import { useShownStream } from "../hooks/useShownStream";
import { useFloatingWindow } from "../hooks/useFloatingWindow";
import {
  callBarAnchor,
  callStreamViews,
  dockedPlayerRect,
  dockedStreamAnchor,
  watchedStream,
  localStreamPictureInPicture,
  streamPictureInPicture,
  STOP_FLOATING_STREAM_EVENT,
} from "../lib/floatingPlayer";
import type { CallDrag } from "../lib/callDrop";
import { shownStreams } from "../lib/streamViewers";
import { useChannel } from "../hooks/useChannels";

const POSITION_STORAGE_KEY = "chat-app-stream-player-position";
const PREVIEW_POSITION_STORAGE_KEY = "chat-app-host-preview-position";
/** whether the player was last left docked on the call bar */
const DOCKED_STORAGE_KEY = "chat-app-stream-player-docked";
const PREVIEW_DOCKED_STORAGE_KEY = "chat-app-host-preview-docked";

const controlButtonClass =
  "rounded-md p-1.5 text-white/80 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50";

const subscribeShown = (listener: () => void) => shownStreams.subscribe(listener);
const subscribeCallViews = (listener: () => void) => callStreamViews.subscribe(listener);

// When another stream owns the call-bar dock, start the host preview in
// the opposite corner. Both players keep their own saved placement.
const previewStart = () => ({ right: 16, bottom: Math.max(16, window.innerHeight - 16 - (352 * 9) / 16) });

/**
 * Keeps the screen share you were watching playing in a small player you can
 * drag anywhere, once you leave the call's page for another channel, server or
 * your friends. It goes when you come back to the stream, stop watching it, or
 * it ends. Broadcasters also keep an independent preview of their own share.
 */
export function FloatingStreamPlayer() {
  // the call's room for livekit's hooks: the app above it does not load livekit
  return (
    <CallRoomProvider>
      <FloatingStreamSurface />
    </CallRoomProvider>
  );
}

function FloatingStreamSurface() {
  // finding the share needs a room; outside a call there is nothing to play
  return useMaybeRoomContext() ? <FloatingStreamHost /> : null;
}

function FloatingStreamHost() {
  const { connectedChannelId, participants, isScreenSharing, localParticipantSid } = useLivekit();
  const connectedChannel = useChannel(connectedChannelId);
  const { getUserIdByGuid } = useUserLookup();
  const getDisplayName = useDisplayName();
  const connectedCall = useLiveChannel(connectedChannelId);
  const remembered = useSyncExternalStore(watchedStream.subscribe, watchedStream.get);
  const pip = useSyncExternalStore(streamPictureInPicture.subscribe, streamPictureInPicture.get);
  const anchor = useSyncExternalStore(callBarAnchor.subscribe, callBarAnchor.get);
  const localPip = useSyncExternalStore(localStreamPictureInPicture.subscribe, localStreamPictureInPicture.get);
  const [hiddenPreviewTrackSid, setHiddenPreviewTrackSid] = useState<string | null>(null);
  const isCallOnPage = useSyncExternalStore(
    subscribeCallViews,
    () => connectedChannelId != null && callStreamViews.onPage(String(connectedChannelId)),
  );
  // The call bar can briefly unmount while changing authenticated routes.
  // Keep the explicit stream until its exact target is handed back below.
  const watched = pip?.channelId === connectedChannelId ? pip : remembered;
  const tracks = useTracks(
    [
      { source: Track.Source.ScreenShare, withPlaceholder: false },
      { source: Track.Source.ScreenShareAudio, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );

  const sharerTrack = (source: Track.Source) =>
    watched
      ? tracks.find((track) => track.source === source && track.participant.identity === watched.identity)
      : undefined;
  const videoTrack = sharerTrack(Track.Source.ScreenShare);
  const publication = videoTrack?.publication as RemoteTrackPublication | undefined;
  const localVideo =
    isScreenSharing && connectedChannelId != null
      ? tracks.find(
          (track) =>
            track.source === Track.Source.ScreenShare &&
            (track.participant.isLocal || track.participant.sid === localParticipantSid) &&
            track.publication?.isEnabled &&
            track.publication.track &&
            track.publication.track.mediaStreamTrack?.readyState !== "ended",
        )
      : undefined;
  const localTrackSid = localVideo?.publication?.trackSid;
  const isLocalInPip = localPip?.channelId === connectedChannelId && localPip?.trackSid === localTrackSid;
  useEffect(() => {
    if (localPip && (!localTrackSid || !isLocalInPip)) localStreamPictureInPicture.set(null);
  }, [localPip, localTrackSid, isLocalInPip]);
  useEffect(() => {
    // Hiding is temporary for this trip away from the call and this share.
    setHiddenPreviewTrackSid(null);
  }, [localTrackSid, isCallOnPage]);

  // the same share the stage had, in the call still joined, and still received
  const isWatching =
    !!watched &&
    watched.channelId === connectedChannelId &&
    publication?.trackSid === watched.trackSid &&
    publication.isEnabled &&
    publication.isDesired;
  const identity = isWatching ? watched.identity : undefined;
  useEffect(() => {
    if (!pip) return;
    if (pip.channelId !== connectedChannelId) {
      streamPictureInPicture.set(null);
    } else if (!anchor.rect) {
      // Classic and routes without a bar retain ordinary floating playback;
      // the most recently focused stage may have been a different stream.
      watchedStream.set(pip);
      streamPictureInPicture.set(null);
    }
  }, [pip, connectedChannelId, !!anchor.rect]);

  // held while it is watched at all, so moving between the stage and this
  // player never tells the sharer this viewer stopped watching
  useShownStream(identity, "floating");
  const isOnPage = useSyncExternalStore(subscribeShown, () => !!identity && shownStreams.onPage(identity));

  const showRemote = !!watched && !!identity && !!videoTrack && !isOnPage;
  const showLocal =
    !!localVideo && !!localTrackSid && hiddenPreviewTrackSid !== localTrackSid && (!isCallOnPage || isLocalInPip);
  const sharer = participants.find((participant) => participant.identity === identity);
  const callServerId = connectedChannel?.serverId ?? connectedCall?.serverId;
  // voice only knows the username, so their nickname in the call's server is looked up
  const sharerName = (sharerIdentity: string) => {
    const fallback = sharer?.name || sharerIdentity;
    const userId = getUserIdByGuid(sharerIdentity);
    return userId != null ? getDisplayName(userId, callServerId, fallback) : fallback;
  };
  return (
    <>
      {showRemote && (
        <FloatingStream
          key={watched.trackSid}
          channelId={watched.channelId}
          videoTrack={videoTrack}
          audioTrack={sharerTrack(Track.Source.ScreenShareAudio)}
          sharerName={sharerName(identity)}
        />
      )}
      {showLocal && (
        <FloatingStream
          key={localTrackSid}
          channelId={connectedChannelId!}
          videoTrack={localVideo}
          sharerName="Your stream preview"
          isLocal
          allowDock={!showRemote}
          onHidePreview={() => {
            if (!isCallOnPage) setHiddenPreviewTrackSid(localTrackSid);
            localStreamPictureInPicture.set(null);
          }}
        />
      )}
    </>
  );
}

interface FloatingStreamProps {
  /** the call the stream is in */
  channelId: number;
  videoTrack: TrackReferenceOrPlaceholder;
  audioTrack?: TrackReferenceOrPlaceholder;
  sharerName: string;
  isLocal?: boolean;
  allowDock?: boolean;
  onHidePreview?: () => void;
}

function FloatingStream({
  channelId,
  videoTrack,
  audioTrack,
  sharerName,
  isLocal = false,
  allowDock = true,
  onHidePreview,
}: FloatingStreamProps) {
  const { streamVolumes, setStreamVolume, requestStream } = useLivekit();
  const openConversation = useOpenConversation();
  const identity = videoTrack.participant.identity;

  // docked, it sits on top of the floating call bar and follows it; without a
  // bar (the classic layout) it floats wherever it was left
  const anchorState = useSyncExternalStore(callBarAnchor.subscribe, callBarAnchor.get);
  const anchor = allowDock ? anchorState.rect : null;
  const canResize = isLocal || !!anchor;
  // dropped on a conversation, the call opens beside it showing this stream
  const callDrag = useMemo<CallDrag>(
    () => ({
      channelId,
      content: { kind: "screen", identity },
      label: isLocal ? "your stream" : `${sharerName}'s stream`,
    }),
    [channelId, identity, isLocal, sharerName],
  );
  const {
    ref: playerRef,
    dockBox,
    dock,
    style,
    windowProps,
    resizeHandleProps,
  } = useFloatingWindow({
    positionKey: isLocal ? PREVIEW_POSITION_STORAGE_KEY : POSITION_STORAGE_KEY,
    dockedKey: isLocal ? PREVIEW_DOCKED_STORAGE_KEY : DOCKED_STORAGE_KEY,
    startOffset: isLocal ? previewStart : undefined,
    anchor,
    resizable: canResize,
    onActivate: () => void returnToStream(),
    callDrag,
  });
  // the activity's mini window docks on top of a docked stream
  useLayoutEffect(() => {
    if (!dockBox || !anchor) return;
    dockedStreamAnchor.setRect(dockedPlayerRect(anchor, { width: window.innerWidth, height: window.innerHeight }));
    return () => dockedStreamAnchor.setRect(null);
  }, [dockBox?.left, dockBox?.bottom, dockBox?.width]); // eslint-disable-line react-hooks/exhaustive-deps

  const volume = streamVolumes[identity] ?? 100;
  // restored when the mute button is pressed again
  const volumeBeforeMute = useRef(volume > 0 ? volume : 100);

  const returnToStream = async () => {
    if (isLocal) localStreamPictureInPicture.set(null);
    else streamPictureInPicture.set(null);
    // spotlight this share again, rather than whichever the stage picks first
    if (await openConversation(channelId, undefined, { preserveSplit: true })) requestStream(channelId, identity);
  };

  const stopWatching = () => {
    window.dispatchEvent(
      new CustomEvent(STOP_FLOATING_STREAM_EVENT, {
        detail: { channelId, identity, trackSid: videoTrack.publication?.trackSid },
      }),
    );
    // as on the stage: unsubscribing, so a stream nobody looks at costs nothing
    (videoTrack.publication as RemoteTrackPublication | undefined)?.setSubscribed(false);
    (audioTrack?.publication as RemoteTrackPublication | undefined)?.setSubscribed(false);
    watchedStream.set(null);
    streamPictureInPicture.set(null);
  };

  const toggleMute = () => {
    if (volume > 0) {
      volumeBeforeMute.current = volume;
      setStreamVolume(identity, 0);
    } else {
      setStreamVolume(identity, volumeBeforeMute.current);
    }
  };

  return (
    <div
      ref={playerRef}
      data-floating-stream
      data-local-preview={isLocal || undefined}
      data-docked={dockBox ? "true" : undefined}
      role="region"
      aria-label={`${isLocal ? sharerName : `${sharerName}'s stream`}, picture in picture. Arrow keys move it; Enter goes back to the call.${canResize ? " Plus and minus resize it." : ""}${anchor ? " Home docks it above the call." : ""}`}
      tabIndex={0}
      {...windowProps}
      style={style}
      className="group fixed z-40 aspect-video w-[min(22rem,calc(100vw-2rem))] cursor-grab touch-none select-none overflow-hidden rounded-xl border border-white/20 bg-black shadow-2xl active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">
      {/* the share's audio carries on through RoomAudioRenderer, as it does for the stage */}
      <TrackRefContext.Provider value={videoTrack}>
        <VideoTrack muted={true} className="pointer-events-none h-full w-full object-contain" />
      </TrackRefContext.Provider>

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-1.5 bg-gradient-to-b from-black/70 to-transparent px-2.5 pb-5 pt-2 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <MonitorUp size={13} className="shrink-0 text-white" strokeWidth={2.4} />
        <span className="truncate text-xs font-medium text-white/90">{sharerName}</span>
      </div>

      <div
        role="toolbar"
        aria-label={`${sharerName}'s stream controls`}
        className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-white/20 bg-black/70 px-1.5 py-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          onClick={() => void returnToStream()}
          className={controlButtonClass}
          title="Back to the stream"
          aria-label="Back to the stream">
          <Maximize2 size={16} />
        </button>

        {anchor && !dockBox && (
          <button
            type="button"
            className={controlButtonClass}
            title="Dock above call"
            aria-label="Dock above call"
            onClick={dock}>
            <Dock size={16} />
          </button>
        )}

        {!isLocal && audioTrack && (
          <button
            type="button"
            onClick={toggleMute}
            className={controlButtonClass}
            title={volume === 0 ? "Unmute stream" : "Mute stream"}
            aria-label={volume === 0 ? "Unmute stream" : "Mute stream"}>
            {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
        )}

        <button
          type="button"
          onClick={isLocal ? onHidePreview : stopWatching}
          className={controlButtonClass}
          title={isLocal ? "Hide preview (keeps sharing)" : "Stop watching stream"}
          aria-label={isLocal ? "Hide preview" : "Stop watching stream"}>
          {isLocal ? <EyeOff size={16} /> : <MonitorOff size={16} />}
        </button>
      </div>
      {canResize && (
        <button
          type="button"
          aria-label="Resize picture in picture"
          title="Drag to resize; arrow keys also resize"
          className="absolute bottom-0 right-0 cursor-nwse-resize rounded-tl-md bg-black/60 p-1 text-white/70 opacity-0 group-hover:opacity-100 focus:opacity-100"
          {...resizeHandleProps}>
          <MoveDiagonal2 size={15} />
        </button>
      )}
    </div>
  );
}
