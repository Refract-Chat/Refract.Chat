import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Gamepad2, LayoutGrid, MonitorPlay, Orbit, RectangleHorizontal } from "lucide-react";
import type { IActivitySession } from "@refract-chat/sdk";

import { useBottomBarHidden } from "../../hooks/useBottomBarHidden";
import { useCallPeople } from "../../hooks/useCallPeople";
import { useElementSize } from "../../hooks/useElementSize";
import { useFullscreen } from "../../hooks/useFullscreen";
import { useCallMedia, useStageView, type StageItem } from "../../hooks/useStage";
import { callStreamViews } from "../../lib/floatingPlayer";
import { callContentFocus } from "../../lib/callContentFocus";
import { layoutTiles } from "../../lib/videoGrid";
import { ActivityTile } from "../activities/ActivityTile";
import { cn } from "../ui/utils";
import { CameraTile } from "./CameraTile";
import { PeopleRow, type CallCrowd, type WaitingShare } from "./PeopleRow";
import { ScreenTile } from "./ScreenTile";
import { FullscreenButton, TILE_HEADER } from "./StageTile";
import { VoiceOrbit } from "./VoiceOrbit";
import { CallRoomProvider } from "../CallRoomProvider";
import "./stage.css";

interface CallStageProps {
  channelName: string;
  /** the call kept small above a conversation: its people only */
  compact?: boolean;
  /** channel header slot for the stage's layout actions */
  headerActions?: HTMLElement | null;
}

const toggleClass =
  "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 aria-pressed:bg-white/15 aria-pressed:text-white";

/**
 * The call this client is connected to, as every channel shows it: a voice
 * channel in place of its messages, a conversation above them.
 *
 * The activity and each screen share are tiles on the stage, the people in a
 * bar along the bottom with their cameras; a camera is shown large when asked
 * for. The people circle in the orbit when nothing is shared, or when the
 * viewer returns to it; shares stay available to open again.
 *
 * It loads with the first call (components/stage/ChannelCall), and provides
 * the call's room to livekit's hooks itself.
 */
export function CallStage(props: CallStageProps) {
  return (
    <CallRoomProvider>
      <CallStageSurface {...props} />
    </CallRoomProvider>
  );
}

function CallStageSurface({ channelName, compact = false, headerActions }: CallStageProps) {
  const { people, channelId, serverId } = useCallPeople();
  const media = useCallMedia(people, channelId);
  const activity = media.items.find((item) => item.kind === "activity");
  const crowd: CallCrowd = {
    people,
    cameras: media.cameras,
    inActivity: activity?.session.participantIds ?? [],
    serverId,
    voice: channelId != null ? { channelId, channelName } : undefined,
  };
  // collapsed, the stage isn't shown: a stream being watched floats instead
  if (compact)
    return (
      <PeopleRow
        {...crowd}
        onShowCamera={(sid) => {
          const person = people.find((person) => person.sid === sid);
          if (channelId != null && person)
            callContentFocus.request(channelId, { kind: "camera", identity: person.identity });
        }}
      />
    );
  return <Stage media={media} crowd={crowd} channelName={channelName} headerActions={headerActions} />;
}

