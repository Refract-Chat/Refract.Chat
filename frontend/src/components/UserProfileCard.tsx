import { useMemo } from "react";
import { MonitorPlay } from "lucide-react";

import { useCurrentUser } from "../hooks/useCurrentUser";
import { useRelationship } from "../hooks/useFriends";
import { useJoinUserStream } from "../hooks/useJoinUserStream";
import { profileScopeKey } from "../lib/profileStyle";
import { getUsername } from "../lib/userNames";
import { useProfileViewModel, type ProfileActions, type ProfileTabId } from "./profile/model";
import { ProfileFriendControl, ProfileMessageComposer } from "./profile/ProfileControls";
import { ProfileView } from "./profile/ProfileView";
import { usePastedAttachments } from "./PastedAttachments";
import { useCurrentServer } from "../hooks/useSelection";
import { useHasDirectConversation } from "../hooks/useConversations";

interface UserProfileCardProps {
  userId: number;
  /** the server they were clicked in, for their nickname, roles and join date there */
  serverId?: number | null;
  /** prefer the call they were clicked in when joining their stream */
  preferredChannelId?: number;
  /** opens the full profile dialog, at a tab; the card closes itself first */
  onViewFullProfile: (tab?: ProfileTabId) => void;
  /** closes the card once a message sent from it has opened the conversation */
  onClose: () => void;
}

/**
 * The small profile shown by left-clicking someone, with a box to start a
 * direct message. Ctrl+V anywhere in the card attaches copied files and
 * screenshots to it.
 *
 * Separate from the thing that positions it so that every list shows the same
 * card - the member sidebar, a voice channel, the friends list and a message
 * author had all grown their own idea of what clicking a person does.
 */
export function UserProfileCard({
  userId,
  serverId,
  preferredChannelId,
  onViewFullProfile,
  onClose,
}: UserProfileCardProps) {
  const currentServer = useCurrentServer();
  const currentUser = useCurrentUser();
  const { canJoinStream, isJoining, joinStream } = useJoinUserStream(userId, preferredChannelId);
  const model = useProfileViewModel(userId, { serverId: serverId === undefined ? currentServer?.id : serverId });
  const isSelf = currentUser?.id === userId;
  const { isFriend } = useRelationship(userId);
  // bots can't be befriended or messaged directly, so their card offers neither; anyone
  // else only when their settings let you (strangers get the friend control instead)
  const hasConversation = useHasDirectConversation(userId);
  const canMessage = !isSelf && !model?.isBot && (isFriend || !!model?.canMessage || hasConversation);
  const pasted = usePastedAttachments({ disabled: !canMessage });

  const actions = useMemo<ProfileActions>(() => ({ openFullProfile: onViewFullProfile }), [onViewFullProfile]);

  if (!model) return null;

  return (
    <div onPaste={(event) => canMessage && pasted.handlePaste(event)}>
      <ProfileView
        model={model}
        surface="card"
        scope={profileScopeKey(userId)}
        actions={actions}
        className="max-h-[min(80dvh,640px,calc(var(--radix-popover-content-available-height,100dvh)-2px))]"
        scrolls
        controls={{
          topEnd: model.isBot ? undefined : (
            <ProfileFriendControl person={{ id: userId, guid: model.guid }} onNavigate={onClose} />
          ),
          bottom: (
            <>
              {canJoinStream && (
                <button
                  type="button"
                  disabled={isJoining}
                  onClick={() => void joinStream().then((joined) => joined && onClose())}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-2 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-wait disabled:opacity-60">
                  <MonitorPlay size={15} aria-hidden="true" />
                  {isJoining ? "Joining stream…" : "Join stream"}
                </button>
              )}
              {canMessage && (
                <ProfileMessageComposer
                  person={{ id: userId, guid: model.guid }}
                  username={getUsername(model)}
                  pasted={pasted}
                  onSent={onClose}
                />
              )}
              <button
                type="button"
                onClick={() => onViewFullProfile()}
                className="w-full rounded-lg bg-foreground/10 py-2 text-xs font-medium text-foreground transition-colors hover:bg-foreground/15">
                View full profile
              </button>
            </>
          ),
        }}
      />
    </div>
  );
}
