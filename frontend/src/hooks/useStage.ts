import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTracks, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { Track, type RemoteTrackPublication } from "livekit-client";
import type { IActivitySession } from "@refract-chat/sdk";

import { useCurrentUser } from "./useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { ShellContext } from "../components/shell/ShellContext";
import { activitySessions } from "../lib/activities";
import {
  localStreamPictureInPicture,
  STOP_FLOATING_STREAM_EVENT,
  streamPictureInPicture,
  watchedStream,
  type WatchedStream,
} from "../lib/floatingPlayer";
import type { CallPerson } from "./useCallPeople";
import { useActivitySession } from "./useActivitySession";
import { callContentFocus } from "../lib/callContentFocus";
import { popOuts, type PopOut } from "../lib/popOut";

/** the people whose screen share is in a pop-out window of this call, which receives it whatever the stage shows */
const poppedOutSharers = (entries: readonly PopOut[], channelId: number | null) =>
  new Set(
    entries.flatMap((entry) =>
      entry.target.kind === "screen" && entry.target.channelId === channelId ? [entry.target.identity] : [],
    ),
  );

/** what the stage shows a tile for: the call's activity, each screen being shared, and a camera asked for */
export type StageItem =
  | { kind: "activity"; id: "activity"; session: IActivitySession; joined: boolean }
  | {
      kind: "screen";
      /** the share's track sid; sharing again is a new share */
      id: string;
      person: CallPerson;
      video: TrackReferenceOrPlaceholder;
      /** its sound, if it has any, subscribed or not */
      audio?: TrackReferenceOrPlaceholder;
    }
  | { kind: "camera"; id: `camera:${string}`; person: CallPerson; video: TrackReferenceOrPlaceholder };

export type ScreenItem = Extract<StageItem, { kind: "screen" }>;
export type CameraItem = Extract<StageItem, { kind: "camera" }>;

const isRemoteScreen = (item: StageItem): item is ScreenItem => item.kind === "screen" && !item.person.isLocal;

/**
 * The call's media: a tile for its activity and each screen share, and the
 * cameras this viewer has not hidden, by participant sid. A camera stays with
 * its person unless the viewer asks to see it large.
 */
export function useCallMedia(people: CallPerson[], channelId: number | null) {
  const { hiddenWebcams } = useLivekit();
  const currentUser = useCurrentUser();
  const session = useActivitySession(channelId);
  // a share the viewer is not watching still needs a tile, to watch it from
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: false },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
      { source: Track.Source.ScreenShareAudio, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );

  return useMemo(() => {
    const bySid = new Map(people.map((person) => [person.sid, person]));
    const enabled = (source: Track.Source) =>
      tracks.filter((track) => track.source === source && track.publication?.isEnabled);
    const screenAudio = enabled(Track.Source.ScreenShareAudio);
    const items: StageItem[] = [];
    if (session && currentUser) {
      items.push({
        kind: "activity",
        id: "activity",
        session,
        joined: session.participantIds.includes(currentUser.id),
      });
    }
    for (const video of enabled(Track.Source.ScreenShare)) {
      const person = bySid.get(video.participant.sid);
      if (!person) continue;
      const audio = screenAudio.find((track) => track.participant.sid === person.sid);
      items.push({ kind: "screen", id: video.publication!.trackSid, person, video, audio });
    }
    // a camera still arriving has nothing to draw yet, so its person shows their profile
    const cameras = new Map(
      enabled(Track.Source.Camera)
        .filter((track) => {
          const person = bySid.get(track.participant.sid);
          return track.publication?.track && !(person?.userId != null && hiddenWebcams[person.userId]);
        })
        .map((track) => [track.participant.sid, track] as const),
    );
    return { people, items, cameras, screenTracks: enabled(Track.Source.ScreenShare), screenAudio };
  }, [tracks, people, session, currentUser, hiddenWebcams]);
}

/**
 * What the viewer has chosen to see on the stage.
 *
 * Every screen share has a tile, but only the first is received without being
 * asked for: the others wait as cards until picked, so a stream nobody is
 * looking at costs no bandwidth. One the viewer stops watching stays stopped
 * until they pick it again. Picking any of them - a share, the activity, or a
 * camera from among the people - shows it alone, the rest waiting among the
 * people, until the viewer asks for them all alike.
 *
 * The stage also owns the floating player's stream: the share it shows large
 * follows the viewer around the app when they leave the call's page.
 */
