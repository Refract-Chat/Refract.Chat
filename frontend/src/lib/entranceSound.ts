/**
 * Entrance sounds: a server soundboard sound of your choosing, played into the
 * call for everyone when you join one of that server's voice channels. Kept in
 * preferences as sound id by server id (IClientPreferences.entranceSounds).
 */

/**
 * How long after joining a call its entrance sound may still play, while the
 * call's server and sounds are worked out. Choosing a sound later in the call
 * waits for the next join rather than playing it to everyone there and then.
 */
export const ENTRANCE_WINDOW_MS = 10_000;

export { entranceSoundFor } from "@refract-chat/sdk";

/** the choices with this server's set to a sound, or taken out for null */
export function withEntranceSound(
  sounds: Record<string, number> | undefined,
  serverId: number,
  soundId: number | null,
): Record<string, number> {
  const next = { ...sounds };
  if (soundId === null) delete next[String(serverId)];
  else next[String(serverId)] = soundId;
  return next;
}
