import { Loader2, Search, X } from "lucide-react";
import { api } from "@refract-chat/sdk";

import { useDisplayName } from "../hooks/useDisplayName";
import { useMessageSearch } from "../hooks/useMessageSearch";
import { MessageSearchSnippet } from "./MessageSearchSnippet";
import { cn } from "./ui/utils";

interface SearchSidebarProps {
  open: boolean;
  onClose: () => void;
  query: string;
  onQueryChange: (query: string) => void;
  channelId: number;
  onJumpToMessage: (messageId: number) => void;
}

const formatWhen = (createdAt: number) =>
  new Date(createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** searches the whole of this channel's history on the server, not just what is loaded */
export function SearchSidebar({ open, query, onQueryChange, onClose, channelId, onJumpToMessage }: SearchSidebarProps) {
  const getDisplayName = useDisplayName();
  const search = useMessageSearch(query, open ? `channel:${channelId}` : null, (term, options) =>
    api.message.searchChannel(channelId, term, options),
  );

  const hasQuery = query.trim().length > 0;
  const isFirstPageLoading = search.state === "loading" && search.items.length === 0;

  return (
    <div
      data-shell-divider
      aria-hidden={!open}
      inert={!open}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      className={cn(
        "flex flex-col bg-black/20 overflow-hidden transition-all duration-300 ease-in-out border-white/10",
        open ? "w-60 border-l opacity-100 translate-x-0" : "w-0 border-l-0 opacity-0 translate-x-2 pointer-events-none",
      )}>
      <div className="w-60 h-full flex flex-col">
        <div className="h-[73px] px-3 gap-2 border-b border-white/10 flex items-center">
          <div className="relative w-full">
            <input
              type="text"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              aria-label="Search messages"
              placeholder="Search messages"
              className="w-full bg-white/10 text-white text-sm px-4 py-2 rounded-lg placeholder:text-white/50 focus:outline-none focus:bg-white/15 focus:ring-2 focus:ring-white/30 border border-white/20 transition-all"
            />
            {search.state === "loading" ? (
              <Loader2 size={16} className="absolute right-3 top-2.5 text-white/50 animate-spin" />
            ) : (
              <Search size={16} className="absolute right-3 top-2.5 text-white/50" />
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close message search"
            className="shrink-0 p-1 text-white/60 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div
          className={cn(
            "flex-1 overflow-y-auto p-3 space-y-2 custom-scrollbar transition-opacity",
            search.isStale && "opacity-60",
          )}
          aria-busy={search.state === "loading"}>
          {!hasQuery ? (
            <p className="text-white/50 text-xs">Type to search this channel's history.</p>
          ) : search.state === "error" ? (
            <div className="space-y-2">
              <p className="text-white/60 text-xs">{search.error}</p>
              <button type="button" onClick={search.retry} className="text-xs text-white/80 underline hover:text-white">
                Try again
              </button>
            </div>
          ) : isFirstPageLoading || search.isStale ? (
            search.items.length === 0 && <p className="text-white/50 text-xs">Searching…</p>
          ) : search.items.length === 0 ? (
            <p className="text-white/50 text-xs">No messages found.</p>
          ) : null}

          {hasQuery &&
            search.state !== "error" &&
            search.items.map(({ message, matches }) => (
              <button
                type="button"
                key={message.id}
                onClick={() => onJumpToMessage(message.id)}
                className="block w-full text-left rounded-md border border-white/10 bg-white/5 p-2 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30">
                <div className="flex items-baseline justify-between gap-2 text-[11px] text-white/60 mb-1">
                  <span className="truncate">
                    {message.systemType
                      ? "Server"
                      : message.createdBy === null
                        ? "Deleted user"
                        : getDisplayName(message.createdBy, message.serverId, message.author?.username || "Unknown")}
                  </span>
                  <span className="shrink-0 text-white/40">{formatWhen(message.createdAt)}</span>
                </div>
                <MessageSearchSnippet
                  content={message.content}
                  matches={matches}
                  serverId={message.serverId ?? null}
                  className="text-xs text-white/85 line-clamp-3"
                />
              </button>
            ))}

          {hasQuery && search.hasMore && (
            <button
              type="button"
              onClick={search.loadMore}
              className="w-full rounded-md py-1.5 text-xs text-white/70 hover:bg-white/10 hover:text-white">
              Show more
            </button>
          )}
          {hasQuery && search.state === "loading" && search.items.length > 0 && !search.isStale && (
            <p className="text-center text-white/50 text-xs">Loading…</p>
          )}
        </div>
      </div>
    </div>
  );
}
