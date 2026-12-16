import { useCallback, useEffect, useRef, useState } from "react";
import { OptionTab, OptionTabList } from "./ui/option-tabs";
import { LoaderCircle, Search } from "lucide-react";
import { api, type GifProvider, type IGifResult, DEFAULT_GIF_PAGE_SIZE, MAX_GIF_QUERY_LENGTH } from "@refract-chat/sdk";

// long enough that a word typed at speed is one search, not one per letter
const SEARCH_DEBOUNCE_MS = 300;
const PAGE_SIZE = DEFAULT_GIF_PAGE_SIZE;
// start fetching the next page this far before the bottom is reached
const LOAD_MORE_THRESHOLD_PX = 240;

const PROVIDER_LABELS: Record<GifProvider, string> = { klipy: "KLIPY", gifgooder: "GifGooder" };

interface GifPickerPanelProps {
  /** what the instance offers, in order; the first is shown first and more than one adds tabs */
  providers: GifProvider[];
  onSelect: (gif: IGifResult) => void;
}

type LoadState = "idle" | "loading" | "error";

/**
 * Search the instance's GIF providers and pick one.
 *
 * Shows what is trending until something is typed (the newest, for a provider
 * with no trending). Every preview plays as it would in a message, so what is
 * picked is what gets sent. With more than one provider each has its tab, and
 * what was typed carries across.
 */
export function GifPickerPanel({ providers, onSelect }: GifPickerPanelProps) {
  const [provider, setProvider] = useState<GifProvider>(providers[0]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [results, setResults] = useState<IGifResult[]>([]);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [state, setState] = useState<LoadState>("loading");

  // the request in flight, so a newer search can cancel an older one
  const requestRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(async (source: GifProvider, term: string, page: number) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setState("loading");

    try {
      const options = { provider: source, page, limit: PAGE_SIZE, signal: controller.signal };
      const response = term ? await api.gifs.search(term, options) : await api.gifs.trending(options);
      if (controller.signal.aborted) return;

      setResults((previous) => {
        if (page === 1) return response.results;
        // pages can overlap when the ranking shifts between requests
        const seen = new Set(previous.map((gif) => gif.id));
        return [...previous, ...response.results.filter((gif) => !seen.has(gif.id))];
      });
      setNextPage(response.nextPage);
      setState("idle");
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("gif search failed", error);
      setState("error");
    }
  }, []);

  // a new search, or another provider, starts over from the top
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    void load(provider, debouncedQuery, 1);
  }, [provider, debouncedQuery, load]);

  const handleProviderChange = (next: GifProvider) => {
    if (next === provider) return;
    // the old provider's GIFs must not sit under the new one's tab while it loads
    setResults([]);
    setNextPage(null);
    setProvider(next);
    // the tab just clicked has focus; hand it back so typing searches the new provider
    searchRef.current?.focus();
  };

  useEffect(() => () => requestRef.current?.abort(), []);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element || state !== "idle" || nextPage === null) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < LOAD_MORE_THRESHOLD_PX) {
      void load(provider, debouncedQuery, nextPage);
    }
  };

  const isFirstPageLoading = state === "loading" && results.length === 0;
  // what is shown belongs to a search the user has since typed past
  const isStale = query.trim() !== debouncedQuery;

  return (
    <div className="flex h-[26rem] w-full flex-col">
      {/* the shared tabs' keyboard handling, in the picker's lighter strip rather than the settings pill */}
      {providers.length > 1 && (
        <OptionTabList
          aria-label="GIF source"
          className="flex-nowrap rounded-none border-0 border-b bg-transparent px-2 py-1.5">
          {providers.map((source) => (
            <OptionTab
              key={source}
              selected={source === provider}
              onClick={() => handleProviderChange(source)}
              className={
                source === provider
                  ? "flex-none px-3 py-1 text-sm bg-foreground/15 text-foreground"
                  : "flex-none px-3 py-1 text-sm text-foreground/50"
              }>
              {PROVIDER_LABELS[source]}
            </OptionTab>
          ))}
        </OptionTabList>
      )}

      <div className="flex items-center gap-2 border-b border-foreground/10 px-3 py-2">
        <Search size={14} className="shrink-0 text-foreground/40" />
        <input
          ref={searchRef}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            // enter sends the top result, as it would in most pickers
            if (event.key === "Enter" && results[0] && !isStale) {
              event.preventDefault();
              onSelect(results[0]);
            }
          }}
          placeholder="search GIFs"
          aria-label="search GIFs"
          maxLength={MAX_GIF_QUERY_LENGTH}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/40 focus:outline-none"
        />
        {state === "loading" && <LoaderCircle size={14} className="shrink-0 animate-spin text-foreground/40" />}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2 transition-opacity ${isStale ? "opacity-60" : ""}`}>
        {!debouncedQuery && results.length > 0 && (
          <p className="px-1 pb-2 text-[11px] font-medium uppercase tracking-wide text-foreground/40">
            {provider === "gifgooder" ? "Newest" : "Trending"}
          </p>
        )}

        {isFirstPageLoading ? (
          <div className="columns-2 gap-1.5">
            {Array.from({ length: 8 }, (_, index) => (
              <div
                key={index}
                className="mb-1.5 animate-pulse rounded-md bg-foreground/10"
                style={{ height: `${80 + ((index * 37) % 60)}px` }}
              />
            ))}
          </div>
        ) : state === "error" && results.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-foreground/50">
            GIF search is unavailable right now.
            <button
              type="button"
              onClick={() => void load(provider, debouncedQuery, 1)}
              className="text-xs text-primary hover:underline">
              try again
            </button>
          </div>
        ) : results.length === 0 ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-foreground/50">
            {debouncedQuery ? `No GIFs found for "${debouncedQuery}"` : "Nothing to show yet."}
          </div>
        ) : (
          <div className="columns-2 gap-1.5">
            {results.map((gif) => (
              <button
                key={gif.id}
                type="button"
                onClick={() => onSelect(gif)}
                title={gif.title || "GIF"}
                className="group mb-1.5 block w-full break-inside-avoid overflow-hidden rounded-md bg-foreground/10 outline-none ring-primary focus-visible:ring-2">
                <img
                  src={gif.previewUrl}
                  width={gif.previewWidth}
                  height={gif.previewHeight}
                  alt={gif.title || "GIF"}
                  loading="lazy"
                  draggable={false}
                  className="block h-auto w-full transition-transform duration-150 group-hover:scale-105"
                />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* KLIPY asks for attribution wherever its results are shown */}
      {provider === "klipy" && (
        <div className="border-t border-foreground/10 px-3 py-1.5 text-right text-[10px] font-semibold uppercase tracking-wider text-foreground/40">
          Powered by KLIPY
        </div>
      )}
    </div>
  );
}
