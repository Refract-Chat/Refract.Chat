import { useEffect, useRef, useState, type ReactNode } from "react";
import { Clock, Pencil, UserCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { displayUserAddress, api, isApiErrorResponse, MAX_PEER_NOTE_LENGTH } from "@refract-chat/sdk";

import { usePeerSettings } from "../../hooks/usePeerSettings";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useRelationship } from "../../hooks/useFriends";
import { friendActions } from "../../lib/friendActions";
import { openUserSettings } from "../SettingsDialog";
import { PastedAttachmentChips, type usePastedAttachments } from "../PastedAttachments";
import { MessageInput } from "../MessageInput";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { requestComposerFocus } from "../../lib/composerFocus";
import { conversationActions, type Person } from "../../lib/conversationActions";
import { selectionStore } from "../../lib/stores/selectionStore";

/*
 * Controls laid over a profile. They sit outside the profile's scope, so its
 * CSS cannot hide, cover or restyle them: whatever someone does to their
 * profile, you can still message, friend or block them from it.
 */

const failure = (error: unknown, fallback: string) =>
  toast.error(isApiErrorResponse(error) && error.message ? error.message : fallback);

function ControlButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="profile-control-button"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="border border-border bg-popover text-popover-foreground">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** add them as a friend, answer their request, or - on your own profile - edit it */
export function ProfileFriendControl({ person, onNavigate }: { person: Person; onNavigate?: () => void }) {
  const userId = person.id;
  const { isFriend, isBlocked, incomingRequest: incoming, outgoingRequest } = useRelationship(userId);
  const { sendFriendRequest, acceptFriendRequest } = friendActions;
  const currentUser = useCurrentUser();
  const [busy, setBusy] = useState(false);

  if (!currentUser) return null;
  if (currentUser.id === userId) {
    return (
      <ControlButton
        label="Edit profile"
        onClick={() => {
          onNavigate?.();
          openUserSettings("profile");
        }}>
        <Pencil size={15} />
      </ControlButton>
    );
  }

  if (isBlocked) return null;
  if (isFriend) {
    return (
      <ControlButton label="Friends" disabled>
        <UserCheck size={15} />
      </ControlButton>
    );
  }

  if (incoming) {
    return (
      <ControlButton
        label="Accept friend request"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          acceptFriendRequest(incoming.id)
            .catch((error) => failure(error, "Could not accept the friend request."))
            .finally(() => setBusy(false));
        }}>
        <UserCheck size={15} />
      </ControlButton>
    );
  }
  if (outgoingRequest) {
    return (
      <ControlButton label="Friend request sent" disabled>
        <Clock size={15} />
      </ControlButton>
    );
  }

  return (
    <ControlButton
      label="Add friend"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        sendFriendRequest(person)
          .then(() => toast.success("Friend request sent"))
          .catch((error) => failure(error, "Could not send the friend request."))
          .finally(() => setBusy(false));
      }}>
      <UserPlus size={15} />
    </ControlButton>
  );
}

/**
 * The box at the foot of the card for starting a direct message. The card
 * owns the pasted files, so Ctrl+V anywhere in it attaches copied files and
 * screenshots here.
 *
 * Sending first and opening the conversation after means a failure keeps the
 * draft here; the channel is only opened once the message is in it.
 */
export function ProfileMessageComposer({
  person,
  username,
  pasted,
  onSent,
}: {
  person: Person;
  username: string;
  pasted: ReturnType<typeof usePastedAttachments>;
  onSent: () => void;
}) {
  const { selectServer, selectChannel } = selectionStore;
  const { getOrCreatePrivateChannel } = conversationActions;
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const { attachments } = pasted;

  const send = async () => {
    const content = draft.trim();
    if ((!content && attachments.length === 0) || isSending) return;
    setIsSending(true);
    setSendError(null);
    try {
      const channelId = await getOrCreatePrivateChannel([person]);
      if (channelId === null) throw new Error("no direct message channel");
      const mediaIds = await pasted.upload();
      await api.message.sendMessage({ channelId, content, mediaIds });
      pasted.clear();
      setDraft("");
      selectServer(null);
      selectChannel(channelId, { refreshHistory: true });
      // carry on typing in the conversation just opened
      requestComposerFocus(channelId);
      onSent();
    } catch (error) {
      const message = isApiErrorResponse(error) ? error.message : (error as { message?: unknown })?.message;
      setSendError(typeof message === "string" && message ? message : "Could not send that message.");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="profile-message-composer">
      <PastedAttachmentChips attachments={attachments} onRemove={pasted.remove} disabled={isSending} className="mb-2" />
      <div className="relative">
        <MessageInput
          value={draft}
          onChange={(value) => {
            setDraft(value);
            setSendError(null);
            pasted.clearRejection();
          }}
          onSend={() => void send()}
          onFileSelect={pasted.add}
          onRemoveLastAttachment={attachments.length ? () => pasted.remove(attachments.length - 1) : undefined}
          disabled={isSending}
          canSend={draft.trim().length > 0 || attachments.length > 0}
          channel={null}
          allowCommands={false}
          placeholder={`Message @${displayUserAddress(username)}`}
          sendLabel={`Send a direct message to ${displayUserAddress(username)}`}
        />
      </div>
      {(sendError || pasted.rejection) && (
        <p className="mt-1.5 text-[10px] text-red-400">{sendError || pasted.rejection}</p>
      )}
    </div>
  );
}

/**
 * Your private note about someone, saved as you stop typing. Only you see it;
 * it lives with your other per-person settings.
 */
export function ProfileNoteControl({ userId }: { userId: number }) {
  const { peerSettings, setPeerNote } = usePeerSettings();
  const saved = peerSettings[userId]?.note ?? "";
  const [note, setNote] = useState(saved);
  const [saving, setSaving] = useState(false);
  const editing = useRef(false);

  // follow changes made elsewhere, such as another device, unless mid-edit
  useEffect(() => {
    if (!editing.current) setNote(saved);
  }, [saved]);

  const save = async () => {
    editing.current = false;
    if (note.trim() === saved.trim()) return;
    setSaving(true);
    try {
      await setPeerNote(userId, note);
    } finally {
      setSaving(false);
    }
  };

  return (
    <label className="profile-note block">
      <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
        Note <span className="font-normal normal-case tracking-normal">(only you can see this)</span>
      </span>
      <textarea
        value={note}
        maxLength={MAX_PEER_NOTE_LENGTH}
        onChange={(event) => {
          editing.current = true;
          setNote(event.target.value);
        }}
        onBlur={() => void save()}
        placeholder="Click to add a note"
        rows={2}
        aria-busy={saving}
        className="w-full resize-none rounded-md border border-transparent bg-transparent px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/60 hover:border-border focus:border-ring/50 focus:outline-none"
      />
    </label>
  );
}
