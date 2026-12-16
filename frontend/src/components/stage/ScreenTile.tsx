import { useRef, useSyncExternalStore } from "react";
import { TrackRefContext, VideoTrack } from "@livekit/components-react";
import { MonitorOff, MonitorPlay, PictureInPicture2, Settings, Volume1, Volume2, VolumeX } from "lucide-react";

import { MAX_CALL_VOLUME, MIN_CALL_VOLUME, useLivekit } from "../../contexts/LivekitContext";
import { usePopOut } from "../../hooks/usePopOut";
import { useShownStream } from "../../hooks/useShownStream";
import type { ScreenItem } from "../../hooks/useStage";
import {
  callBarAnchor,
  localStreamPictureInPicture,
  streamPictureInPicture,
  watchedStream,
} from "../../lib/floatingPlayer";
import { VIDEO_POP_OUT_SIZE } from "../../lib/popOut";
import type { TileRect } from "../../lib/videoGrid";
import { ScreenShareContextMenu } from "../ScreenShareContextMenu";
import { ScreenShareSettingsPopover } from "../ScreenShareSettingsPopover";
import { StreamViewersBadge } from "../StreamViewers";
import { UserAvatar } from "../UserAvatar";
import { FullscreenButton, PersonTitle, PopOutButton, PoppedOutCard, StageTile, tileButtonClass } from "./StageTile";
import { StreamStatsBadge } from "./StreamStatsBadge";

interface ScreenTileProps {
  item: ScreenItem;
  rect?: TileRect;
  /** shown large; the others can be clicked to take its place */
  focused: boolean;
  /** being received: always for your own share, which is only a preview */
  watched: boolean;
  /** watch it, and show it large */
  onShow: () => void;
  onStopWatching: () => void;
  onWatchOnly?: () => void;
  /** the stage is full screen, which this tile's controls can change */
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  /** where menus open while the stage is full screen */
  portalContainer?: HTMLElement | null;
}

/**
 * A screen share on the stage, with the viewer's own controls for it in its
 * title bar: how loud it plays, whether to receive it at all, picture in
 * picture and full screen.
 *
 * Stopping watching leaves the share as a card to watch it again from, and the
 * stage stops receiving it. That only affects this viewer.
 *
 * While it is shown, its title also has the live frame rate and bitrate: what
 * your own share sends, or what you receive of someone else's.
 */
