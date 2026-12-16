import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toApiErrorResponse } from "@refract-chat/sdk";

// The link is spent by the first request, and the page can remount while it runs (strict mode, or
// AccountBoundary replacing the tree when the session restores). Every mount shares the one request.
const completions = new Map<string, Promise<unknown>>();

export type EmailLinkState<T> =
  | { tone: "loading" }
  | { tone: "success"; result: T }
  | { tone: "error"; message: string };

/** Completes the emailed link in the page's `validationToken` once, and reports the outcome to whichever mount is live. */
export function useEmailLink<T>(complete: (token: string) => Promise<T>): EmailLinkState<T> {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("validationToken");
  const [state, setState] = useState<EmailLinkState<T>>({ tone: "loading" });

  useEffect(() => {
    if (!token) {
      setState({ tone: "error", message: "This page needs the link from your email." });
      return;
    }

    let completion = completions.get(token) as Promise<T> | undefined;
    if (!completion) {
      completion = complete(token);
      completions.set(token, completion);
    }

    let active = true;
    completion.then(
      (result) => {
        if (active) setState({ tone: "success", result });
      },
      (error) => {
        if (active) {
          setState({
            tone: "error",
            message: toApiErrorResponse(error).message || "This link could not be used. Request a new one.",
          });
        }
      },
    );
    return () => {
      active = false;
    };
    // `complete` only runs for a new token, so a new closure on each render must not restart this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return state;
}
