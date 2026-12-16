import { useEffect, useMemo, useRef, useState } from "react";
import { Ban, MessageCircle, ShieldOff, UserMinus } from "lucide-react";
import { displayUserAddress, isApiErrorResponse } from "@refract-chat/sdk";
import { toast } from "sonner";

import { GlassModal, GlassModalContent, GlassModalDescription, GlassModalTitle } from "./ui/glass-modal";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useRelationship } from "../hooks/useFriends";
import { friendActions } from "../lib/friendActions";
import { profileScopeKey } from "../lib/profileStyle";
import { getUsername } from "../lib/userNames";
import { requestComposerFocus } from "../lib/composerFocus";
import { useProfileViewModel, type ProfileActions, type ProfileTabId } from "./profile/model";
import { ProfileFriendControl, ProfileNoteControl } from "./profile/ProfileControls";
import { ProfileView } from "./profile/ProfileView";
import { useCurrentServer } from "../hooks/useSelection";
import { selectionStore } from "../lib/stores/selectionStore";
import { conversationActions } from "../lib/conversationActions";
import { useHasDirectConversation } from "../hooks/useConversations";

interface UserProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: number | null;
  /** the server it was opened from, for nickname, roles and join date there */
  serverId?: number | null;
  /** the tab to open at, e.g. mutual servers from the card's summary */
  initialTab?: ProfileTabId;
}

/**
 * The full profile: everything the card shows, plus about me, and the
 * servers and friends you have in common, in tabs. Choosing a mutual friend
 * opens theirs in the same dialog.
 */
export function UserProfileDialog({ open, onOpenChange, userId, serverId, initialTab }: UserProfileDialogProps) {
  const currentServer = useCurrentServer();
  const { selectServer } = selectionStore;
  const { createPrivateChannel } = conversationActions;
  const { removeFriend, blockUser, unblockUser } = friendActions;
  const currentUser = useCurrentUser();

  // a mutual friend opens in place; reopening the dialog starts from whoever was asked for
  const [viewingId, setViewingId] = useState<number | null>(userId);
  const leftForConversation = useRef(false);
  const [openingMessage, setOpeningMessage] = useState(false);
  const messageRequest = useRef(0);
  useEffect(() => {
    messageRequest.current++;
    setOpeningMessage(false);
  }, [open, viewingId]);
  useEffect(() => {
    if (open) setViewingId(userId);
  }, [open, userId]);

  const model = useProfileViewModel(viewingId, { serverId: serverId === undefined ? currentServer?.id : serverId });
  const { isFriend, isBlocked } = useRelationship(viewingId);
  const hasConversation = useHasDirectConversation(viewingId);

  const actions = useMemo<ProfileActions>(
    () => ({
      openServer: (id) => {
        onOpenChange(false);
        selectServer(id);
      },
      openUser: (id) => setViewingId(id),
    }),
    [onOpenChange, selectServer],
  );

  if (!model || viewingId === null) return null;

  const isSelf = currentUser?.id === viewingId;

  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent
        className="profile-dialog flex max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-[600px] flex-col gap-0 overflow-hidden rounded-2xl border border-foreground/10 p-0 shadow-2xl sm:rounded-lg sm:max-w-[600px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
        // leaving for the conversation: the caret belongs in its message box,
        // not back on whatever opened this dialog
        onCloseAutoFocus={(event) => {
          if (!leftForConversation.current) return;
          leftForConversation.current = false;
          event.preventDefault();
        }}>
        <GlassModalTitle className="sr-only">{`${model.name}'s profile`}</GlassModalTitle>
        <GlassModalDescription className="sr-only">{`@${displayUserAddress(model.username)}`}</GlassModalDescription>

        <ProfileView
          key={viewingId}
          model={model}
          surface="full"
          scope={profileScopeKey(viewingId)}
          actions={actions}
          initialTab={viewingId === userId ? initialTab : undefined}
          scrolls
          className="min-h-0 flex-1 [&>.profile-controls[data-placement=top-end]]:right-14"
          controls={{
            topEnd: model.isBot ? undefined : (
              <ProfileFriendControl
                person={{ id: viewingId, guid: model.guid }}
                onNavigate={() => onOpenChange(false)}
              />
            ),
          }}
        />

        {/* outside the profile, so its CSS cannot cover or restyle them */}
        {!isSelf && (
          <footer className="shrink-0 space-y-2 border-t border-foreground/10 bg-popover/95 px-3 py-2 sm:space-y-3 sm:px-5 sm:py-4">
            <ProfileNoteControl userId={viewingId} />
            <div className="flex min-w-0 gap-2 sm:gap-3">
              {/* bots can't be messaged directly, nor anyone whose settings don't let you (the friend control above is for them) */}
              {model.isBot || !(isFriend || model.canMessage || hasConversation) ? null : isBlocked ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="min-w-0 flex-1">
                      <button
                        type="button"
                        disabled
                        className="flex min-h-11 w-full cursor-not-allowed items-center justify-center gap-2 rounded-md bg-indigo-600/30 px-3 py-2 text-sm font-medium text-foreground/40 sm:min-h-0 sm:px-4">
                        <MessageCircle size={16} className="shrink-0" />
                        <span className="truncate">
                          Message <span className="sr-only sm:not-sr-only">@{getUsername(model)}</span>
                        </span>
                      </button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="border-border bg-popover text-popover-foreground">
                    Unblock them to send a message
                  </TooltipContent>
                </Tooltip>
              ) : (
                <button
                  type="button"
                  disabled={openingMessage}
                  onClick={async () => {
                    const request = ++messageRequest.current;
                    setOpeningMessage(true);
                    try {
                      const channelId = await createPrivateChannel([{ id: viewingId, guid: model.guid }]);
                      if (channelId === null || request !== messageRequest.current) return;
                      leftForConversation.current = true;
                      requestComposerFocus(channelId);
                      onOpenChange(false);
                    } catch (error) {
                      if (request !== messageRequest.current) return;
                      toast.error(
                        isApiErrorResponse(error) && error.message
                          ? error.message
                          : `Could not open your conversation with ${displayUserAddress(model.username)}.`,
                      );
                    } finally {
                      if (request === messageRequest.current) setOpeningMessage(false);
                    }
                  }}
                  className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-700 sm:min-h-0 sm:px-4">
                  <MessageCircle size={16} className="shrink-0" />
                  <span className="truncate">
                    Message <span className="sr-only sm:not-sr-only">@{getUsername(model)}</span>
                  </span>
                </button>
              )}

              {isFriend && (
                <button
                  type="button"
                  onClick={() => void removeFriend(viewingId)}
                  className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/10 sm:min-h-0 sm:px-4">
                  <UserMinus size={16} />
                  <span className="sr-only sm:not-sr-only">Remove friend</span>
                </button>
              )}

              {isBlocked ? (
                <button
                  type="button"
                  onClick={() => void unblockUser({ id: viewingId, guid: model.guid })}
                  className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/10 sm:min-h-0 sm:px-4">
                  <ShieldOff size={16} />
                  <span className="sr-only sm:not-sr-only">Unblock</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void blockUser({ id: viewingId, guid: model.guid })}
                  className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md border border-red-500/30 bg-red-600/20 px-3 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-600/30 sm:min-h-0 sm:px-4">
                  <Ban size={16} />
                  <span className="sr-only sm:not-sr-only">Block</span>
                </button>
              )}
            </div>
          </footer>
        )}
      </GlassModalContent>
    </GlassModal>
  );
}
