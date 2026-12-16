import { useState } from "react";
import { RefractLoader } from "../LoadingStates";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useConversationPane } from "../../hooks/useConversationPane";
import { useHoldOpenChannel } from "../../hooks/useMessages";
import { usePaneNsfwGate } from "../../hooks/useNsfwGate";
import { ConversationScope } from "../../hooks/useSelection";
import { ChannelHeader, type ChannelHeaderAlongside } from "../ChannelHeader";
import { ChannelView } from "../ChannelView";
import { NsfwChannelWarning } from "../NsfwChannelWarning";

export function SplitConversation({
  channelId,
  serverId = null,
  server,
  onClose,
}: { channelId: number; serverId?: number | null } & ChannelHeaderAlongside) {
  const currentUser = useCurrentUser();
  const { channel, conversationScope, waiting, failed, retry } = useConversationPane(channelId, serverId);
  // its own consent to an 18+ warning, and its messages once there is no warning in the way
  const nsfw = usePaneNsfwGate(channel);
  useHoldOpenChannel(channelId, !!channel && !nsfw.blocked);
  const [showMembers, setShowMembers] = useState(false);
  if (!channel) {
    // every state keeps a header so the pane can still be closed
    const header = <ChannelHeader alongside={{ onClose }} />;
    if (waiting)
      return (
        <>
          {header}
          <p className="flex items-center gap-2 p-6 text-muted-foreground" role="status">
            <RefractLoader size={16} className="text-primary" />
            Loading this conversation...
          </p>
        </>
      );
    if (failed)
      return (
        <>
          {header}
          <div className="p-6">
            <p>We couldn't load this server. Check the connection and try again.</p>
            <button type="button" className="shell-page-button mt-3" onClick={retry}>
              Retry
            </button>
          </div>
        </>
      );
    return (
      <>
        {header}
        <p className="p-6">This conversation is no longer available.</p>
      </>
    );
  }
  const name =
    channel.name ||
    channel.members
      ?.filter((member) => member.userId !== currentUser?.id)
      .map((member) => member.user?.displayName || member.user?.username || "Unknown user")
      .join(", ") ||
    "Conversation";
  return (
    <ConversationScope value={conversationScope}>
      {nsfw.blocked ? (
        <NsfwChannelWarning onAccept={nsfw.accept} onBack={onClose} />
      ) : (
        <ChannelView
          channelId={channelId}
          channelName={name}
          channelType={channel.type}
          showMembers={showMembers}
          onToggleMembers={() => setShowMembers((value) => !value)}
          alongside={{ server, onClose }}
        />
      )}
    </ConversationScope>
  );
}
