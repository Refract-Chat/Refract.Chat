/**
 * Why a microphone could not be opened, in words for the person in the call.
 *
 * `joining` is the microphone a call starts with: it failed while connecting,
 * and the call went on without it, so the message says they are in it muted.
 * Otherwise it is an unmute that did nothing, which would show no reason at all.
 */
export function microphoneFailureMessage(error: unknown, joining = false): string {
  const reason = error instanceof Error ? error.name : "";
  if (reason === "NotAllowedError")
    return joining ? "Microphone access isn't allowed, so you joined muted" : "Allow microphone access to unmute";
  if (reason === "NotFoundError" || reason === "OverconstrainedError")
    return joining ? "No microphone was found, so you joined muted" : "No microphone was found";
  if (reason === "NotReadableError")
    return joining
      ? "Your microphone is in use by another app, so you joined muted"
      : "Your microphone is in use by another app";
  return joining
    ? "Your microphone couldn't be turned on, so you joined muted"
    : "Your microphone couldn't be turned on";
}
