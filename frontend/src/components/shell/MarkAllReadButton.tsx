import { useState } from "react";
import { CheckCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useUnreadPart } from "../../hooks/useUnread";
import { unreadActions } from "../../lib/unreadActions";

/** Bulk actions use the same permission-checked endpoints as each item's menu. */
export function MarkAllReadButton({
  channelIds = [],
  serverIds = [],
  label,
  compact = false,
  extraUnreadCount = 0,
  onMarkExtraRead,
}: {
  channelIds?: number[];
  serverIds?: number[];
  label: string;
  compact?: boolean;
  extraUnreadCount?: number;
  onMarkExtraRead?: () => Promise<void>;
}) {
  const unreadByChannel = useUnreadPart("unreadByChannel");
  const mentionsByChannel = useUnreadPart("mentionsByChannel");
  const unreadByServer = useUnreadPart("unreadByServer");
  const mentionsByServer = useUnreadPart("mentionsByServer");
  const { markChannelRead, markServerRead } = unreadActions;
  const [busy, setBusy] = useState(false);
  const unreadChannels = [...new Set(channelIds)].filter(
    (id) => (unreadByChannel[id] ?? 0) > 0 || (mentionsByChannel[id] ?? 0) > 0,
  );
  const unreadServers = [...new Set(serverIds)].filter(
    (id) => (unreadByServer[id] ?? 0) > 0 || (mentionsByServer[id] ?? 0) > 0,
  );
  const markRead = async () => {
    if (busy) return;
    setBusy(true);
    let failed = false;
    try {
      // Sequential writes avoid flooding the read endpoints for a large account.
      for (const id of unreadChannels) {
        try {
          await markChannelRead(id);
        } catch {
          failed = true;
        }
      }
      for (const id of unreadServers) {
        try {
          await markServerRead(id);
        } catch {
          failed = true;
        }
      }
      if (onMarkExtraRead && extraUnreadCount) {
        try {
          await onMarkExtraRead();
        } catch {
          failed = true;
        }
      }
      if (failed) toast.error("Some items could not be marked as read. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className={compact ? "shell-icon-button" : "shell-page-button"}
      aria-label={label}
      title={label}
      disabled={busy || (!unreadChannels.length && !unreadServers.length && !extraUnreadCount)}
      onClick={() => void markRead()}>
      {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCheck size={16} />}
      {!compact && "Mark all as read"}
    </button>
  );
}
