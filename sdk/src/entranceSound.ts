/** The sound chosen for a server, if any. Anything but a sound ID plays nothing. */
export function entranceSoundFor(sounds: Record<string, number> | undefined, serverId: number): number | null {
  const soundId = sounds?.[String(serverId)];
  return typeof soundId === "number" && Number.isSafeInteger(soundId) && soundId > 0 ? soundId : null;
}
