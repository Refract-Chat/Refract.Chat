/** The LiveKit surface needed here, without importing its browser/native runtime. */
interface VoiceAuthorizationRoom {
  localParticipant: { permissions?: { canSubscribe?: boolean } };
  on(event: "participantPermissionsChanged" | "disconnected", listener: () => void): unknown;
  off(event: "participantPermissionsChanged" | "disconnected", listener: () => void): unknown;
}

/** Entry tokens grant no media access until the backend authorizes this connection. */
export function waitForVoiceAuthorization(
  room: VoiceAuthorizationRoom,
  signal: AbortSignal,
  timeoutMs = 20_000,
): Promise<void> {
  const cancelled = () => Object.assign(new Error("Voice connection cancelled"), { name: "AbortError" });
  if (signal.aborted) return Promise.reject(cancelled());
  if (room.localParticipant.permissions?.canSubscribe === true) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      room.off("participantPermissionsChanged", check);
      room.off("disconnected", disconnected);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const check = () => {
      if (room.localParticipant.permissions?.canSubscribe === true) finish();
    };
    const abort = () => finish(cancelled());
    const disconnected = () =>
      finish(new Error("Voice access could not be confirmed. Rejoin the channel to try again."));
    const timer = setTimeout(
      () => finish(new Error("The server could not confirm your voice access. Rejoin the channel to try again.")),
      timeoutMs,
    );
    room.on("participantPermissionsChanged", check);
    room.on("disconnected", disconnected);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    else check();
  });
}
