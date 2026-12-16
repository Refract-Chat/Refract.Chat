import { RoomEvent, Track, type RemoteTrackPublication, type Room } from "livekit-client";

/** How long after someone's audio track arrives its decryptor is given to take hold, before their audio is let through. */
export const DECRYPTOR_SETTLE_MS = 250;

/**
 * Keep other people's encrypted audio at the voice server until this phone
 * can decrypt it.
 *
 * In an encrypted call, LiveKit's React Native client gives each incoming
 * track its decryptor only once the app has been told the track arrived. The
 * phone starts playing a track as soon as its first packets do, which is
 * earlier: until the decryptor is attached, what plays is the encrypted sound
 * itself, a burst of noise at the start of every voice. Joining a call with
 * people in it, that is the first thing heard. (A browser attaches decryption
 * to the track before anything of it can play, so the web app never had this.)
 *
 * So each audio track is paused at the server the moment it is known of,
 * before any of it is sent here, and resumed once its decryptor has had a
 * moment to take hold. The same pause deafen uses, so whoever is deafened
 * stays unheard when the hold ends.
 *
 * `sweep` holds everyone already in the call: their tracks are known from
 * the moment the server answers, which no "published" event announces.
 *
 * A join may not subscribe until the backend has checked it
 * (website/src/docs/internals/voice-authorization.md), and LiveKit discards a pause asked
 * for before then: granting subscription clears every setting for a track not
 * yet subscribed (its subscription manager's ReconcileAll), so each track
 * would arrive playing, encrypted, at the moment the join chime sounds. The
 * pause is therefore asked for again once subscribing is allowed, and again
 * as each held track arrives, which this phone hears before it answers the
 * offer that lets the server send it.
 */
export function holdEncryptedAudio(
  room: Pick<Room, "on" | "off" | "remoteParticipants" | "localParticipant">,
  isDeafened: () => boolean,
  settleMs = DECRYPTOR_SETTLE_MS,
): { sweep: () => void; stop: () => void } {
  const held = new Set<RemoteTrackPublication>();
  const releasing = new Map<RemoteTrackPublication, ReturnType<typeof setTimeout>>();

  const hold = (publication: RemoteTrackPublication) => {
    // one already playing has its decryptor, and pausing it would only cut someone off
    if (publication.kind !== Track.Kind.Audio || held.has(publication) || publication.track) return;
    held.add(publication);
    publication.setEnabled(false);
  };
  const release = (publication: RemoteTrackPublication) => {
    if (!held.has(publication) || releasing.has(publication)) return;
    releasing.set(
      publication,
      setTimeout(() => {
        releasing.delete(publication);
        held.delete(publication);
        publication.setEnabled(!isDeafened());
      }, settleMs),
    );
  };
  const forget = (publication: RemoteTrackPublication) => {
    clearTimeout(releasing.get(publication));
    releasing.delete(publication);
    held.delete(publication);
  };
  // setEnabled(false) again would be ignored, as the publication already asks for it
  const askAgain = (publication: RemoteTrackPublication) => {
    if (held.has(publication) && !releasing.has(publication)) publication.emitTrackUpdate();
  };
  const sweep = () =>
    room.remoteParticipants.forEach((participant) =>
      participant.trackPublications.forEach((publication) => hold(publication as RemoteTrackPublication)),
    );
  const permissionsChanged = (
    previous: { canSubscribe?: boolean } | undefined,
    participant: { permissions?: { canSubscribe?: boolean } },
  ) => {
    if (participant !== room.localParticipant || previous?.canSubscribe === true) return;
    if (participant.permissions?.canSubscribe !== true) return;
    held.forEach(askAgain);
    sweep();
  };
  const subscribed = (_track: unknown, publication: RemoteTrackPublication) => {
    askAgain(publication);
    release(publication);
  };
  const unsubscribed = (_track: unknown, publication: RemoteTrackPublication) => forget(publication);

  room.on(RoomEvent.SignalConnected, sweep);
  room.on(RoomEvent.ParticipantPermissionsChanged, permissionsChanged);
  room.on(RoomEvent.TrackPublished, hold);
  room.on(RoomEvent.TrackSubscribed, subscribed);
  room.on(RoomEvent.TrackUnsubscribed, unsubscribed);
  room.on(RoomEvent.TrackUnpublished, forget);

  return {
    sweep,
    stop: () => {
      room.off(RoomEvent.SignalConnected, sweep);
      room.off(RoomEvent.ParticipantPermissionsChanged, permissionsChanged);
      room.off(RoomEvent.TrackPublished, hold);
      room.off(RoomEvent.TrackSubscribed, subscribed);
      room.off(RoomEvent.TrackUnsubscribed, unsubscribed);
      room.off(RoomEvent.TrackUnpublished, forget);
      releasing.forEach((timer) => clearTimeout(timer));
      releasing.clear();
      held.clear();
    },
  };
}
