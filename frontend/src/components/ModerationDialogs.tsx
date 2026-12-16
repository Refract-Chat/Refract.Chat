import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, isApiErrorResponse, MAX_NOTICE_LENGTH, MAX_BAN_NOTE_LENGTH } from "@refract-chat/sdk";

import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Textarea } from "./ui/textarea";
import { UserAvatar } from "./UserAvatar";

interface ModerationTarget {
  serverId: number;
  userId: number;
  /** how the API names them */
  userGuid: string;
  username: string;
}

export type ModerationRequest =
  | ({ kind: "timeout" } & ModerationTarget)
  | ({ kind: "voice_kick"; channelId: number; channelName: string } & ModerationTarget)
  | ({ kind: "kick" } & ModerationTarget)
  | ({ kind: "ban" } & ModerationTarget);

let showRequest: ((request: ModerationRequest) => void) | null = null;

/**
 * Open a moderation dialog from anywhere: a right-click menu, a message menu.
 *
 * Shaped like sonner's `toast()` - callers need no provider, and the single
 * `<ModerationDialogs />` mounted beside the app's bridges renders it.
 */
export function openModeration(request: ModerationRequest) {
  showRequest?.(request);
}

const TIMEOUT_DURATIONS = [
  { label: "60 seconds", seconds: 60 },
  { label: "5 minutes", seconds: 5 * 60 },
  { label: "10 minutes", seconds: 10 * 60 },
  { label: "1 hour", seconds: 60 * 60 },
  { label: "1 day", seconds: 24 * 60 * 60 },
  { label: "1 week", seconds: 7 * 24 * 60 * 60 },
];

const DEFAULT_DURATION = 10 * 60;
const MAX_MESSAGE_LENGTH = MAX_NOTICE_LENGTH;
export { MAX_BAN_NOTE_LENGTH } from "@refract-chat/sdk";

const COPY = {
  timeout: {
    title: (name: string) => `Time out ${name}`,
    body: "They can still read, but cannot send messages, react, or join voice until it ends. They are taken out of any call they are in.",
    confirm: "Time out",
    done: (name: string) => `${name} is timed out`,
  },
  voice_kick: {
    title: (name: string) => `Disconnect ${name}`,
    body: "They are removed from the call, and can rejoin whenever they like.",
    confirm: "Disconnect",
    done: (name: string) => `${name} was disconnected`,
  },
  kick: {
    title: (name: string) => `Kick ${name}`,
    body: "They are removed from the server, and can be invited back or join again through an invite.",
    confirm: "Kick",
    done: (name: string) => `${name} was kicked`,
  },
  ban: {
    title: (name: string) => `Ban ${name}`,
    body: "They are removed from the server and cannot rejoin until the ban runs out or is lifted in Server Settings, under Bans.",
    confirm: "Ban",
    done: (name: string) => `${name} was banned`,
  },
} as const;

/**
 * Kicking goes through the server endpoint, which takes no note - so the
 * dialog does not offer one rather than quietly dropping what was typed.
 */
const SUPPORTS_MESSAGE: Record<ModerationRequest["kind"], boolean> = {
  timeout: true,
  voice_kick: true,
  kick: false,
  ban: true,
};

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export const BAN_LENGTHS: readonly { label: string; value: number | null }[] = [
  { label: "Permanent", value: null },
  { label: "1 hour", value: HOUR },
  { label: "1 day", value: DAY },
  { label: "7 days", value: 7 * DAY },
  { label: "30 days", value: 30 * DAY },
];

export const HIDE_MESSAGE_OPTIONS: readonly { label: string; value: number | "all" | null }[] = [
  { label: "Nothing", value: null },
  { label: "Last hour", value: HOUR },
  { label: "Last 24 hours", value: DAY },
  { label: "Last 7 days", value: 7 * DAY },
  { label: "All of them", value: "all" },
];

/** a row of mutually exclusive choices, like the timeout lengths */
export function ChoiceGrid<T extends string | number | null>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  options: readonly { label: string; value: T }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <span className="text-sm text-foreground/70">{label}</span>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-3 gap-2">
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            onClick={() => onChange(option.value)}
            className={`rounded-md border px-2 py-1.5 text-xs transition-colors ${
              value === option.value
                ? "border-primary bg-primary/20 text-foreground"
                : "border-foreground/10 text-foreground/60 hover:bg-foreground/5"
            }`}>
            {option.label}
          </button>
        ))}
      </div>
      {hint ? <p className="text-xs text-foreground/45">{hint}</p> : null}
    </div>
  );
}

