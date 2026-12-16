import { storage } from "./storage";

export type OAuthPopupOutcome =
  | { status: "authorized"; provider: string; code: string; state: string }
  | { status: "failed"; message: string }
  | { status: "closed" }
  | { status: "cancelled" }
  | { status: "blocked" };

/**
 * Sends the person to a provider in a popup and waits for the callback page to hand back the
 * authorisation code. Only that popup, posting from this app's own origin, is listened to.
 * What the code is used for (a sign-in, or linking a provider) is the caller's decision.
 * `cancel` settles the wait as cancelled and detaches the listener.
 */
export function openOAuthPopup({
  authUrl,
  provider,
  callbackOrigin,
}: {
  authUrl: string;
  provider: string;
  callbackOrigin: string;
}): { outcome: Promise<OAuthPopupOutcome>; cancel: () => void } {
  let settle!: (outcome: OAuthPopupOutcome) => void;
  const outcome = new Promise<OAuthPopupOutcome>((resolve) => {
    settle = resolve;
  });

  const popup = window.open(authUrl, `refract_oauth_${provider}`, "width=500,height=700,popup");
  if (!popup) {
    settle({ status: "blocked" });
    return { outcome, cancel: () => {} };
  }

  let closedCheck: ReturnType<typeof setInterval> | undefined;
  const finish = (result: OAuthPopupOutcome) => {
    clearInterval(closedCheck);
    window.removeEventListener("message", onMessage);
    settle(result);
  };

  // a window closed before it finished is a cancelled attempt
  closedCheck = setInterval(() => {
    if (popup.closed) finish({ status: "closed" });
  }, 500);

  function onMessage(event: MessageEvent) {
    if (event.source !== popup || event.origin !== callbackOrigin) return;

    if (event.data?.type === "oauth_success") {
      // the callback page stores the code for this window; the popup closes itself, but make sure
      popup?.close();
      const authCode = storage.get("oauthCode");
      const authState = storage.get("oauthState");
      const authProvider = storage.get("oauthProvider");
      if (!authProvider || !authCode || !authState) {
        finish({ status: "failed", message: "Missing OAuth data from popup. Please try again." });
        return;
      }
      finish({ status: "authorized", provider: authProvider, code: authCode, state: authState });
      return;
    }

    if (event.data?.type === "oauth_error") {
      const { error, message } = event.data.data ?? {};
      finish({ status: "failed", message: message || `${provider} login failed: ${error}` });
    }
  }

  window.addEventListener("message", onMessage);
  return { outcome, cancel: () => finish({ status: "cancelled" }) };
}
