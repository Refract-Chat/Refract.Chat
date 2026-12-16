import { useMemo, useState } from "react";
import { Hash, Loader, Search, Users } from "lucide-react";
import { ChannelType, IMessage, replaceGifTokens } from "@refract-chat/sdk";

import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { messageActions } from "../lib/messageActions";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useOpenConversation } from "../hooks/useOpenConversation";
import { getPrivateChannelDisplayName } from "../lib/channelNames";
import { useServerChannels } from "../hooks/useChannels";
import { useConversations } from "../hooks/useConversations";
import { useSelectedServerId } from "../hooks/useSelection";
import { usePermissions } from "../hooks/usePermissions";

interface ForwardMessageDialogProps {
  message: IMessage | null;
  onClose: () => void;
}

/**
 * Pick a channel to forward a message into.
 *
 * Only channels the user can post in are listed, so the send cannot fail on a
 * permission the picker already knew about.
 */
export function ForwardMessageDialog({ message, onClose }: ForwardMessageDialogProps) {
  const { hasChannelPermission } = usePermissions();
  const selectedServerId = useSelectedServerId();
  const privateChannels = useConversations();
  const channels = useServerChannels(selectedServerId);
  const currentUser = useCurrentUser();
  const openConversation = useOpenConversation();

  const [query, setQuery] = useState("");
  const [sendingTo, setSendingTo] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const targets = useMemo(() => {
    const normalized = query.trim().toLowerCase();

    const entries = [
      ...channels
        .filter((channel) => channel.type === ChannelType.SERVER_TEXT)
        .map((channel) => ({ id: channel.id, name: channel.name ?? "channel", isPrivate: false })),
      ...privateChannels.map((channel) => ({
        id: channel.id,
        name: getPrivateChannelDisplayName(channel, currentUser?.id),
        isPrivate: true,
      })),
    ]
      // the source channel is a pointless destination
      .filter((entry) => entry.id !== message?.channelId)
      .filter((entry) => hasChannelPermission("send_messages", entry.id));

    if (!normalized) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(normalized));
  }, [channels, privateChannels, query, message?.channelId, hasChannelPermission, currentUser?.id]);

  const close = () => {
    setQuery("");
    setError(null);
    setSendingTo(null);
    onClose();
  };

  const send = async (targetId: number) => {
    if (!message || sendingTo !== null) return;

    const targetChannel = [...channels, ...privateChannels].find((channel) => channel.id === targetId);
    setSendingTo(targetId);
    setError(null);

    try {
      await messageActions.forward(message.channelId, message.id, targetId);
    } catch (err: any) {
      setError(err?.response?.data?.error?.message || "could not forward to that channel");
      setSendingTo(null);
      return;
    }

    close();
    void openConversation(targetId, targetChannel);
  };

  return (
    <GlassModal open={message !== null} onOpenChange={(open) => !open && close()}>
      <GlassModalContent className="max-w-md">
        <GlassModalHeader>
          <GlassModalTitle>Forward message</GlassModalTitle>
        </GlassModalHeader>

        {message && (
          <div className="max-h-24 overflow-y-auto rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2">
            <p className="text-sm break-words whitespace-pre-wrap text-foreground/70">
              {replaceGifTokens(message.content ?? "") || (
                <span className="italic text-foreground/40">attachment only</span>
              )}
            </p>
          </div>
        )}

        <div className="flex items-center gap-2 rounded-lg border border-foreground/15 bg-foreground/5 px-3 py-2">
          <Search size={14} className="shrink-0 text-foreground/40" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="search channels"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/40 focus:outline-none"
          />
        </div>

        {error && <p className="text-sm text-rose-300">{error}</p>}

        <div className="custom-scrollbar max-h-64 space-y-1 overflow-y-auto">
          {targets.length === 0 ? (
            <p className="py-6 text-center text-sm text-foreground/40">
              {query ? "nothing matches that search" : "no other channels you can post in"}
            </p>
          ) : (
            targets.map((target) => (
              <button
                key={target.id}
                type="button"
                disabled={sendingTo !== null}
                onClick={() => void send(target.id)}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-foreground/10 disabled:opacity-50">
                {target.isPrivate ? (
                  <Users size={15} className="shrink-0 text-foreground/50" />
                ) : (
                  <Hash size={15} className="shrink-0 text-foreground/50" />
                )}
                <span className="flex-1 truncate text-sm text-foreground/90">{target.name}</span>
                {sendingTo === target.id && <Loader size={14} className="shrink-0 animate-spin text-cyan-200" />}
              </button>
            ))
          )}
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
