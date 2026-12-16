import type { Room } from "livekit-client";

const empty: ReadonlySet<string> = new Set();

/** Who in a room is playing a clip, per room, for as long as each clip lasts here. */
function playbackActivity() {
  const rooms = new WeakMap<Room, { clips: Map<symbol, string>; identities: ReadonlySet<string> }>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    start(room: Room, identity: string): () => void {
      let state = rooms.get(room);
      if (!state) {
        state = { clips: new Map(), identities: empty };
        rooms.set(room, state);
      }
      const clip = Symbol();
      state.clips.set(clip, identity);
      state.identities = new Set(state.clips.values());
      notify();
      return () => {
        if (!state.clips.delete(clip)) return;
        state.identities = new Set(state.clips.values());
        notify();
      };
    },

    playingIn: (room: Room | undefined): ReadonlySet<string> => (room && rooms.get(room)?.identities) || empty,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Playback activity stays local to the room and lasts only as long as the decoded intro clip. */
export const entranceSoundActivity = playbackActivity();

/**
 * Soundboard clips a phone sends as sound IDs, played here from the server's
 * soundboard. A desktop's clips are an audio track of their own, which shows
 * itself; these have nothing else to show that someone is playing one.
 */
export const soundboardClipActivity = playbackActivity();
