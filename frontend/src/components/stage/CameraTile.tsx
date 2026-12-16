import { TrackRefContext, VideoTrack } from "@livekit/components-react";
import { Minimize2 } from "lucide-react";

import { useLivekit } from "../../contexts/LivekitContext";
import { MIRRORED_VIDEO_CLASS, useMirrorCamera } from "../../hooks/useMirrorCamera";
import { usePopOut } from "../../hooks/usePopOut";
import type { CameraItem } from "../../hooks/useStage";
import { VIDEO_POP_OUT_SIZE } from "../../lib/popOut";
import type { TileRect } from "../../lib/videoGrid";
import { cn } from "../ui/utils";
import { FullscreenButton, PersonTitle, PopOutButton, PoppedOutCard, StageTile, tileButtonClass } from "./StageTile";

interface CameraTileProps {
  item: CameraItem;
  rect?: TileRect;
  focused: boolean;
  onShow: () => void;
  /** back to its person among the people */
  onShrink: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

/** A camera the viewer asked to see large; it stays with its person among the people too. */
export function CameraTile({
  item,
  rect,
  focused,
  onShow,
  onShrink,
  isFullscreen,
  onToggleFullscreen,
}: CameraTileProps) {
  const [mirrorCamera] = useMirrorCamera();
  const { person } = item;
  const { connectedChannelId } = useLivekit();
  const popOut = usePopOut(
    connectedChannelId != null ? { kind: "camera", channelId: connectedChannelId, identity: person.identity } : null,
    person.isLocal ? "Your camera" : `${person.name}'s camera`,
    VIDEO_POP_OUT_SIZE,
  );
  const popOutCamera = () => {
    if (isFullscreen) void document.exitFullscreen().catch(() => {});
    void popOut.open();
  };
  return (
    <StageTile
      label={`${person.name}'s camera`}
      source="camera"
      rect={rect}
      speaking={person.speaking}
      onShow={focused ? undefined : onShow}
      title={<PersonTitle person={person} />}
      controls={
        <>
          <button
            type="button"
            onClick={onShrink}
            className={tileButtonClass}
            aria-label="Back to the bottom bar"
            title="Back to the bottom bar">
            <Minimize2 size={15} />
          </button>
          {popOut.available && !popOut.popped && <PopOutButton onPopOut={popOutCamera} />}
          <FullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} />
        </>
      }>
      {popOut.popped ? (
        <PoppedOutCard onFocus={popOut.focus} onBringBack={popOut.close} />
      ) : (
        <TrackRefContext.Provider value={item.video}>
          <VideoTrack
            className={cn("h-full w-full object-contain", person.isLocal && mirrorCamera && MIRRORED_VIDEO_CLASS)}
            onDoubleClick={onToggleFullscreen}
          />
        </TrackRefContext.Provider>
      )}
    </StageTile>
  );
}
