import { useRef, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { api, IMessage, IMessageServerInvite, toApiErrorResponse } from "@refract-chat/sdk";

import { Button } from "./ui/button";
import { ServerGlyph } from "./ServerGlyph";
import { getAssetUrl } from "../lib/media";
import { messageActions } from "../lib/messageActions";
import { useUserLookup } from "../hooks/useUsers";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useServers } from "../hooks/useServers";
import { selectionStore } from "../lib/stores/selectionStore";
import { serverStore } from "../lib/stores/serverStore";
import { messageStore } from "../lib/stores/messageStore";
import { getUserDisplayName } from "../lib/userNames";

function describeAnswerError(error: unknown, serverName: string): string {
  const { code, message } = toApiErrorResponse(error);
  switch (code) {
    case "invite_not_found":
      return "That invite has already been answered.";
    case "invite_no_longer_valid":
      return "That invite is no longer valid.";
    case "user_banned":
      return `You are banned from ${serverName}.`;
    default:
      return message || "Something went wrong. Try again.";
  }
}

/**
 * The card a server invite message shows instead of its text.
 *
 * Its recipient can accept or decline it while it is pending; afterwards both
 * people see how it ended. The message's text is kept as the fallback for
 * notifications, replies and forwards, where there is no room for a card.
 */
export function ServerInviteCard({ message, invite }: { message: IMessage; invite: IMessageServerInvite }) {
  const { selectServer } = selectionStore;
  const servers = useServers();
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const [answering, setAnswering] = useState<"accept" | "decline" | null>(null);
  const [failedBanner, setFailedBanner] = useState<string | null>(null);
  const pending = useRef(false);

  const serverName = invite.serverName ?? "a server that no longer exists";
  const isInviter = currentUser?.id === invite.inviterId;
  const isRecipient = currentUser?.id === invite.inviteeId;
  const inviter = getUser(invite.inviterId) ?? message.author;
  const invitee = invite.inviteeId ? getUser(invite.inviteeId) : undefined;
  const inviterName = inviter ? getUserDisplayName(inviter) : "Someone";
  const inviteeName = invitee ? getUserDisplayName(invitee) : undefined;
  const canOpen = servers.some((server) => server.id === invite.serverId);

  const answer = async (choice: "accept" | "decline") => {
    if (invite.id === null || !isRecipient || invite.status !== "pending" || pending.current) return;
    const generation = messageStore.generation();
    const isCurrent = () => generation === messageStore.generation();
    pending.current = true;
    setAnswering(choice);
    try {
      const res =
        choice === "accept" ? await api.server.acceptInvite(invite.id) : await api.server.declineInvite(invite.id);
      if (!isCurrent()) return;
      // the socket says the same moments later; this saves the wait
      if (res.invite) messageActions.applyInvite(message.id, res.invite);
      if (choice === "accept") {
        // Federation joins create local server/channel copies. Refresh even if
        // their socket announcement is delayed or this connection dropped.
        await serverStore.refresh();
        if (isCurrent()) toast.success(`You joined ${serverName}`);
      }
    } catch (error) {
      if (isCurrent()) toast.error(describeAnswerError(error, serverName));
    } finally {
      pending.current = false;
      setAnswering(null);
    }
  };

  const headline = isInviter ? `You invited ${inviteeName ?? "them"} to join` : `${inviterName} invited you to join`;
  const banner = getAssetUrl(invite.serverBanner ?? null);
  const showBanner = !!banner && banner !== failedBanner;

  return (
    <div className="mt-1 w-full max-w-sm overflow-hidden rounded-xl border border-white/15 bg-white/5">
      {showBanner && (
        // decorative: the server's name is on the card
        <img
          src={banner}
          alt=""
          data-testid="server-invite-banner"
          className="block aspect-[3/1] w-full object-cover"
          onError={() => setFailedBanner(banner)}
        />
      )}
      <div className="p-3">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-white/50">{headline}</p>

        <div className="mt-2 flex items-center gap-3">
          <ServerGlyph name={serverName} icon={invite.serverIcon} className="size-10 rounded-xl text-sm" />
          <span className="min-w-0 flex-1 truncate font-semibold text-white">{serverName}</span>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2 text-xs text-white/50">
          {invite.status === "pending" && isRecipient && invite.id !== null && (
            <>
              <Button size="sm" variant="ghost" disabled={answering !== null} onClick={() => void answer("decline")}>
                {answering === "decline" ? <Loader2 className="animate-spin" /> : <X />}
                Decline
              </Button>
              <Button size="sm" disabled={answering !== null} onClick={() => void answer("accept")}>
                {answering === "accept" ? <Loader2 className="animate-spin" /> : <Check />}
                Accept
              </Button>
            </>
          )}

          {invite.status === "pending" && isInviter && <span>Waiting for a reply</span>}

          {invite.status === "accepted" && (
            <>
              <span className="mr-auto flex items-center gap-1 text-emerald-400">
                <Check size={14} />
                Accepted
              </span>
              {isRecipient && canOpen && (
                <Button size="sm" variant="ghost" className="text-white" onClick={() => selectServer(invite.serverId)}>
                  Open server
                </Button>
              )}
            </>
          )}

          {invite.status === "declined" && <span className="mr-auto">Declined</span>}

          {invite.status === "cancelled" && <span className="mr-auto">This invite is no longer valid</span>}
        </div>
      </div>
    </div>
  );
}