/** The timeout, disconnect, kick and ban dialogs, opened through `openModeration`. */
export function ModerationDialogs() {
  const [request, setRequest] = useState<ModerationRequest | null>(null);
  const [duration, setDuration] = useState(DEFAULT_DURATION);
  const [includeMessage, setIncludeMessage] = useState(false);
  const [message, setMessage] = useState("");
  // bans only: kept for the other moderators, never shown to the banned user
  const [note, setNote] = useState("");
  const [banLength, setBanLength] = useState<number | null>(null);
  const [hideMessages, setHideMessages] = useState<number | "all" | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    showRequest = (next) => {
      // every opening starts clean, so a message typed for one person never
      // carries over to the next
      setDuration(DEFAULT_DURATION);
      setIncludeMessage(false);
      setMessage("");
      setNote("");
      setBanLength(null);
      setHideMessages(null);
      setRequest(next);
    };
    return () => {
      showRequest = null;
    };
  }, []);

  const close = () => {
    if (!isSubmitting) setRequest(null);
  };

  const submit = async () => {
    if (!request) return;
    const text = includeMessage ? message.trim() || null : null;

    setIsSubmitting(true);
    try {
      if (request.kind === "timeout") {
        await api.moderation.timeoutMember(request.serverId, request.userGuid, duration, text);
      } else if (request.kind === "voice_kick") {
        await api.moderation.disconnectFromVoice(request.channelId, request.userGuid, text);
      } else if (request.kind === "kick") {
        await api.server.kickMember(request.serverId, request.userGuid);
      } else {
        await api.moderation.banMember(request.serverId, request.userGuid, {
          message: text,
          note: note.trim() || null,
          durationSeconds: banLength,
          hideMessagesSeconds: hideMessages,
        });
      }
      toast.success(COPY[request.kind].done(request.username));
      setRequest(null);
    } catch (error) {
      toast.error(isApiErrorResponse(error) && error.message ? error.message : "That did not work. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const copy = request ? COPY[request.kind] : null;
  const canSendMessage = request ? SUPPORTS_MESSAGE[request.kind] : false;
  const messageMissing = canSendMessage && includeMessage && message.trim().length === 0;

  return (
    <GlassModal open={request !== null} onOpenChange={(open) => !open && close()}>
      <GlassModalContent className="max-w-md">
        {request && copy && (
          <>
            <GlassModalHeader>
              <GlassModalTitle>{copy.title(request.username)}</GlassModalTitle>
            </GlassModalHeader>

            <div className="flex items-center gap-3">
              <UserAvatar
                userId={request.userId}
                name={request.username}
                size="md"
                avatarClassName="w-10 h-10 border border-foreground/10"
              />
              <p className="text-sm text-foreground/60">
                {request.kind === "voice_kick" ? `${copy.body} (${request.channelName})` : copy.body}
              </p>
            </div>

            {request.kind === "timeout" && (
              <div role="radiogroup" aria-label="Timeout length" className="grid grid-cols-3 gap-2">
                {TIMEOUT_DURATIONS.map((option) => (
                  <button
                    key={option.seconds}
                    type="button"
                    role="radio"
                    aria-checked={duration === option.seconds}
                    onClick={() => setDuration(option.seconds)}
                    className={`rounded-md border px-2 py-1.5 text-xs transition-colors ${
                      duration === option.seconds
                        ? "border-primary bg-primary/20 text-foreground"
                        : "border-foreground/10 text-foreground/60 hover:bg-foreground/5"
                    }`}>
                    {option.label}
                  </button>
                ))}
              </div>
            )}

            {canSendMessage && (
              <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground/70">
                <Checkbox checked={includeMessage} onCheckedChange={(next) => setIncludeMessage(next === true)} />
                Send them a message
              </label>
            )}

            {canSendMessage && includeMessage && (
              <div className="space-y-1">
                <Textarea
                  aria-label="Message to send them"
                  value={message}
                  maxLength={MAX_MESSAGE_LENGTH}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="They will see this in a popup, next time they are online if not now."
                  autoFocus
                />
                <p className="text-right text-xs text-foreground/40">
                  {message.length}/{MAX_MESSAGE_LENGTH}
                </p>
              </div>
            )}

            {request.kind === "ban" && (
              <>
                <ChoiceGrid
                  label="How long"
                  options={BAN_LENGTHS}
                  value={banLength}
                  onChange={(value) => setBanLength(value as number | null)}
                />
                <ChoiceGrid
                  label="Hide their messages from"
                  hint="Hidden messages stay in the log, collapsed. Anyone can click to show one."
                  options={HIDE_MESSAGE_OPTIONS}
                  value={hideMessages}
                  onChange={(value) => setHideMessages(value)}
                />
              </>
            )}

            {request.kind === "ban" && (
              <div className="space-y-1">
                <label htmlFor="ban-note" className="text-sm text-foreground/70">
                  Note for moderators <span className="text-foreground/40">(optional, they never see it)</span>
                </label>
                <Textarea
                  id="ban-note"
                  value={note}
                  maxLength={MAX_BAN_NOTE_LENGTH}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Why, and anything to know if they appeal. You can edit it later under Bans."
                />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={close} disabled={isSubmitting}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void submit()} disabled={isSubmitting || messageMissing}>
                {copy.confirm}
              </Button>
            </div>
          </>
        )}
      </GlassModalContent>
    </GlassModal>
  );
}
