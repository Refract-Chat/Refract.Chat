import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { toApiErrorResponse } from "@refract-chat/sdk";

import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useBadgeCounts } from "../hooks/useBadgeCounts";
import { useCallPeople } from "../hooks/useCallPeople";
import { useCallSoundboard } from "../hooks/useCallSoundboard";
import { useChannel } from "../hooks/useChannels";
import { useConversations } from "../hooks/useConversations";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { usePermissions } from "../hooks/usePermissions";
import { useServers } from "../hooks/useServers";
import { useUserLookup } from "../hooks/useUsers";
import { activitySessions } from "../lib/activities";
import { makeAvatarStill } from "../lib/avatarStill";
import { callName, callSoundboard, callStatus, callTitle, canUseCallSoundboard, hasCall } from "../lib/callBar";
import { electronAPI, type LocalControlCommand, type LocalControlReport } from "../lib/electron";
import {
  ACCEPTED,
  AvatarStills,
  PacedLoads,
  callRoster,
  findListedSound,
  listedPeople,
  localControlState,
  refuse,
  refusePlaySound,
  sameRoster,
  soundList,
  speakingIds,
  switchTo,
  voiceChannelList,
  type CommandAnswer,
  type RosterPerson,
} from "../lib/localControl";
import { localControlLink } from "../lib/localControlLink";
import { getStillUrl } from "../lib/media";
import { normalizeVoiceInput, type InputMode } from "../lib/micPipeline";
import { openLatestUnread } from "../lib/shell";
import { channelStore } from "../lib/stores/channelStore";
import { soundboardStore } from "../lib/stores/soundboardStore";

type SoundboardPlayer = (typeof import("../lib/soundboardPlayer"))["soundboardPlayer"];

/**
 * The lists cover every server, where the app reads a server's channels and
 * sounds only when it shows them: two at a time, the first twenty straight
 * away and then one every two seconds, so an account in many servers never
 * spends the allowance the app's own requests share (lib/localControl).
 */
const LOADS = { atOnce: 2, burst: 20, everyMs: 2000 };

const noSubscription = () => () => {};
const noSound = () => null;

/** a count of a store's changes, for a memo to follow a store that has no snapshot of the whole */
function useChanges(subscribe: (listener: () => void) => () => void): number {
  const changes = useRef(0);
  const [follow] = useState(
    () => (listener: () => void) =>
      subscribe(() => {
        changes.current++;
        listener();
      }),
  );
  return useSyncExternalStore(follow, () => changes.current);
}

/**
 * The soundboard's player, once there has been a call. It brings the voice
 * engine with it, which the app loads with its first call and not before, so
 * it is asked for no sooner; outside a call there is nothing it could play.
 */
function useSoundboardPlayer(inCall: boolean): SoundboardPlayer | null {
  const [player, setPlayer] = useState<SoundboardPlayer | null>(null);
  useEffect(() => {
    if (!inCall || player) return;
    let current = true;
    void import("../lib/soundboardPlayer").then((module) => {
      if (current) setPlayer(module.soundboardPlayer);
    });
    return () => {
      current = false;
    };
  }, [inCall, player]);
  return player;
}

/** tell the desktop app, once, each time what is reported changes */
function useReport(kind: LocalControlReport, value: unknown) {
  const sent = useRef<{ value: unknown; text: string } | null>(null);
  useEffect(() => {
    if (sent.current?.value === value) return;
    const text = JSON.stringify(value);
    const changed = sent.current?.text !== text;
    sent.current = { value, text };
    if (changed) electronAPI.reportLocalControl(kind, value);
  });
}

/**
 * The same value while what it holds is the same: the people in the call
 * change with every word someone says, and who they are does not.
 */
function useSame<Value>(next: Value, same: (previous: Value, next: Value) => boolean): Value {
  const kept = useRef(next);
  if (kept.current !== next && !same(kept.current, next)) kept.current = next;
  return kept.current;
}

const NO_ROSTER: RosterPerson[] = [];

type Control = "mute" | "deafen" | "camera" | "stream" | "inputMode";

