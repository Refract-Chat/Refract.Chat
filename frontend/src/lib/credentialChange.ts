import type { ICredentialChangeResponse } from "@refract-chat/sdk";
import { toast } from "sonner";

let afterSignOut: Array<() => void> = [];
// counts toaster mounts, so a queued toast can tell whether signing out replaced the toaster
let toasterGeneration = 0;
// long enough for the signed-out tree to mount; only matters when no tree replaces the toaster
const SIGN_OUT_SETTLE_MS = 500;

/**
 * Signing out replaces the account's whole tree, toaster included, so a toast raised on the way
 * out would vanish with it. Queued here, it waits for the signed-out tree's toaster instead.
 * Queue before signing out.
 */
export function toastAfterSignOut(show: () => void): void {
  afterSignOut.push(show);
  // when nothing replaced the toaster (no account tree to swap), the one still mounted shows it
  const generation = toasterGeneration;
  setTimeout(() => {
    if (generation === toasterGeneration) flushToastsAfterSignOut();
  }, SIGN_OUT_SETTLE_MS);
}

function flushToastsAfterSignOut(): void {
  const queued = afterSignOut;
  afterSignOut = [];
  queued.forEach((show) => show());
}

/** The toaster calls this once mounted, so queued toasts reach the tree that replaced the old one. */
export function toasterMounted(): void {
  toasterGeneration++;
  flushToastsAfterSignOut();
}

/** Credential changes stay successful when a persisted voice removal must retry. */
export function showCredentialChangeWarning(response: ICredentialChangeResponse): void {
  if (!response.voiceDisconnectPending) return;
  toast.warning(
    response.warning ||
      "Your credentials changed, but the voice service has not confirmed disconnection. The server will retry automatically.",
    { duration: 15_000 },
  );
}
