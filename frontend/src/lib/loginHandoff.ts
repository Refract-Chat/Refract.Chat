import { api } from "@refract-chat/sdk";
import type { IAuthResponse, IHandoffPendingResponse } from "@refract-chat/sdk";

import { authSession } from "./authSession.ts";

/** how often the waiting window asks the server; the server allows about 30 checks a minute */
export const LOGIN_HANDOFF_POLL_MS = 2500;
/** the server keeps the sign-in state for five minutes, so waiting longer cannot succeed */
export const LOGIN_HANDOFF_TIMEOUT_MS = 5 * 60 * 1000;

export type HandoffOutcome<T> =
  | { status: "completed"; result: T }
  | { status: "failed"; message: string }
  | { status: "timed-out" }
  | { status: "cancelled" };

export type LoginHandoffOutcome =
  | { status: "signed-in"; response: IAuthResponse }
  | { status: "failed"; message: string }
  | { status: "timed-out" }
  | { status: "cancelled" };

interface HandoffOptions {
  pollMs?: number;
  timeoutMs?: number;
}

interface LoginHandoffOptions extends HandoffOptions {
  // replaceable so the wait can be tested without a server
  poll?: (verifier: string) => Promise<IAuthResponse | IHandoffPendingResponse>;
}

/**
 * Waits for the system browser to finish an action started with this verifier's challenge
 * (a sign-in, or linking a provider). `outcome` settles once; `cancel` settles it as cancelled
 * and stops the checks. `poll` answers pending until the browser has finished.
 */
export function awaitHandoff<T extends object>(
  verifier: string,
  poll: (verifier: string) => Promise<T | IHandoffPendingResponse>,
  options: HandoffOptions = {},
): { outcome: Promise<HandoffOutcome<T>>; cancel: () => void } {
  const pollMs = options.pollMs ?? LOGIN_HANDOFF_POLL_MS;
  const timeoutMs = options.timeoutMs ?? LOGIN_HANDOFF_TIMEOUT_MS;
  let settled = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let settle!: (outcome: HandoffOutcome<T>) => void;

  const finish = (outcome: HandoffOutcome<T>) => {
    if (settled) return;
    settled = true;
    clearTimeout(pollTimer);
    clearTimeout(deadlineTimer);
    settle(outcome);
  };

  const check = async () => {
    try {
      const answer = await poll(verifier);
      if (settled) return;
      // a pending answer carries nothing yet; anything else is the finished result
      if ("pending" in answer) {
        pollTimer = setTimeout(check, pollMs);
        return;
      }
      finish({ status: "completed", result: answer });
    } catch (error: any) {
      finish({ status: "failed", message: error?.message || "Sign-in failed" });
    }
  };

  const outcome = new Promise<HandoffOutcome<T>>((resolve) => {
    settle = resolve;
  });
  // A stalled request or a polling interval past the deadline must not keep
  // the waiting window alive after the server's sign-in state has expired.
  deadlineTimer = setTimeout(() => finish({ status: "timed-out" }), timeoutMs);
  void check();

  return { outcome, cancel: () => finish({ status: "cancelled" }) };
}

/**
 * Waits for the system browser to finish a sign-in started with this verifier's challenge.
 * `outcome` settles once; `cancel` settles it as cancelled and stops the checks.
 */
export function awaitLoginHandoff(
  verifier: string,
  options: LoginHandoffOptions = {},
): { outcome: Promise<LoginHandoffOutcome>; cancel: () => void } {
  const poll =
    options.poll ?? ((value: string) => api.auth.pollLoginHandoff(value, { persistent: authSession.remembered() }));
  const { outcome, cancel } = awaitHandoff<IAuthResponse>(verifier, poll, options);
  return {
    outcome: outcome.then(
      (settled): LoginHandoffOutcome =>
        settled.status === "completed" ? { status: "signed-in", response: settled.result } : settled,
    ),
    cancel,
  };
}