/**
 * Local control at work, while it is switched on (LocalControlBridge):
 *
 * - reports the state, the voice channels, the sounds and the people in the
 *   call the protocol gives (lib/localControl), each whenever it changes,
 *   whoever changed it: the call bar, a hotkey, another device, or a command
 *   from outside;
 * - makes each picture of someone in the call once (lib/avatarStill), and
 *   reports who is talking apart from them, so a word said never sends a
 *   picture again;
 * - loads what those lists need of servers that are not open, a little at a
 *   time, and keeps each server's sounds loaded through reconnects;
 * - runs the commands the desktop app hands it, already checked, and answers
 *   each with what the app would have let the person do just then.
 *
 * It does only what the app's own controls do, through the same functions,
 * and reports only what the protocol names: no message, no setting but the
 * input mode, and of the people in this user's own connected call only their
 * name, picture and its shape, whether they are this user, and whether they
 * are talking, by an id that is theirs for the call.
 */
export default function LocalControlRunner(): null {
  const call = useLivekit();
  const { preferences } = usePreferences();
  const currentUser = useCurrentUser();
  const servers = useServers();
  const conversations = useConversations();
  const connectedServerChannel = useChannel(call.connectedChannelId);
  const { hasChannelPermission } = usePermissions();
  const badge = useBadgeCounts();
  const clientHolds = useSyncExternalStore(localControlLink.subscribe, localControlLink.clientHolds);
  const activeHolds = useSyncExternalStore(localControlLink.subscribe, localControlLink.activeHolds);
  const channelChanges = useSyncExternalStore(channelStore.subscribe, channelStore.revision);
  const soundChanges = useChanges(soundboardStore.subscribe);
  const { people: callPeople } = useCallPeople();
  const { getUser } = useUserLookup();
  // kept loaded by the call's activity host (ActivityHost) for as long as there is a call
  const activity = useSyncExternalStore(activitySessions.subscribe, () =>
    activitySessions.get(call.connectedChannelId),
  );
  const signedIn = !!currentUser;

  // ---- the call, as the call bar has it (lib/callBar) ----

  const inCall = hasCall(call);
  const connected = inCall && call.isConnected;
  const channel = connectedServerChannel ?? conversations.find((item) => item.id === call.connectedChannelId);
  const heldSoundboard = useCallSoundboard(call.connectedChannelId, channel, hasChannelPermission);
  const soundboard = callSoundboard(channel, hasChannelPermission) ?? heldSoundboard;
  const name = callName(channel, currentUser?.id);
  const lastName = useRef<{ id: number; name: string } | null>(null);
  if (call.connectedChannelId != null && name) lastName.current = { id: call.connectedChannelId, name };
  const title = callTitle(
    name,
    lastName.current?.id === call.connectedChannelId ? lastName.current.name : null,
    call.roomName,
  );
  // a server voice channel has a soundboard, used or not, and that is its server; a private call has neither
  const callServerId = soundboard?.serverId ?? null;
  const inputMode = normalizeVoiceInput(call.audioSettings).inputMode;
  const player = useSoundboardPlayer(inCall);
  const playingSoundId = useSyncExternalStore(player?.subscribe ?? noSubscription, player?.playingSoundId ?? noSound);
  const status = callStatus(call.isConnected, call.connectionState);

  // ---- the people in the call, while it is connected ----

  // In the call the state reports as connected, and only to a desktop build that
  // takes them: an older one would drop them, and their pictures would be made
  // for nothing.
  const listsPeople =
    signedIn &&
    inCall &&
    call.connectedChannelId != null &&
    status === "connected" &&
    electronAPI.hasLocalControlPeople();
  const listed = useMemo(
    () => (listsPeople ? callRoster(callPeople, activity?.participantIds, getUser, getStillUrl) : NO_ROSTER),
    [listsPeople, callPeople, activity, getUser],
  );
  const roster = useSame(listed, sameRoster);
  const speaking = useMemo(() => speakingIds(roster, callPeople), [roster, callPeople]);

  const [stillsMade, stillMade] = useReducer((count: number) => count + 1, 0);
  const stills = useRef<AvatarStills | null>(null);
  useEffect(() => {
    const made = new AvatarStills({ make: makeAvatarStill, onChange: stillMade });
    stills.current = made;
    return () => {
      made.stop();
      stills.current = null;
    };
  }, []);
  // the pictures of whoever is in the call now are made, once each, and the rest forgotten
  useEffect(() => {
    stills.current?.keep(roster.flatMap(({ picture, shape }) => (picture ? [{ picture, shape }] : [])));
  }, [roster]);
  const people = useMemo(
    () => listedPeople(roster, (picture, shape) => stills.current?.get(picture, shape) ?? null),
    // `stillsMade` is what says a picture is ready
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roster, stillsMade],
  );

  // ---- what is reported ----

  const state = localControlState({
    signedIn,
    call:
      inCall && call.connectedChannelId != null
        ? {
            channelId: call.connectedChannelId,
            title,
            serverId: callServerId,
            serverName: servers.find((server) => server.id === callServerId)?.name ?? null,
            status,
          }
        : null,
    microphoneEnabled: call.isMicrophoneEnabled,
    deafened: call.isDeafened,
    screenSharing: call.isScreenSharing,
    cameraEnabled: call.isCameraEnabled,
    inputMode,
    activeHolds,
    clientHolds,
    soundboard,
    playingSoundId,
    unread: badge.unread,
    mentions: badge.mentions,
    speaking,
  });

  const alwaysShowNsfw = !!preferences.alwaysShowNsfwChannels;
  const channels = useMemo(
    () =>
      signedIn
        ? voiceChannelList(
            servers,
            channelStore.get,
            (item) => hasChannelPermission("connect", item.id),
            alwaysShowNsfw,
          )
        : [],
    // `channelChanges` is what says a server's channels changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signedIn, servers, channelChanges, hasChannelPermission, alwaysShowNsfw],
  );

  const sort = preferences.soundboardSort ?? "name";
  const sounds = useMemo(
    () => (signedIn ? soundList(servers, soundboardStore.get, sort) : []),
    // `soundChanges` is what says a server's sounds changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signedIn, servers, soundChanges, sort],
  );

  // The people go after the state: one naming someone new as talking has them
  // left out by the desktop app until the people with them in it have gone out.
  useReport("state", state);
  useReport("channels", channels);
  useReport("sounds", sounds);
  useReport("people", people);

  // ---- loading what the lists need ----

  const [retries, retry] = useReducer((count: number) => count + 1, 0);
  const loads = useRef<PacedLoads | null>(null);
  useEffect(() => {
    const paced = new PacedLoads({ ...LOADS, onRetry: retry });
    loads.current = paced;
    return () => {
      paced.stop();
      loads.current = null;
    };
  }, []);

  // Every server's channels are read once, and follow the socket from then on.
  // A server's sounds do too, and are marked stale when the socket comes back
  // (lib/stores/soundboardStore), since a change made meanwhile never arrived:
  // those are read again here, as the soundboard does when it is next opened.
  useEffect(() => {
    const paced = loads.current;
    if (!paced || !signedIn) return;
    for (const { id } of servers) {
      if (channelStore.needsLoad(id)) paced.want(`channels:${id}`, () => channelStore.load(id));
      const held = soundboardStore.get(id);
      if (soundboardStore.needsLoad(held) || (!!held?.error && !held.loading)) {
        paced.want(`sounds:${id}`, async () => {
          await soundboardStore.load(id);
          // the store keeps a failure as the entry's error; here it is a load to try again later
          if (soundboardStore.get(id)?.error) throw new Error("the sounds could not be loaded");
        });
      }
    }
  }, [signedIn, servers, channelChanges, soundChanges, retries]);

  // ---- commands ----

  // Each control is a toggle in the app, and what a command sees of the call is
  // as of the last render. A switch a command has just asked for is therefore
  // remembered until the app has caught up with it, so the same explicit value
  // sent twice in a row is done once, not undone by the second.
  const asked = useRef(new Map<Control, { value: unknown; done: boolean }>());
  const [caughtUp, catchUp] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    asked.current.forEach((entry, control) => {
      if (entry.done) asked.current.delete(control);
    });
  }, [caughtUp]);

  // the join a command started, to say so here if it fails: the app says it only in the channel's own view
  const joining = useRef<number | null>(null);
  useEffect(() => {
    if (joining.current === null) return;
    if (call.connectedChannelId === joining.current) joining.current = null;
    else if (call.errorChannelId === joining.current) {
      joining.current = null;
      toast.error(call.error || "Couldn't join the call");
    }
  }, [call.connectedChannelId, call.errorChannelId, call.error]);

  const seen = { call, signedIn, inCall, connected, soundboard, callServerId, inputMode, servers, channels, player };
  const latest = useRef(seen);
  latest.current = seen;

  const run = useRef((command: LocalControlCommand): CommandAnswer => {
    const now = latest.current;
    const standing = <Value,>(control: Control, shown: Value) =>
      asked.current.has(control) ? (asked.current.get(control)!.value as Value) : shown;
    const ask = (control: Control, value: unknown, finished: Promise<unknown> | void) => {
      const entry = { value, done: false };
      asked.current.set(control, entry);
      void Promise.resolve(finished)
        .catch(() => {})
        .then(() => {
          entry.done = true;
          catchUp();
        });
    };
    const notInCall = () => refuse("not_in_call", "Not connected to a call");

    if (!now.signedIn) return refuse("not_ready", "Nobody is signed in");
    switch (command.action) {
      case "joinChannel": {
        // only a channel that is listed: one this user may connect to, as the app itself would join on a click
        if (!now.channels.some((server) => server.channels.some((item) => item.id === command.channelId))) {
          return refuse("unknown_channel", "No such voice channel");
        }
        // joining takes a token and a connection and opens nothing: what is on screen stays.
        // Already in it or on the way there, this changes nothing
        if (now.call.connectedChannelId !== command.channelId) joining.current = command.channelId;
        void now.call.joinRTC(command.channelId);
        return ACCEPTED;
      }
      case "leaveCall":
        if (!now.inCall) return refuse("not_in_call", "There is no call to leave");
        now.call.leaveRTC();
        return ACCEPTED;
      case "setMute": {
        if (!now.connected) return notInCall();
        const muted = switchTo(command.value, standing("mute", !now.call.isMicrophoneEnabled));
        if (muted !== null) ask("mute", muted, now.call.toggleMicrophone());
        return ACCEPTED;
      }
      case "setDeafen": {
        if (!now.connected) return notInCall();
        const deafened = switchTo(command.value, standing("deafen", now.call.isDeafened));
        if (deafened !== null) ask("deafen", deafened, now.call.toggleDeafen());
        return ACCEPTED;
      }
      case "setCamera": {
        if (!now.connected) return notInCall();
        const camera = switchTo(command.value, standing("camera", now.call.isCameraEnabled));
        // a camera that cannot start says why in the app, as from the call bar's button
        if (camera !== null) ask("camera", camera, now.call.toggleCamera());
        return ACCEPTED;
      }
      case "setStream": {
        if (!now.connected) return notInCall();
        const streaming = switchTo(command.value, standing("stream", now.call.isScreenSharing));
        if (streaming === true) {
          // as the Start stream hotkey: what to share, and how, is chosen in the app's own window
          electronAPI.focusWindow();
          ask(
            "stream",
            true,
            now.call
              .startScreenShare()
              .catch((error) =>
                toast.error(error instanceof Error ? error.message : "Could not start screen sharing."),
              ),
          );
        } else if (streaming === false) {
          ask("stream", false, now.call.stopScreenShare());
        }
        return ACCEPTED;
      }
      case "setInputMode": {
        const mode = standing<InputMode>("inputMode", now.inputMode);
        const wanted =
          command.value === "toggle" ? (mode === "pushToTalk" ? "voiceActivity" : "pushToTalk") : command.value;
        if (wanted !== mode) {
          now.call.updateAudioSettings({ inputMode: wanted });
          ask("inputMode", wanted);
        }
        return ACCEPTED;
      }
      case "playSound": {
        // by its server and its id together, from that server's own list as the soundboard would play it
        const sound = findListedSound(now.servers, soundboardStore.get, command.serverId, command.soundId);
        const refusal = refusePlaySound(
          {
            connected: now.connected,
            serverId: now.callServerId,
            soundboardUsable: canUseCallSoundboard(now.soundboard, now.call.isConnected),
          },
          { serverId: command.serverId, listed: sound !== null },
        );
        if (refusal) return refusal;
        // what the soundboard's own buttons wait for: the call handed to the player
        if (!now.player?.isAttached()) return refuse("failed", "The call's soundboard is not ready yet");
        void now.player
          .play(sound!)
          .catch((error) => toast.error(toApiErrorResponse(error).message || "That sound could not be played."));
        return ACCEPTED;
      }
      case "stopSound":
        now.player?.stop();
        return ACCEPTED;
      case "openNotifications":
        // The window comes forward from wherever it is, the tray included, and the newest unread conversation
        // opens as the navigation dock's button would open it (lib/latestUnread). Only opening it reads it.
        // Answered once that is asked for, without waiting for it to open
        electronAPI.focusWindow();
        openLatestUnread();
        return ACCEPTED;
      default:
        return refuse("failed", "This version of the app cannot do that");
    }
  }).current;

  useEffect(
    () =>
      electronAPI.onLocalControlCommand((requestId, command) => {
        let answer: CommandAnswer;
        try {
          answer = run(command);
        } catch (error) {
          console.error("[local control] a command failed:", error);
          answer = refuse("failed", "The app could not do that");
        }
        electronAPI.answerLocalControl(requestId, answer);
      }),
    [run],
  );

  return null;
}
