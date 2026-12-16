import { useEffect, useId, useState } from "react";
import { Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { MAX_GROUP_CONVERSATION_MEMBERS, toApiErrorResponse, type IChannel } from "@refract-chat/sdk";

import { useUserLookup } from "../hooks/useUsers";
import { useDisplayName } from "../hooks/useDisplayName";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { requestComposerFocus } from "../lib/composerFocus";
import { FriendPicker } from "./FriendPicker";
import { useFriends } from "../hooks/useFriends";
import { Button } from "./ui/button";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";
import { Label } from "./ui/label";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";
import { conversationActions } from "../lib/conversationActions";

type HistoryChoice = "share" | "fresh";

/**
 * Bring friends into a conversation, choosing what they get to read: the
 * conversation itself, with everything said in it so far, or a new group of
 * everyone here and them, starting from nothing.
 *
 * A direct message starts on the new group, so what two people said stays
 * theirs unless one of them chooses to share it.
 */
export function AddPeopleDialog({
  channel,
  open,
  onOpenChange,
}: {
  channel: IChannel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { createPrivateChannel } = conversationActions;
  const { addPrivateChannelMembers } = conversationActions;
  const { getUser } = useUserLookup();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const friends = useFriends();
  const members = (channel.members ?? []).map((member) => member.userId);
  const others = members.filter((userId) => userId !== currentUser?.id);
  const otherPeople = (channel.members ?? []).filter((member) => member.userId !== currentUser?.id).map((m) => m.user);
  // picked from the friends list, so each is one of these
  const pickedPeople = () =>
    friends.flatMap((friendship) => (picked.includes(friendship.user.id) ? [friendship.user] : []));
  const isDirect = others.length === 1;
  const [picked, setPicked] = useState<number[]>([]);
  const [history, setHistory] = useState<HistoryChoice>(isDirect ? "fresh" : "share");
  const [adding, setAdding] = useState(false);
  const choiceId = useId();

  useEffect(() => {
    if (!open) return;
    setPicked([]);
    setHistory(isDirect ? "fresh" : "share");
    setAdding(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, channel.id]);

  const nameOf = (userId: number) => getDisplayName(userId, null, getUser(userId)?.username ?? `User ${userId}`);
  const peer = isDirect ? nameOf(others[0]) : null;
  const room = MAX_GROUP_CONVERSATION_MEMBERS - (history === "share" ? members.length : others.length + 1);

  const submit = async () => {
    if (!picked.length || adding) return;
    setAdding(true);
    try {
      if (history === "share") {
        await addPrivateChannelMembers(channel.id, pickedPeople());
        toast.success(
          picked.length === 1 ? `Added ${nameOf(picked[0])}` : `Added ${picked.length} people to the conversation`,
        );
      } else {
        const channelId = await createPrivateChannel([...otherPeople, ...pickedPeople()]);
        if (channelId !== null) requestComposerFocus(channelId);
      }
      onOpenChange(false);
    } catch (error) {
      const { code, message } = toApiErrorResponse(error);
      toast.error(
        code === "insufficient_permissions"
          ? history === "fresh"
            ? "Groups are for friends: everyone in one has to be your friend."
            : "You can only add your own friends."
          : message || "Could not add them. Try again.",
      );
      setAdding(false);
    }
  };

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent className="sm:max-w-[520px] bg-card/90 border-foreground/10">
        <GlassModalHeader>
          <GlassModalTitle>Add people</GlassModalTitle>
          <GlassModalDescription>
            {peer ? `Bring friends into your conversation with ${peer}.` : "Bring friends into this group."}
          </GlassModalDescription>
        </GlassModalHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}>
          <FriendPicker
            label="Add"
            selected={picked}
            onChange={setPicked}
            excludeIds={members}
            max={Math.max(0, room)}
            autoFocus
          />
          <fieldset className="space-y-2">
            <legend className="mb-2 text-xs font-bold uppercase tracking-wide text-foreground/70">Chat history</legend>
            <RadioGroup
              value={history}
              onValueChange={(value) => {
                setHistory(value as HistoryChoice);
                // a smaller room may no longer fit everyone picked
                setPicked((current) =>
                  current.slice(
                    0,
                    MAX_GROUP_CONVERSATION_MEMBERS - (value === "share" ? members.length : others.length + 1),
                  ),
                );
              }}
              className="gap-2">
              <Label
                htmlFor={`${choiceId}-share`}
                className="flex cursor-pointer items-start gap-3 rounded-md border border-foreground/10 p-3 font-normal has-[[data-state=checked]]:border-[var(--primary)]">
                <RadioGroupItem id={`${choiceId}-share`} value="share" className="mt-0.5" />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">Share the chat history</span>
                  <span className="block text-xs text-foreground/60">
                    {peer
                      ? `They join this conversation and can read everything you and ${peer} have said in it. It becomes a group.`
                      : "They join this conversation and can read everything said in it so far."}
                  </span>
                </span>
              </Label>
              <Label
                htmlFor={`${choiceId}-fresh`}
                className="flex cursor-pointer items-start gap-3 rounded-md border border-foreground/10 p-3 font-normal has-[[data-state=checked]]:border-[var(--primary)]">
                <RadioGroupItem id={`${choiceId}-fresh`} value="fresh" className="mt-0.5" />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">Start a new group</span>
                  <span className="block text-xs text-foreground/60">
                    A new conversation with everyone here and the people you add, from now on. This one stays as it is.
                  </span>
                </span>
              </Label>
            </RadioGroup>
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!picked.length || adding}
              className="bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90">
              {adding ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />}
              {history === "share" ? "Add to conversation" : "Start group"}
            </Button>
          </div>
        </form>
      </GlassModalContent>
    </GlassModal>
  );
}
