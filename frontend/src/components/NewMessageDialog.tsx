import { useEffect, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { MAX_GROUP_CONVERSATION_MEMBERS } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { useFriends } from "../hooks/useFriends";
import type { Person } from "../lib/conversationActions";
import { useDisplayName } from "../hooks/useDisplayName";
import { FriendPicker } from "./FriendPicker";
import { Button } from "./ui/button";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Textarea } from "./ui/textarea";

interface NewMessageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** one friend is a direct message, more a group; `message` may be empty */
  onStart: (people: Person[], message: string) => Promise<void>;
}

/**
 * A new conversation, written as an email is: the friends it goes to, and
 * what to say first. One friend opens your direct message with them; two or
 * more start a group with all of them.
 */
export function NewMessageDialog({ open, onOpenChange, onStart }: NewMessageDialogProps) {
  const { getUser } = useUserLookup();
  const friends = useFriends();
  const getDisplayName = useDisplayName();
  const [to, setTo] = useState<number[]>([]);
  const [message, setMessage] = useState("");
  const [starting, setStarting] = useState(false);

  // every opening starts clean
  useEffect(() => {
    if (!open) return;
    setTo([]);
    setMessage("");
    setStarting(false);
  }, [open]);

  const names = to.map((userId) => getDisplayName(userId, null, getUser(userId)?.username ?? `User ${userId}`));
  const summary =
    names.length === 0
      ? "Choose who it goes to. One friend is a direct message; more start a group."
      : names.length === 1
        ? `Your direct message with ${names[0]}.`
        : `A new group with ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.`;

  const start = async () => {
    if (!to.length || starting) return;
    setStarting(true);
    try {
      // picked from the friends list, so each is one of these
      const people = friends.flatMap((friendship) => (to.includes(friendship.user.id) ? [friendship.user] : []));
      await onStart(people, message.trim());
      onOpenChange(false);
    } catch {
      // the caller said what went wrong; the draft stays to try again
    } finally {
      setStarting(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[520px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle>New message</GlassModalTitle>
          <GlassModalDescription aria-live="polite">{summary}</GlassModalDescription>
        </GlassModalHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}>
          <FriendPicker label="To" selected={to} onChange={setTo} max={MAX_GROUP_CONVERSATION_MEMBERS - 1} autoFocus />
          <Textarea
            aria-label="Message"
            placeholder="Write a message (optional)"
            value={message}
            maxLength={4000}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              // Enter sends, as in the composer; Shift Enter starts a new line
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void start();
              }
            }}
            className="max-h-48 min-h-20"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!to.length || starting}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
              {starting ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              {message.trim() ? "Send" : to.length > 1 ? "Start group" : "Open chat"}
            </Button>
          </div>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
