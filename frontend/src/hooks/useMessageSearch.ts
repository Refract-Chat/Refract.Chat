import { useCallback, useEffect, useRef, useState } from "react";
import {
  toApiErrorResponse,
  type ISearchMessageHit,
  type ISearchMessagesOptions,
  type ISearchMessagesResponse,
} from "@refract-chat/sdk";

const SEARCH_DEBOUNCE_MS = 300;

type SearchRequest = (query: string, options: ISearchMessagesOptions) => Promise<ISearchMessagesResponse>;

export type MessageSearchState = "idle" | "loading" | "ready" | "error";

/**
 * Server-side message search as the user types: debounced, a newer query
 * cancels an older one, and further pages load on request.
 *
 * `scopeKey` names what is being searched (a channel, or everything); changing
 * it starts over. Null turns searching off, as when the panel is closed.
 */
export function useMessageSearch(
  query: string,
  scopeKey: string | null,
  request: SearchRequest,
  { pageSize = 25, minLength = 1 }: { pageSize?: number; minLength?: number } = {},
) {
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [items, setItems] = useState<ISearchMessageHit[]>([]);
  const [estimatedTotal, setEstimatedTotal] = useState(0);
  const [state, setState] = useState<MessageSearchState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [resultScope, setResultScope] = useState<string | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(0);

  // the request in flight, so a newer search can cancel an older one
  const requestRef = useRef<AbortController | null>(null);
  // the caller's request function changes identity every render; scopeKey says when it means something new
  const requestFn = useRef(request);
  requestFn.current = request;

  const trimmed = query.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  const load = useCallback(
    async (term: string, offset: number) => {
      if (scopeKey === null || term.length < minLength || term !== trimmed) return;
      // A second click before React renders must not restart the same page.
      if (offset > 0 && requestRef.current && !requestRef.current.signal.aborted) return;
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      setState("loading");
      setError(null);
      if (offset === 0) {
        setItems([]);
        setEstimatedTotal(0);
        setNextOffset(0);
        setResultScope(scopeKey);
      }

      try {
        const response = await requestFn.current(term, { limit: pageSize, offset, signal: controller.signal });
        if (controller.signal.aborted) return;
        setItems((previous) => {
          if (offset === 0) return response.items;
          // a message sent between pages can push one already shown onto the next
          const seen = new Set(previous.map((item) => item.message.id));
          return [
            ...previous,
            ...response.items.filter((item) => {
              if (seen.has(item.message.id)) return false;
              seen.add(item.message.id);
              return true;
            }),
          ];
        });
        setEstimatedTotal(response.estimatedTotal);
        // Offsets count server rows, including overlaps removed from the UI.
        setNextOffset(response.items.length ? offset + response.items.length : null);
        setState("ready");
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(toApiErrorResponse(caught, "internal_server_error", "Search failed. Try again.").message ?? null);
        setState("error");
      } finally {
        if (requestRef.current === controller) requestRef.current = null;
      }
    },
    [pageSize, scopeKey, minLength, trimmed],
  );

  useEffect(() => {
    if (scopeKey === null || trimmed.length < minLength) {
      requestRef.current?.abort();
      setItems([]);
      setEstimatedTotal(0);
      setError(null);
      setState("idle");
      setResultScope(null);
      return;
    }
    if (trimmed !== debouncedQuery) return;
    void load(debouncedQuery, 0);
    return () => requestRef.current?.abort();
  }, [debouncedQuery, scopeKey, minLength, trimmed, load]);

  const loadMore = useCallback(() => {
    if (
      resultScope !== scopeKey ||
      state !== "ready" ||
      nextOffset === null ||
      nextOffset >= estimatedTotal ||
      trimmed !== debouncedQuery
    )
      return;
    void load(debouncedQuery, nextOffset);
  }, [resultScope, scopeKey, state, nextOffset, estimatedTotal, trimmed, debouncedQuery, load]);

  const enabled = scopeKey !== null && trimmed.length >= minLength;
  const inScope = enabled && resultScope === scopeKey;

  return {
    items: inScope ? items : [],
    estimatedTotal: inScope ? estimatedTotal : 0,
    state: enabled ? (inScope ? state : ("loading" as const)) : ("idle" as const),
    error: inScope ? error : null,
    /** what is shown belongs to a query the user has since typed past */
    isStale: trimmed !== debouncedQuery,
    hasMore:
      inScope && trimmed === debouncedQuery && state === "ready" && nextOffset !== null && nextOffset < estimatedTotal,
    loadMore,
    retry: () => void load(debouncedQuery, 0),
  };
}