export function useStageView(media: ReturnType<typeof useCallMedia>) {
  const { screenTracks, screenAudio } = media;
  // the cameras the viewer asked to see large, by participant sid
  const [enlarged, setEnlarged] = useState<string[]>([]);
  const items = useMemo(() => {
    const cameras = media.people.flatMap((person): StageItem[] => {
      const video = media.cameras.get(person.sid);
      return video && enlarged.includes(person.sid)
        ? [{ kind: "camera", id: `camera:${person.sid}`, person, video }]
        : [];
    });
    return [...media.items, ...cameras];
  }, [media.items, media.people, media.cameras, enlarged]);
  const { connectedChannelId, requestedStream, clearRequestedStream } = useLivekit();
  const contentRequest = useSyncExternalStore(callContentFocus.subscribe, callContentFocus.get);
  const shell = useContext(ShellContext);
  const primaryChannelId = shell?.primaryChannelId;
  const isPrimaryPane = shell?.isPrimaryPane !== false;
  // If both panes show this call, only the left controls shared track subscriptions.
  const ownsCallMedia = isPrimaryPane || primaryChannelId !== connectedChannelId;
  const screens = items.filter(isRemoteScreen);
  // back from the floating player, its stream is the one shown
  const [chosen, setChosen] = useState<string[]>(() => {
    const previous = watchedStream.get();
    const returning = screens.find(
      (item) =>
        previous?.channelId === connectedChannelId &&
        previous.trackSid === item.id &&
        (item.video.publication as RemoteTrackPublication).isDesired,
    );
    return returning ? [returning.id] : [];
  });
  const [stopped, setStopped] = useState<ReadonlySet<string>>(() => new Set());
  const [focusId, setFocusId] = useState<string | null>(() => chosen[0] ?? null);
  const [tiled, setTiled] = useState(false);
  const [orbit, setOrbit] = useState(false);

  // The first share is watched until the viewer picks one or stops one; picked
  // and stopped are kept per share, so a share that ends takes its choice with it.
  const picked = chosen.filter((id) => screens.some((item) => item.id === id));
  const first = !picked.length && !screens.some((item) => stopped.has(item.id)) ? screens[0]?.id : undefined;
  const watched = new Set(orbit ? [] : first ? [first] : picked);
  const isLive = (item: StageItem) =>
    item.kind === "activity" ? item.joined : item.kind === "camera" || item.person.isLocal || watched.has(item.id);
  const focused =
    orbit || tiled || items.length < 2
      ? undefined
      : (items.find((item) => item.id === focusId) ??
        items.find((item) => item.kind === "activity" && item.joined) ??
        items.find((item) => isRemoteScreen(item) && watched.has(item.id)) ??
        items.find(isLive) ??
        items[0]);

  /** show a tile large, receiving its share if it was waiting */
  const show = (id: string) => {
    if (!isPrimaryPane && connectedChannelId != null) {
      const item = items.find((item) => item.id === id);
      if (item?.kind === "activity")
        callContentFocus.request(connectedChannelId, { kind: "activity", sessionId: item.session.id });
      else if (item) callContentFocus.request(connectedChannelId, { kind: item.kind, identity: item.person.identity });
      return;
    }
    const pending = callContentFocus.get();
    if (pending?.channelId === connectedChannelId) callContentFocus.clear(pending.requestId);
    if (orbit) {
      // Only the share explicitly reopened should resume after a trip to the orbit.
      setStopped(new Set(screens.filter((item) => item.id !== id).map((item) => item.id)));
    }
    if (screens.some((item) => item.id === id)) {
      setChosen(orbit ? [id] : [...new Set([...picked, ...(first ? [first] : []), id])]);
      setStopped((current) => new Set([...current].filter((stoppedId) => stoppedId !== id)));
    }
    setOrbit(false);
    setFocusId(id);
    setTiled(false);
  };
  const showCamera = (sid: string) => {
    if (!isPrimaryPane && connectedChannelId != null) {
      const person = media.people.find((person) => person.sid === sid);
      if (person) callContentFocus.request(connectedChannelId, { kind: "camera", identity: person.identity });
      return;
    }
    setEnlarged((current) => (current.includes(sid) ? current : [...current, sid]));
    show(`camera:${sid}`);
  };
  // back among the people
  const shrinkCamera = (sid: string) => setEnlarged((current) => current.filter((enlargedSid) => enlargedSid !== sid));
  const stopWatching = (id: string) => {
    setChosen((current) => current.filter((chosenId) => chosenId !== id));
    setStopped((current) => new Set([...current, id]));
  };
  // watching one share alone stops the others, so they stop costing bandwidth
  const watchOnly = (id: string) => {
    if (!isPrimaryPane) {
      show(id);
      return;
    }
    setOrbit(false);
    setChosen([id]);
    setStopped(new Set(screens.map((item) => item.id).filter((screenId) => screenId !== id)));
    setFocusId(id);
    setTiled(false);
  };
  const showOrbit = () => {
    const pending = callContentFocus.get();
    if (isPrimaryPane && pending?.channelId === connectedChannelId) callContentFocus.clear(pending.requestId);
    setOrbit(true);
    setChosen([]);
    setStopped(new Set(screens.map((item) => item.id)));
    setEnlarged([]);
    setFocusId(null);
    // Returning to the people also closes any preview placed over this call.
    if (ownsCallMedia)
      for (const store of [streamPictureInPicture, localStreamPictureInPicture]) {
        if (store.get()?.channelId === connectedChannelId) store.set(null);
      }
  };

  useEffect(() => {
    if (
      !contentRequest ||
      contentRequest.channelId !== connectedChannelId ||
      callContentFocus.get()?.requestId !== contentRequest.requestId
    )
      return;
    if (contentRequest.kind === "activity") {
      const session = activitySessions.get(contentRequest.channelId);
      if (!session || session.id !== contentRequest.sessionId) {
        callContentFocus.clear(contentRequest.requestId);
        return;
      }
    }
    // The right pane may show this same call; only the left consumes a media request.
    if (!isPrimaryPane || (primaryChannelId !== undefined && primaryChannelId !== connectedChannelId)) return;
    if (contentRequest.kind === "activity") {
      const activity = items.find(
        (item) => item.kind === "activity" && item.session.id === contentRequest.sessionId && item.joined,
      );
      if (!activity) return;
      if (requestedStream?.channelId === connectedChannelId) clearRequestedStream(requestedStream.requestId);
      show(activity.id);
    } else if (contentRequest.kind === "camera") {
      const person = media.people.find((person) => person.identity === contentRequest.identity);
      if (!person || !media.cameras.has(person.sid)) return;
      if (requestedStream?.channelId === connectedChannelId) clearRequestedStream(requestedStream.requestId);
      showCamera(person.sid);
    } else {
      const screen = items.find(
        (item): item is ScreenItem => item.kind === "screen" && item.person.identity === contentRequest.identity,
      );
      if (!screen) return;
      if (requestedStream?.channelId === connectedChannelId) clearRequestedStream(requestedStream.requestId);
      (screen.person.isLocal ? localStreamPictureInPicture : streamPictureInPicture).set(null);
      show(screen.id);
    }
  }, [
    contentRequest,
    connectedChannelId,
    primaryChannelId,
    isPrimaryPane,
    items,
    media.people,
    media.cameras,
    requestedStream,
    clearRequestedStream,
  ]);

  // asked for by name - a profile's "join stream" - so it is the one shown
  useEffect(() => {
    if (
      !isPrimaryPane ||
      (primaryChannelId !== undefined && primaryChannelId !== connectedChannelId) ||
      contentRequest ||
      !requestedStream ||
      requestedStream.channelId !== connectedChannelId
    )
      return;
    const target = items.find(
      (item): item is ScreenItem => item.kind === "screen" && item.person.identity === requestedStream.identity,
    );
    if (!target) return;
    (target.person.isLocal ? localStreamPictureInPicture : streamPictureInPicture).set(null);
    show(target.id);
    clearRequestedStream(requestedStream.requestId);
  }, [
    contentRequest,
    requestedStream,
    connectedChannelId,
    primaryChannelId,
    isPrimaryPane,
    items,
    clearRequestedStream,
  ]);

  // RoomAudioRenderer plays a share's sound, so a share's video and audio are
  // received only while it is watched, here or in a pop-out window: a card
  // left waiting plays nothing. (watchedKey stands in for the set, which is
  // new every render, and poppedKey for the pop-outs'.)
  const watchedKey = [...watched].join();
  const popped = useSyncExternalStore(popOuts.subscribe, popOuts.list);
  const poppedKey = [...poppedOutSharers(popped, connectedChannelId)].join();
  useEffect(() => {
    if (!ownsCallMedia) return;
    const identities = new Set(screens.filter((item) => watched.has(item.id)).map((item) => item.person.identity));
    for (const identity of poppedOutSharers(popOuts.list(), connectedChannelId)) identities.add(identity);
    for (const track of [...screenTracks, ...screenAudio]) {
      if (track.participant.isLocal) continue;
      const publication = track.publication as RemoteTrackPublication | undefined;
      const desired = identities.has(track.participant.identity);
      if (publication && publication.isDesired !== desired) publication.setSubscribed(desired);
    }
  }, [screenTracks, screenAudio, watchedKey, poppedKey, ownsCallMedia]);

  // One remote share follows the viewer around the app: the one shown large,
  // or the last one that was. Showing your own keeps the last remote one.
  const lastRemote = useRef<string | null>(null);
  const activeId = focused?.id ?? focusId;
  useEffect(() => {
    if (!ownsCallMedia) return;
    const remote = screens.filter((item) => watched.has(item.id));
    const active = remote.find((item) => item.id === activeId);
    if (active) lastRemote.current = active.id;
    const primary = active ?? remote.find((item) => item.id === lastRemote.current) ?? remote[0];
    watchedStream.set(
      primary && connectedChannelId != null
        ? { identity: primary.person.identity, channelId: connectedChannelId, trackSid: primary.id }
        : null,
    );
  }, [items, watchedKey, activeId, connectedChannelId, ownsCallMedia]);

  // closing the floating player stops watching its stream here too
  useEffect(() => {
    if (!ownsCallMedia) return;
    const stopFloating = (event: Event) => {
      const stream = (event as CustomEvent<WatchedStream>).detail;
      if (stream?.channelId === connectedChannelId) stopWatching(stream.trackSid);
    };
    window.addEventListener(STOP_FLOATING_STREAM_EVENT, stopFloating);
    return () => window.removeEventListener(STOP_FLOATING_STREAM_EVENT, stopFloating);
  }, [connectedChannelId, ownsCallMedia]);

  // Leaving the stage hands one stream to the floating player, not the sound
  // of every share that was being watched.
  const latest = useRef({ screenTracks, screenAudio, connectedChannelId, ownsCallMedia });
  latest.current = { screenTracks, screenAudio, connectedChannelId, ownsCallMedia };
  useEffect(
    () => () => {
      const { screenTracks, screenAudio, connectedChannelId, ownsCallMedia } = latest.current;
      if (!ownsCallMedia) return;
      // the one the floating player will show: one put in picture in picture, else the one watched
      const pip = streamPictureInPicture.get();
      const floating = pip?.channelId === connectedChannelId ? pip : watchedStream.get();
      const continuing = screenTracks.find(
        (track) =>
          floating?.channelId === connectedChannelId &&
          floating.trackSid === track.publication?.trackSid &&
          (track.publication as RemoteTrackPublication).isDesired,
      );
      // and a share in a pop-out window carries on there
      const poppedOut = poppedOutSharers(popOuts.list(), connectedChannelId);
      for (const track of [...screenTracks, ...screenAudio]) {
        if (
          track.participant.isLocal ||
          track.participant.identity === continuing?.participant.identity ||
          poppedOut.has(track.participant.identity)
        )
          continue;
        const publication = track.publication as RemoteTrackPublication | undefined;
        if (publication?.isDesired) publication.setSubscribed(false);
      }
    },
    [],
  );

  return {
    items,
    ownsCallMedia,
    watched,
    focused,
    tiled,
    orbit,
    showOrbit,
    show,
    showCamera,
    shrinkCamera,
    stopWatching,
    watchOnly,
    setTiled,
  };
}
