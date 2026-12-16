import type { CSSProperties } from "react";
import type { TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { TrackRefContext, VideoTrack } from "@livekit/components-react";
import type { IActivitySession } from "@refract-chat/sdk";
import { ChevronDown, ChevronUp, MonitorPlay } from "lucide-react";

import { useLivekit } from "../../contexts/LivekitContext";
import { voiceStatus, type CallPerson } from "../../hooks/useCallPeople";
import { MIRRORED_VIDEO_CLASS, useMirrorCamera } from "../../hooks/useMirrorCamera";
import { useShownStream } from "../../hooks/useShownStream";
import type { ScreenItem } from "../../hooks/useStage";
import { useBottomBarHidden } from "../../hooks/useBottomBarHidden";
import { profileScopeKey } from "../../lib/profileStyle";
import { ActivityCard } from "../activities/ActivityTile";
import { BotBadge } from "../BotBadge";
import { ProfileView } from "../profile/ProfileView";
import { useProfileViewModel } from "../profile/model";
import { UserAvatar } from "../UserAvatar";
import { UserMenu, type VoiceMenuContext } from "../UserMenu";
import { VoiceAfkIcon, VoiceStatusIcons } from "../VoiceStatusIcons";
import { cn } from "../ui/utils";

/** everyone in the call, as the stage shows them */
export interface CallCrowd {
  people: CallPerson[];
  /** cameras this viewer can see, by participant sid */
  cameras: Map<string, TrackReferenceOrPlaceholder>;
  /** who has the call's activity open */
  inActivity: number[];
  serverId?: number;
  voice?: VoiceMenuContext;
}

/** a share not on the stage, waiting with its sharer */
export interface WaitingShare {
  item: ScreenItem;
  watched: boolean;
  onShow: () => void;
}

interface PeopleRowProps extends CallCrowd {
  /** shares the stage isn't showing, by their sharer's sid */
  shares?: Map<string, WaitingShare>;
  /** the activity, when the stage isn't showing it */
  activity?: { session: IActivitySession; onShow: () => void };
  /** shows someone's camera large */
  onShowCamera?: (sid: string) => void;
  /** offer to hide the bar, beneath a stage that has something else to show */
  hideable?: boolean;
}

const rowTile = "h-28 shrink-0 aspect-video md:h-32";

/** people with a camera on first, then those sharing, each group in the call's order */
const ordered = (people: CallPerson[], cameras: Map<string, unknown>, shares?: Map<string, unknown>) => {
  const rank = (person: CallPerson) => (cameras.has(person.sid) ? 0 : shares?.has(person.sid) ? 1 : 2);
  return [...people].sort((a, b) => rank(a) - rank(b));
};

/**
 * Everyone in the call along the bottom of the stage, scrolling sideways when
 * there are more than fit. A share or the activity the stage isn't showing
 * waits here too, to be shown again; the button just above hides the lot.
 */
export function PeopleRow({ shares, activity, onShowCamera, hideable = false, ...crowd }: PeopleRowProps) {
  const [hidden, setHidden] = useBottomBarHidden();
  const collapsed = hideable && hidden;
  return (
    <div className="flex shrink-0 flex-col gap-2">
      {hideable && (
        <button
          type="button"
          aria-pressed={hidden}
          onClick={() => setHidden(!hidden)}
          className="relative z-30 flex items-center gap-1.5 self-start rounded-md bg-background/90 px-2 py-1 text-xs text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">
          {hidden ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
          {hidden ? "Show bottom bar" : "Hide bottom bar"}
        </button>
      )}
      {!collapsed && (
        <div data-call-people className="custom-scrollbar flex gap-3 overflow-x-auto pb-1">
          {activity && (
            <ActivityCard
              session={activity.session}
              serverId={crowd.serverId}
              onShow={activity.onShow}
              className={rowTile}
            />
          )}
          {ordered(crowd.people, crowd.cameras, shares).map((person) => (
            <PersonTile
              key={person.sid}
              person={person}
              camera={crowd.cameras.get(person.sid)}
              share={shares?.get(person.sid)}
              onShowCamera={onShowCamera && (() => onShowCamera(person.sid))}
              inActivity={crowd.inActivity.includes(person.userId ?? -1)}
              serverId={crowd.serverId}
              voice={crowd.voice}
              className={rowTile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface PersonTileProps {
  person: CallPerson;
  /** their camera, if it is on; one this viewer hid shows their profile instead */
  camera?: TrackReferenceOrPlaceholder;
  /** their share, while the stage isn't showing it: a small picture in the corner, which shows it */
  share?: WaitingShare;
  /** a click on their camera shows it large; without one, a click opens their profile */
  onShowCamera?: () => void;
  inActivity?: boolean;
  serverId?: number;
  voice?: VoiceMenuContext;
  className?: string;
  style?: CSSProperties;
}

/**
 * Someone in the call: their camera if it is on, their profile if not, in the
 * same box either way so a row of them stays even.
 */
export function PersonTile({
  person,
  camera,
  share,
  onShowCamera,
  inActivity,
  serverId,
  voice,
  className,
  style,
}: PersonTileProps) {
  const { hiddenWebcams } = useLivekit();
  const [mirrorCamera] = useMirrorCamera();
  const { userId, name } = person;
  const webcamHidden = userId != null && !!hiddenWebcams[userId];
  const video = webcamHidden ? undefined : camera;
  const enlarge = video ? onShowCamera : undefined;

  const tile = (
    <button
      type="button"
      onClick={enlarge}
      aria-label={`${name}'s profile`}
      aria-description={enlarge ? "Click to show their camera large" : undefined}
      title={`${name}, ${voiceStatus(person, inActivity)}`}
      data-call-user-id={userId}
      data-webcam-hidden={(webcamHidden && !!camera) || undefined}
      className="absolute inset-0 h-full w-full">
      {/* only the picture fades, so the name stays readable on an AFK tile */}
      <span className={cn("absolute inset-0", person.afk && "opacity-40 grayscale")}>
        {video ? (
          <TrackRefContext.Provider value={video}>
            <VideoTrack
              className={cn("h-full w-full object-cover", person.isLocal && mirrorCamera && MIRRORED_VIDEO_CLASS)}
            />
          </TrackRefContext.Provider>
        ) : (
          <CallProfile userId={userId} name={name} serverId={serverId} speaking={person.speaking} />
        )}
      </span>
      <span className="absolute bottom-2 left-2 flex max-w-[90%] items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-white/80">
        {person.afk && <VoiceAfkIcon size={13} />}
        <VoiceStatusIcons person={person} size={13} />
        <span className="truncate text-xs font-medium text-white/90">{name}</span>
        <BotBadge isBot={person.isBot} />
      </span>
    </button>
  );

  return (
    <div
      style={style}
      className={cn(
        "relative overflow-hidden rounded-xl border bg-black/40 [container-type:size] hover:border-white/40",
        person.speaking ? "border-primary ring-2 ring-primary/40" : "border-white/20",
        className,
      )}>
      {userId != null ? (
        <UserMenu
          userId={userId}
          username={person.username}
          serverId={serverId}
          voice={voice}
          // a click on a camera shows it large; the menu is still a right-click away
          card={!enlarge}
          cardSide="top"
          dragToSplit
          messageOnDoubleClick>
          {tile}
        </UserMenu>
      ) : (
        tile
      )}
      {share && <SharePreview name={name} share={share} isLocal={person.isLocal} identity={person.identity} />}
    </div>
  );
}

/** a share waiting with its sharer: a small picture of it, or an offer to watch it */
function SharePreview({
  name,
  share,
  isLocal,
  identity,
}: {
  name: string;
  share: WaitingShare;
  isLocal: boolean;
  identity: string;
}) {
  const drawn = share.watched ? share.item.video : undefined;
  useShownStream(drawn && !isLocal ? identity : undefined);
  return (
    <button
      type="button"
      onClick={share.onShow}
      aria-label={`Show ${name}'s stream`}
      title={`Show ${name}'s stream`}
      className="absolute right-1.5 top-1.5 grid aspect-video w-[45%] place-items-center overflow-hidden rounded-md border border-white/30 bg-black/80 text-[10px] text-white/75 shadow-lg hover:border-white/60">
      {drawn ? (
        <TrackRefContext.Provider value={drawn}>
          <VideoTrack className="h-full w-full object-contain" />
        </TrackRefContext.Provider>
      ) : (
        <span className="flex items-center gap-1">
          <MonitorPlay size={12} aria-hidden /> Watch
        </span>
      )}
    </button>
  );
}

/** Reuse the profile theme and CSS boundary, with a call layout focused on their picture. */
function CallProfile({
  userId,
  name,
  serverId,
  speaking,
}: {
  userId?: number;
  name: string;
  serverId?: number;
  speaking: boolean;
}) {
  const model = useProfileViewModel(userId, { serverId });
  return model ? (
    <ProfileView
      model={model}
      surface="call"
      speaking={speaking}
      scope={profileScopeKey(model.userId)}
      className="pointer-events-none h-full w-full"
    />
  ) : (
    <div className="flex h-full w-full items-center justify-center">
      <UserAvatar
        userId={userId}
        speaking={speaking}
        name={name}
        className="h-[min(80cqw,80cqh)] w-[min(80cqw,80cqh)]"
        avatarClassName="h-full w-full"
        fallbackClassName="text-[min(24cqw,24cqh)]"
      />
    </div>
  );
}
