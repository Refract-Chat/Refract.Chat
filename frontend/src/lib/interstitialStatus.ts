import type { IErrorCode } from "@refract-chat/sdk";

// how often the sign-in interstitial asks whether verification or approval has happened
export const LOGIN_STATUS_POLL_MS = 5000;
// the longest gap between checks while the server is unreachable or throttling
export const LOGIN_STATUS_MAX_BACKOFF_MS = 30000;

// errors that mean the LOGIN token can no longer be used, so waiting longer cannot help.
// anything else (rate limiting, a dropped connection, a server error) is retried
const TERMINAL_LOGIN_STATUS_ERRORS: ReadonlySet<string> = new Set<IErrorCode>([
  "invalid_or_expired_token",
  "invalid_token_type",
  "user_not_found",
  "account_denied",
  "invalid_parameters",
]);

export function isTerminalLoginStatusError(code: string | undefined): boolean {
  return !!code && TERMINAL_LOGIN_STATUS_ERRORS.has(code);
}

// delay before the next check after `failures` transient errors in a row, doubling up to the cap
export function nextLoginStatusPollDelay(failures: number): number {
  return Math.min(LOGIN_STATUS_POLL_MS * 2 ** Math.max(0, failures), LOGIN_STATUS_MAX_BACKOFF_MS);
}

// "1:05" for a wait of 65 seconds; partial seconds round up so it never shows 0:00 while still waiting
export function formatResendCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}
