import { Pin, X } from "lucide-react";
import { replaceGifTokens } from "@refract-chat/sdk";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { useChannelActions, useChannelPins } from "../hooks/useMessages";
import { useSelectedChannelId } from "../hooks/useSelection";
import { useUserLookup } from "../hooks/useUsers";
import { UserAvatar } from "./UserAvatar";

interface PinnedMessagesMenuProps {
  onJumpToMessage: (messageId: number) => void;
}

export function PinnedMessagesMenu({ onJumpToMessage }: PinnedMessagesMenuProps) {
  // the open channel's, or a split pane's
  const channelId = useSelectedChannelId();
  const channelPins = useChannelPins(channelId);
  const { unpinMessage } = useChannelActions(channelId);
  const { getUser } = useUserLookup();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="shell-icon-button relative"
          aria-label="Pinned messages"
          title="Pinned messages">
          <Pin size={18} aria-hidden />
          {channelPins.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 bg-cyan-500 text-foreground text-[10px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
              {channelPins.length}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-96 p-0 bg-card/95 border-foreground/20 shadow-2xl" align="end">
        <div className="p-4 border-b border-foreground/10">
          <div className="flex items-center justify-between">
            <h3 className="text-foreground font-semibold flex items-center gap-2">
              <Pin size={16} />
              Pinned Messages
            </h3>
            <span className="text-foreground/50 text-xs">{channelPins.length} pinned</span>
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto">
          {channelPins.length === 0 ? (
            <div className="p-8 text-center">
              <Pin size={32} className="text-foreground/20 mx-auto mb-2" />
              <p className="text-foreground/50 text-sm">No pinned messages</p>
            </div>
          ) : (
            <div className="divide-y divide-white/10">
              {channelPins.map((pin) => {
                const pinnedMessage = pin.message;
                const user = pinnedMessage.createdBy === null ? undefined : getUser(pinnedMessage.createdBy);
                const authorName = pinnedMessage.systemType
                  ? "Server"
                  : user?.username || pinnedMessage.author?.username || "Deleted user";
                const timestamp = new Date(pinnedMessage.createdAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                });

                return (
                  <div
                    key={pin.id}
                    className="p-3 hover:bg-foreground/5 transition-colors cursor-pointer group"
                    onClick={() => onJumpToMessage(pinnedMessage.id)}>
                    <div className="flex gap-3">
                      <UserAvatar userId={pinnedMessage.createdBy} size="sm" />

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-foreground font-semibold text-sm">{authorName}</span>
                            <span className="text-foreground/50 text-xs">{timestamp}</span>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              unpinMessage(pinnedMessage.id);
                            }}
                            className="opacity-0 group-hover:opacity-100 text-foreground/60 hover:text-red-400 transition-all p-1 rounded hover:bg-foreground/10">
                            <X size={14} />
                          </button>
                        </div>
                        <p className="text-foreground/80 text-sm line-clamp-2">
                          {replaceGifTokens(pinnedMessage.content ?? "")}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
