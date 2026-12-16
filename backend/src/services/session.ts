import { IErrorCode } from "@refract-chat/sdk";
import ConfigLibrary from "../lib/config";

/**
 * Re-check account access after token verification, for HTTP, refresh and sockets.
 *
 * A copy of someone from another instance never signs in here: they sign in at
 * home, which acts for them. Only the paths that serve them as such (their
 * instance's signed requests, their place in a call here) pass `allowRemote`.
 */
export function accountAccessError(
  user: any,
  methods: any[],
  allowPending = false,
  options: { allowRemote?: boolean } = {},
): IErrorCode | null {
  if (user.instanceId && !options.allowRemote) return "remote_account";
  if (user.isBot) return "invalid_token_type";
  if (user.instanceRole === "DENIED") return "account_denied";
  if (allowPending) return null;
  if (!["USER", "MOD", "ADMIN"].includes(user.instanceRole)) return "account_pending";
  const email = ConfigLibrary.getAuthMethod("email");
  if (email?.enabled && "verificationRequired" in email && email.verificationRequired) {
    const method = methods.find((item) => item.method === "email");
    if (method && method.emailVerified !== true) return "account_pending";
  }
  return null;
}
