import { api, type IActivitySession } from "@refract-chat/sdk";
import { useState } from "react";
import { ActivityFrame } from "../../src/components/activities/ActivityFrame";
import { ActivityLauncher } from "../../src/components/activities/ActivityLauncher";
import { ActivityTile } from "../../src/components/activities/ActivityTile";
import { ActivityNotificationsBridge } from "../../src/components/activities/ActivityNotificationsBridge";
import { VoiceChannelEntry } from "../../src/components/shell/VoiceChannelEntry";
import { AudioEventsBridge } from "../../src/components/AudioEventsBridge";
import { useActivitySession } from "../../src/hooks/useActivitySession";
import { useCurrentUser } from "../../src/hooks/useCurrentUser";
import { useConversation } from "../../src/hooks/useConversations";
import { useInstanceConfig } from "../../src/hooks/useInstanceConfig";
import { useFullscreen } from "../../src/hooks/useFullscreen";
import { instanceStore } from "../../src/lib/stores/instanceStore";
import { activityFrame, activitySessions } from "../../src/lib/activities";
import { callContentFocus } from "../../src/lib/callContentFocus";
import { usePreferences } from "../../src/contexts/PreferencesContext";
import { subscribeFramePushToTalk } from "../../src/lib/pushToTalk";
import { deliver, livekitState, socketEmits } from "./contexts";
import { useMovedData } from "./movedData";

const params = new URLSearchParams(location.search);
const snapshots: { channelId: number; response: ReturnType<typeof api.activity.getSession> }[] = [];
if (params.has("activity")) {
  const getSession = api.activity.getSession.bind(api.activity);
  api.activity.getSession = (channelId) => {
    const response = getSession(channelId);
    snapshots.push({ channelId, response });
    // Keep the real SDK transport and the exact promise its consumer awaits.
    return response;
  };
}
let support = params.has("activitySupport") ? params.get("activitySupport") === "true" : undefined;
let releaseDetails = () => {};
const detailsReady = params.has("delayActivityDetails")
  ? new Promise<void>((resolve) => {
      releaseDetails = resolve;
    })
  : Promise.resolve();

export const activityControl = {
  detailsRequests: 0,
  async waitForSnapshots(channelId: number) {
    const requests = snapshots.filter((request) => request.channelId === channelId);
    // Registered after useActivitySession's callbacks: their cache updates run
    // before this settles, even when response.json() has not finished yet.
    await Promise.all(
      requests.map(({ response }) =>
        response.then(
          () => undefined,
          () => undefined,
        ),
      ),
    );
    return requests.length;
  },
  async instanceDetails() {
    activityControl.detailsRequests++;
    await detailsReady;
    return { instanceDetails: support === undefined ? {} : { activities: support } };
  },
  releaseDetails: () => releaseDetails(),
  support: (enabled: boolean) => {
    support = enabled;
  },
  reconnect: () => deliver("connect", undefined),
  update: (channelId: number, session: IActivitySession | null) =>
    deliver("activity:session:updated", { channelId, session }),
  finish: (channelId: number) => deliver("channel:room:finished", { channelId }),
  cached: (channelId: number) => activitySessions.get(channelId),
  focused: () => callContentFocus.get(),
};

// what the call's push to talk hears from an activity's page
const talk: boolean[] = [];
subscribeFramePushToTalk((pressed) => talk.push(pressed));

Object.assign(activityControl, {
  talk,
  /** what someone else's copy of the page sent, as the instance passes it on */
  message: (event: unknown) => deliver("activity:message", event),
  /** what this copy's page had the app send */
  sent: () => socketEmits.filter(([event]) => event === "activity:send").map(([, data]) => data),
});
Object.assign(window, { activityTest: activityControl });

// ?remoteActivity: the call is another instance's, and its page knows the two of us by that instance's ids
const REMOTE_ACTIVITY = params.has("remoteActivity");

