import { useMemo } from "react";
import { Pencil } from "lucide-react";

import { useUserLookup } from "../hooks/useUsers";
import { useDisplayName } from "../hooks/useDisplayName";
import { describeTyping } from "../lib/typing";
import { typingDetailsStore } from "../lib/stores/typingStore";
import { useStoreValue } from "../hooks/useStoreValue";

/**
 * The line above the composer naming who is typing here. It reads the typing
 * store itself, so a burst of typing redraws this line and not the messages.
 */
export function TypingIndicator({ channelId, serverId }: { channelId?: number; serverId?: number | null }) {
  const { getUser } = useUserLookup();
  const getDisplayName = useDisplayName();
  const typingUsers = useStoreValue(typingDetailsStore, channelId);

  // Live federation updates can arrive before the member list. The signed
  // typing payload supplies a name until that person's profile is available.
  const text = useMemo(
    () =>
      describeTyping(
        (typingUsers ?? []).flatMap(({ userId, username }) => {
          const user = getUser(userId);
          const fallback = user?.username || username;
          return fallback ? [getDisplayName(userId, serverId, fallback)] : [];
        }),
      ),
    [typingUsers, getUser, getDisplayName, serverId],
  );

  return (
    // Use the list's bottom padding for typing so its scrollbar reaches the composer.
    <div
      role="status"
      data-testid="typing-indicator"
      className="pointer-events-none absolute bottom-0 inset-x-4 flex h-4 items-center text-[11px] leading-none text-white/60">
      {text && (
        <span
          key={text}
          title={text}
          className="pointer-events-auto flex min-w-0 items-center gap-1 animate-in fade-in slide-in-from-bottom-[2px] duration-200">
          <Pencil size={10} className="shrink-0" aria-hidden />
          <span className="truncate">{text}</span>
        </span>
      )}
    </div>
  );
}
