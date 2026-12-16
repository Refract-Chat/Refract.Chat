import { toast } from "sonner";
import { toApiErrorResponse } from "@refract-chat/sdk";

/**
 * Something the person did didn't work. They are told in a toast, in the API's
 * words when it answered with any, otherwise with `fallback`, which says what
 * didn't happen ("Couldn't pin that message."). It is logged the same way
 * everywhere: what didn't happen, the error code, then the error itself.
 *
 * Background work that retries or is caught up later logs instead, without
 * telling anyone.
 */
export function reportFailure(error: unknown, fallback: string): void {
  const { code, message } = toApiErrorResponse(error, "internal_server_error", fallback);
  console.error(`${fallback} [${code}]`, error);
  toast.error(message || fallback);
}
