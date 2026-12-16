import { useEffect, useState } from "react";
import { toApiErrorResponse, type IChannel } from "@refract-chat/sdk";

import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalFooter,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { conversationActions } from "../lib/conversationActions";
import { useCurrentUser } from "../hooks/useCurrentUser";

export const privateChannelLeaveLabel = (members?: number) =>
  members === 1 ? "Delete channel" : members && members > 2 ? "Leave group" : "Leave chat";

export function LeavePrivateChannelDialog({
  channel,
  name,
  open,
  onOpenChange,
}: {
  channel: IChannel;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { leavePrivateChannel } = conversationActions;
  const [lastMember, setLastMember] = useState(channel.members?.length === 1);
  const currentUser = useCurrentUser();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLastMember(channel.members?.length === 1);
      setError(null);
    }
  }, [open, channel.id, channel.members?.length]);

  const confirm = async () => {
    if (pending || !currentUser) return;
    setPending(true);
    setError(null);
    try {
      await leavePrivateChannel(channel.id, currentUser.guid, lastMember);
      onOpenChange(false);
    } catch (cause) {
      const failure = toApiErrorResponse(cause);
      if (failure.code === "last_channel_member") {
        // Another person may have left since our member list was loaded.
        // Leaving never implicitly grants permission to erase the channel.
        setLastMember(true);
      } else {
        setError(failure.message || "Could not leave the chat. Try again.");
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <GlassModalContent className="sm:max-w-[425px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle>{lastMember ? `Delete ${name}?` : `Leave ${name}?`}</GlassModalTitle>
          <GlassModalDescription>
            {lastMember
              ? "You're the last member. Deleting this channel permanently removes all its messages and uploaded files. This cannot be undone. Cancel to keep the channel."
              : "You'll leave this chat and stop receiving its messages. Its history stays for the remaining members, who can add you back."}
          </GlassModalDescription>
        </GlassModalHeader>
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        <GlassModalFooter className="mt-4">
          <button
            type="button"
            disabled={pending}
            onClick={() => onOpenChange(false)}
            className="px-4 py-2 text-sm font-medium text-foreground hover:underline disabled:opacity-50">
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => void confirm()}
            className="rounded-md bg-red-500 px-6 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50">
            {pending
              ? lastMember
                ? "Deleting…"
                : "Leaving…"
              : lastMember
                ? "Delete channel"
                : privateChannelLeaveLabel(channel.members?.length)}
          </button>
        </GlassModalFooter>
      </GlassModalContent>
    </GlassModal>
  );
}