function Stage({
  media,
  crowd,
  channelName,
  headerActions,
}: {
  media: ReturnType<typeof useCallMedia>;
  crowd: CallCrowd;
  channelName: string;
  headerActions?: HTMLElement | null;
}) {
  const view = useStageView(media);
  const { items } = view;
  const channelId = crowd.voice?.channelId;
  useEffect(() => (channelId != null ? callStreamViews.show(String(channelId)) : undefined), [channelId]);
  const [box, size] = useElementSize<HTMLDivElement>();
  // the whole stage goes full screen, so what it shows can still be changed there
  const { ref: stage, isFullscreen, toggle: toggleFullscreen } = useFullscreen<HTMLDivElement>();
  const [barHidden] = useBottomBarHidden();
  const orbitVisible = view.orbit || !items.length;
  // the one shown large, or all of them alike; the rest wait in the bottom bar
  const shown = orbitVisible ? [] : view.focused ? [view.focused] : items;
  // Joined activities own their fullscreen controls. Keep Refract's chrome
  // out of the picture without changing the saved bottom-bar preference.
  const activityFullscreen = shown.length === 1 && shown[0].kind === "activity" && shown[0].joined;
  const bare = isFullscreen && !orbitVisible && (barHidden || activityFullscreen);
  const focused = shown.length === 1;
  // an activity's page is laid out for whatever space it gets, so on its own it has all of it
  const rects =
    focused && shown[0].kind === "activity"
      ? [{ left: 0, top: 0, width: size.width, height: size.height }]
      : layoutTiles({
          count: shown.length,
          width: size.width,
          height: size.height,
          header: bare ? 0 : TILE_HEADER,
          gap: bare ? 0 : undefined,
        });
  const rectOf = (item: StageItem) => (size.width > 0 ? rects[shown.indexOf(item)] : undefined);
  const fullscreenOf = (item: StageItem) => () => {
    if (!isFullscreen) view.show(item.id);
    toggleFullscreen();
  };
  const shares = new Map<string, WaitingShare>();
  let waitingActivity: IActivitySession | undefined;
  for (const item of items) {
    if (shown.includes(item)) continue;
    if (item.kind === "activity") waitingActivity = item.session;
    else if (item.kind === "screen")
      shares.set(item.person.sid, {
        item,
        watched: item.person.isLocal || view.watched.has(item.id),
        onShow: () => view.show(item.id),
      });
  }

  const tile = (item: StageItem) => {
    const common = { rect: rectOf(item), focused, onShow: () => view.show(item.id) };
    switch (item.kind) {
      case "activity":
        // kept mounted while it waits in the bottom bar, its page still running
        return (
          <ActivityTile
            key={item.id}
            {...common}
            session={item.session}
            joined={item.joined}
            presenting={view.ownsCallMedia}
            serverId={crowd.serverId}
            isFullscreen={isFullscreen}
            onToggleFullscreen={fullscreenOf(item)}
          />
        );
      case "camera":
        return (
          shown.includes(item) && (
            <CameraTile
              key={item.id}
              {...common}
              item={item}
              onShrink={() => view.shrinkCamera(item.person.sid)}
              isFullscreen={isFullscreen}
              onToggleFullscreen={fullscreenOf(item)}
            />
          )
        );
      case "screen":
        return (
          shown.includes(item) && (
            <ScreenTile
              key={item.id}
              {...common}
              item={item}
              watched={item.person.isLocal || view.watched.has(item.id)}
              onStopWatching={() => view.stopWatching(item.id)}
              onWatchOnly={items.length > 1 ? () => view.watchOnly(item.id) : undefined}
              isFullscreen={isFullscreen}
              onToggleFullscreen={fullscreenOf(item)}
              portalContainer={isFullscreen ? stage.current : undefined}
            />
          )
        );
    }
  };

  // The channel header is outside the browser's fullscreen element. Keep the
  // same layout actions inside the stage while fullscreen (or used on its own).
  const inHeader = !!headerActions && !isFullscreen;
  const layoutButtonClass = inHeader
    ? "shell-icon-button aria-pressed:bg-accent aria-pressed:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    : cn(toggleClass, "p-1.5");
  const orbitButton = (
    <button
      type="button"
      className={layoutButtonClass}
      aria-label="Back to orbit"
      title="Back to orbit"
      onClick={view.showOrbit}>
      <Orbit size={18} aria-hidden />
    </button>
  );
  const layoutActions = !orbitVisible && (!inHeader || items.length > 1) && (
    <div role="toolbar" aria-label="Stage layout" className="flex shrink-0 items-center gap-1">
      {!inHeader && orbitButton}
      {items.length > 1 && (
        <>
          <button
            type="button"
            className={toggleClass}
            aria-label="Focus"
            title="Focus on one stream or activity"
            aria-pressed={!view.tiled}
            onClick={() => view.setTiled(false)}>
            <RectangleHorizontal size={14} aria-hidden /> Focus
          </button>
          <button
            type="button"
            className={toggleClass}
            aria-label="Tiles"
            title="Show streams and activities as tiles"
            aria-pressed={view.tiled}
            onClick={() => view.setTiled(true)}>
            <LayoutGrid size={14} aria-hidden /> Tiles
          </button>
        </>
      )}
    </div>
  );

  return (
    <div
      ref={stage}
      data-call-stage
      data-bare={bare || undefined}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col [&:fullscreen]:bg-black",
        !bare && items.length > 0 && "gap-2 p-2 md:p-3",
      )}>
      {inHeader && !orbitVisible && createPortal(orbitButton, headerActions)}
      {!bare && layoutActions}
      {orbitVisible && (items.length > 0 || isFullscreen) && (
        <div role="toolbar" aria-label="Available streams and activities" className="flex shrink-0 items-center gap-1">
          <div className="custom-scrollbar flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {items.map((item) =>
              item.kind === "screen" ? (
                <button
                  key={item.id}
                  type="button"
                  className={cn(toggleClass, "shrink-0 max-w-64")}
                  aria-label={`Show ${item.person.name}'s stream`}
                  onClick={() => view.show(item.id)}>
                  <MonitorPlay size={14} className="shrink-0" aria-hidden />
                  <span className="truncate">{item.person.name}'s stream</span>
                </button>
              ) : item.kind === "activity" ? (
                <button
                  key={item.id}
                  type="button"
                  className={cn(toggleClass, "shrink-0 max-w-64")}
                  aria-label={`Show ${item.session.activity.name} activity`}
                  onClick={() => view.show(item.id)}>
                  <Gamepad2 size={14} className="shrink-0" aria-hidden />
                  <span className="truncate">{item.session.activity.name}</span>
                </button>
              ) : null,
            )}
          </div>
          {isFullscreen && <FullscreenButton isFullscreen onToggle={toggleFullscreen} />}
        </div>
      )}
      {/* one container and one order however many are shown, so an activity's page is never loaded again */}
      <div
        ref={box}
        data-stage-layout={orbitVisible ? "orbit" : view.focused ? "focus" : "tiles"}
        className="relative flex min-h-0 flex-1 flex-col">
        {items.map(tile)}
        {orbitVisible && (
          <VoiceOrbit
            people={crowd.people}
            cameras={crowd.cameras}
            inActivity={crowd.inActivity}
            onShowCamera={view.showCamera}
            channelName={channelName}
            serverId={crowd.serverId}
            voice={crowd.voice}
          />
        )}
      </div>
      {!bare && !orbitVisible ? (
        <PeopleRow
          {...crowd}
          shares={shares}
          activity={waitingActivity && { session: waitingActivity, onShow: () => view.show("activity") }}
          onShowCamera={view.showCamera}
          hideable
        />
      ) : null}
    </div>
  );
}