export function ScreenTile({
  item,
  rect,
  focused,
  watched,
  onShow,
  onStopWatching,
  onWatchOnly,
  isFullscreen,
  onToggleFullscreen,
  portalContainer,
}: ScreenTileProps) {
  const { person, video } = item;
  const { isLocal, identity, name } = person;
  const { isScreenSharing, streamVolumes, setStreamVolume, connectedChannelId } = useLivekit();
  const volume = streamVolumes[identity] ?? 100;
  // restored when the mute button is pressed again
  const volumeBeforeMute = useRef(volume > 0 ? volume : 100);
  const anchor = useSyncExternalStore(callBarAnchor.subscribe, callBarAnchor.get);
  const pipStore = isLocal ? localStreamPictureInPicture : streamPictureInPicture;
  const pip = useSyncExternalStore(pipStore.subscribe, pipStore.get);
  const isInPip =
    (isLocal || !!anchor.rect) && watched && pip?.channelId === connectedChannelId && pip?.trackSid === item.id;
  const canPip = isLocal ? isScreenSharing : !!anchor.rect;
  // in a window of its own (desktop app), which draws it and counts as watching it instead
  const popOut = usePopOut(
    connectedChannelId != null ? { kind: "screen", channelId: connectedChannelId, identity, trackSid: item.id } : null,
    isLocal ? "Your stream" : `${name}'s stream`,
    VIDEO_POP_OUT_SIZE,
  );
  const isPoppedOut = !!popOut.popped;
  // your own share is a preview, not an audience of one
  useShownStream(!isLocal && watched && !isInPip && !isPoppedOut ? identity : undefined);

  const stopWatching = () => {
    if (pip?.trackSid === item.id) streamPictureInPicture.set(null);
    popOut.close();
    onStopWatching();
  };
  const popOutStream = () => {
    // one place at a time: out of picture in picture, and out of full screen to see the window
    if (isInPip) pipStore.set(null);
    if (isFullscreen) void document.exitFullscreen().catch(() => {});
    void popOut.open();
  };
  const toggleMute = () => {
    if (volume > 0) volumeBeforeMute.current = volume;
    setStreamVolume(identity, volume > 0 ? 0 : volumeBeforeMute.current);
  };
  const enterPictureInPicture = () => {
    if (connectedChannelId == null) return;
    const target = { identity, channelId: connectedChannelId, trackSid: item.id };
    if (!isLocal) watchedStream.set(target);
    pipStore.set(target);
    if (isFullscreen) void document.exitFullscreen().catch(() => {});
  };
  const VolumeIcon = volume === 0 ? VolumeX : volume < 100 ? Volume1 : Volume2;

  const controls = (
    <>
      {watched && !isInPip && (
        <>
          {item.audio && !isLocal && (
            <>
              <button
                type="button"
                onClick={toggleMute}
                className={tileButtonClass}
                aria-label={volume === 0 ? "Unmute stream" : "Mute stream"}
                title={volume === 0 ? "Unmute stream" : "Mute stream"}>
                <VolumeIcon size={15} />
              </button>
              <input
                type="range"
                aria-label={`${name}'s stream volume`}
                title={`${volume}%`}
                min={MIN_CALL_VOLUME}
                max={MAX_CALL_VOLUME}
                step={5}
                value={volume}
                onChange={(event) => setStreamVolume(identity, Number(event.target.value))}
                className="mr-1 hidden w-20 cursor-pointer accent-[var(--primary)] @md:block"
              />
            </>
          )}
          {isLocal && isScreenSharing && (
            <ScreenShareSettingsPopover
              isSharing
              portalContainer={portalContainer}
              trigger={
                <button type="button" className={tileButtonClass} aria-label="Stream settings" title="Stream settings">
                  <Settings size={15} />
                </button>
              }
            />
          )}
          {!isLocal && (
            <button
              type="button"
              onClick={stopWatching}
              className={tileButtonClass}
              aria-label="Stop watching stream"
              title="Stop watching stream">
              <MonitorOff size={15} />
            </button>
          )}
          {popOut.available && !isPoppedOut && <PopOutButton onPopOut={popOutStream} />}
          {canPip && !isPoppedOut && (
            <button
              type="button"
              onClick={enterPictureInPicture}
              className={tileButtonClass}
              aria-label="Picture in picture"
              title="Picture in picture">
              <PictureInPicture2 size={15} />
            </button>
          )}
        </>
      )}
      <FullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} />
    </>
  );

  return (
    <ScreenShareContextMenu
      portalContainer={portalContainer}
      viewer={{
        sharerName: name,
        isLocal,
        volume,
        hasAudio: !!item.audio,
        isWatching: watched,
        isFullscreen,
        onVolumeChange: (next) => setStreamVolume(identity, next),
        onToggleMute: toggleMute,
        onToggleWatching: watched ? stopWatching : onShow,
        onToggleFullscreen,
        onWatchOnly,
      }}>
      <StageTile
        label={`${name}'s stream`}
        source="screen"
        rect={rect}
        speaking={person.speaking}
        onShow={focused ? undefined : onShow}
        title={
          <>
            <PersonTitle person={person} />
            <StreamViewersBadge sharerIdentity={identity} isLocal={isLocal} />
            <StreamStatsBadge track={video.publication?.track} isLocal={isLocal} enabled={watched && !isInPip} />
          </>
        }
        controls={controls || undefined}>
        {isPoppedOut && watched ? (
          <PoppedOutCard onFocus={popOut.focus} onBringBack={popOut.close} />
        ) : isInPip ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
            <PictureInPicture2 size={36} className="text-white/40" />
            <p className="text-sm text-white/60">Playing in picture in picture</p>
            <button
              type="button"
              onClick={() => pipStore.set(null)}
              className="rounded-lg border border-white/25 bg-white/15 px-4 py-2 text-sm text-white hover:bg-white/25">
              Return stream here
            </button>
          </div>
        ) : watched ? (
          // the share's sound is played by RoomAudioRenderer with everyone else's, where
          // ParticipantVolumeBridge's gain (and this tile's slider) applies; attaching it
          // here too would add a second element playing at full volume past that gain
          <TrackRefContext.Provider value={video}>
            <VideoTrack className="h-full w-full object-contain" onDoubleClick={onToggleFullscreen} />
          </TrackRefContext.Provider>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
            <UserAvatar
              userId={person.userId}
              name={name}
              speaking={person.speaking}
              avatarClassName="h-16 w-16"
              fallbackClassName="text-xl"
            />
            <button
              type="button"
              onClick={onShow}
              className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/15 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/25">
              <MonitorPlay size={16} />
              Watch stream
            </button>
          </div>
        )}
      </StageTile>
    </ScreenShareContextMenu>
  );
}