const FRAME_SESSION: IActivitySession = {
  id: "session-frame",
  channelId: 30,
  activity: {
    id: 1,
    name: "Game",
    url: "https://activity.example.test/game",
    description: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  },
  startedBy: 1,
  startedAt: 0,
  participantIds: REMOTE_ACTIVITY ? [1, 2] : [1],
  ...(REMOTE_ACTIVITY ? { instance: "remote.example", pageIds: { 1: 41, 2: 42 } } : {}),
};
const self = { id: 1, name: "owner", avatarUrl: null };
const friend = { id: 2, name: "friend", avatarUrl: null };

/** an activity's real frame, joined, with a button outside it to take the keyboard back */
function FrameProbe() {
  // an admin's refresh, as the session's update brings it
  const [session, setSession] = useState(FRAME_SESSION);
  Object.assign(activityControl, {
    refreshFrame: () =>
      setSession((current) => ({
        ...current,
        activity: { ...current.activity, revision: (current.activity.revision ?? 0) + 1 },
      })),
  });
  return (
    <>
      <button>Outside the activity</button>
      <div style={{ width: 480, height: 270 }}>
        <ActivityFrame
          session={session}
          target={activityFrame(session.activity.url, location.href, session.instance)!}
          self={self}
          participants={REMOTE_ACTIVITY ? [self, friend] : [self]}
          onClose={() => {}}
        />
      </div>
    </>
  );
}

/** Real metadata loading and activity consumers, with auth/socket boundaries simulated. */
export function ActivityProbe() {
  if (new URLSearchParams(location.search).has("activityFrame")) return <FrameProbe />;
  return <ActivityCallProbe />;
}

function ActivityCallProbe() {
  const data = useMovedData();
  const { updatePreferences } = usePreferences();
  const { activitiesSupported } = useInstanceConfig();
  // Keep the viewed call independent from DataBootstrap's initial server restore.
  const [channelId, setChannelId] = useState<number | null>(null);
  const [, refreshCall] = useState(0);
  Object.assign(activityControl, {
    notifications: (enabled: boolean) => {
      updatePreferences({ enableToastNotifications: enabled });
      refreshCall((current) => current + 1);
    },
    connection: (connected: boolean) => {
      livekitState.isConnected = connected;
      refreshCall((current) => current + 1);
    },
  });
  return (
    <>
      {params.has("activitySounds") && <AudioEventsBridge />}
      {params.has("activityNotifications") && <ActivityNotificationsBridge />}
      <output data-testid="ready">{String(!data.isLoadingInitialData)}</output>
      <output data-testid="activities-supported">{String(activitiesSupported)}</output>
      <output data-testid="channel">{channelId ?? "none"}</output>
      <button onClick={() => setChannelId(30)}>First channel</button>
      <button onClick={() => setChannelId(31)}>Second channel</button>
      <button onClick={() => void instanceStore.load()}>Refresh instance details</button>
      {channelId !== null && (
        <>
          <ProbeStage channelId={channelId} />
          <ActivityLauncher channelId={channelId} trigger={<button>Activities</button>} />
        </>
      )}
    </>
  );
}

/** the call's activity as the stage shows it: a tile while one is open */
function ProbeStage({ channelId }: { channelId: number }) {
  const session = useActivitySession(channelId);
  const channel = useConversation(channelId);
  const currentUser = useCurrentUser();
  const fullscreen = useFullscreen<HTMLDivElement>();
  return (
    <>
      {channel && params.has("activityNotifications") && (
        <div style={{ width: 240 }}>
          <VoiceChannelEntry channel={channel}>{() => <p>{channel.name}</p>}</VoiceChannelEntry>
        </div>
      )}
      <div ref={fullscreen.ref} className="relative" style={{ width: 480, height: 270 }}>
        <p>Voice channel {channelId}</p>
        {session && (
          <ActivityTile
            session={session}
            joined={!!currentUser && session.participantIds.includes(currentUser.id)}
            rect={{ left: 0, top: 0, width: 480, height: 270 }}
            focused
            isFullscreen={fullscreen.isFullscreen}
            onToggleFullscreen={fullscreen.toggle}
            onShow={() => {}}
          />
        )}
      </div>
    </>
  );
}
