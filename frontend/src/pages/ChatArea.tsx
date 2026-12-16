import { useVoiceSelection } from "../hooks/useVoiceSelection";
import { lazy, Suspense, useState, useEffect, useRef } from "react";

import { ChannelType, IChannel } from "@refract-chat/sdk";

import { ChannelView } from "../components/ChannelView";
import { SettingsDialog } from "../components/SettingsDialog";
import { InstanceManageDialog } from "../components/InstanceManageDialog";
import { CreateServerDialog } from "../components/CreateServerDialog";
import { JoinServerDialog } from "../components/invites/JoinServerDialog";
import { LoadFailureView } from "../components/LoadFailureView";
import { MessageListSkeleton } from "../components/LoadingStates";
import { AppLoading } from "../components/AppLoading";
import { NsfwChannelWarning } from "../components/NsfwChannelWarning";

import { useOpenChannelNsfwGate } from "../hooks/useNsfwGate";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { serverActions } from "../lib/serverActions";
import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useServerChannels } from "../hooks/useChannels";
import { useConversationIds } from "../hooks/useConversations";
import { useSelectedServerId, useSelectedChannelId, useCurrentChannel } from "../hooks/useSelection";
import { useServerLoad, useStartupStatus } from "../hooks/useAppStatus";
import { channelStore } from "../lib/stores/channelStore";
import { selectionStore } from "../lib/stores/selectionStore";
import { appStore } from "../lib/stores/appStore";
import { usePermissions } from "../hooks/usePermissions";
import { getPrivateChannelDisplayName } from "../lib/channelNames";

const ModernShell = lazy(() => import("../components/shell/ModernShell"));

export default function ChatArea() {
  const { hasChannelPermission } = usePermissions();
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const currentChannel = useCurrentChannel();
  // the open channel's 18+ warning; DataBootstrap opens its messages once it is accepted
  const { blocked: nsfwChannelBlocked, accept: acceptNsfwChannel } = useOpenChannelNsfwGate(currentChannel);
  const { selectServer, selectChannel } = selectionStore;
  const { loading: isLoadingInitialData, error: initialDataError } = useStartupStatus();
  const retryInitialDataLoad = appStore.startup.retry;
  const { loading: isLoadingServerData, error: serverDataError } = useServerLoad();
  const retryServerDataLoad = appStore.serverLoad.retry;
  const conversationIds = useConversationIds();
  const serverChannels = useServerChannels(selectedServerId);
  const currentUser = useCurrentUser();
  const { joinRTC, leaveRTC, connectedChannelId, userLeftChannelId } = useLivekit();
  const { preferences } = usePreferences();

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isInstanceManageOpen, setIsInstanceManageOpen] = useState(false);
  const [isCreateServerDialogOpen, setIsCreateServerDialogOpen] = useState(false);
  const [isJoinServerDialogOpen, setIsJoinServerDialogOpen] = useState(false);
  const [isMemberSidebarOpen, setIsMemberSidebarOpen] = useState(true);
  const isHomeView = selectedServerId === null;

  // Check if current channel is a voice channel
  const isVoiceChannel = currentChannel?.type === ChannelType.SERVER_VOICE;
  const isPrivateChannel = currentChannel?.type === ChannelType.PRIVATE;

  const getPrivateDisplayName = (channel: IChannel) => {
    if (channel.type !== ChannelType.PRIVATE) {
      return channel.name || "general";
    }
    return getPrivateChannelDisplayName(channel, currentUser?.id);
  };

  // Losing access to the channel you are talking in - made private, a role
  // taken away - drops it from the list; leave the call rather than stay in a
  // room you can no longer see. The list is identified by its channels' own
  // server rather than the selection, which changes before the list does.
  //
  // The same server is shown in the shell as the one your call is in, which is
  // why it is also kept as state: the list read here is the open server's,
  // so this is the one place that saw where the call started.
  const callServerId = useRef<number | null>(null);
  const [voiceServerId, setVoiceServerId] = useState<number | null>(null);
  useEffect(() => {
    if (connectedChannelId === null) {
      callServerId.current = null;
      setVoiceServerId(null);
      return;
    }
    const listServerId = serverChannels[0]?.serverId ?? null;
    if (serverChannels.some((channel) => channel.id === connectedChannelId)) {
      callServerId.current = listServerId;
      setVoiceServerId(listServerId);
    } else if (conversationIds.includes(connectedChannelId)) {
      // a private call belongs to no server
      callServerId.current = null;
      setVoiceServerId(null);
    } else {
      // A call joined in a server that is not the open one (the desktop app's local control joins
      // without opening anything): its channel is in that server's held list, not this one's, and
      // the open server's list never having it is no loss of access
      const heldServerId = channelStore.serverOf(connectedChannelId);
      if (heldServerId !== undefined) {
        callServerId.current = heldServerId;
        setVoiceServerId(heldServerId);
      } else if (listServerId !== null && listServerId === callServerId.current) {
        leaveRTC();
      }
    }
  }, [serverChannels, conversationIds, connectedChannelId, leaveRTC]);

  // Not being allowed to connect is known from the member's roles, so don't
  // ask for a token only to be refused: the voice view explains instead.
  const canJoinSelectedVoice = selectedChannelId !== null && hasChannelPermission("connect", selectedChannelId);

  useVoiceSelection(
    selectedChannelId,
    isVoiceChannel && !isPrivateChannel && canJoinSelectedVoice && !nsfwChannelBlocked,
    connectedChannelId,
    userLeftChannelId,
    joinRTC,
  );

  const handleCreateServer = async (name: string) => {
    const newServer = await serverActions.createServer(name);
    if (newServer) {
      selectServer(newServer.id);
    }
  };

  const handleChannelSelect = (channelId: number) => {
    selectChannel(channelId);

    // A click can rejoin after leaving, being moved, or a failed connection.
    // Selecting the same id does not trigger navigation-based auto-join.
    if (userLeftChannelId === channelId || (selectedChannelId === channelId && connectedChannelId !== channelId)) {
      const channel = serverChannels.find((c) => c.id === channelId);
      if (
        channel?.type === ChannelType.SERVER_VOICE &&
        hasChannelPermission("connect", channelId) &&
        (!channel.isNsfw || preferences.alwaysShowNsfwChannels)
      ) {
        joinRTC(channelId);
      }
    }
  };

  // Get the current channel display name
  const channelDisplayName = currentChannel
    ? currentChannel.type === ChannelType.PRIVATE
      ? getPrivateDisplayName(currentChannel)
      : currentChannel.name || "general"
    : "general";

  const renderContentPane = () => {
    if (nsfwChannelBlocked)
      return (
        <NsfwChannelWarning key={selectedChannelId} onAccept={acceptNsfwChannel} onBack={() => selectChannel(null)} />
      );
    if (!isHomeView && serverDataError) {
      return (
        <LoadFailureView
          title="Couldn't load this server"
          description={serverDataError}
          onRetry={retryServerDataLoad}
          className="flex-1"
        />
      );
    }

    if (selectedChannelId === null) {
      if (isLoadingServerData)
        return (
          <div className="relative min-w-0 flex-1 overflow-y-auto p-4" aria-label="Channel messages">
            {/* the server's channels are loading, so there is no channel to load messages for yet */}
            <MessageListSkeleton label="Loading server…" />
          </div>
        );
      return (
        <div className="m-auto p-8 text-center text-muted-foreground">Choose a channel to start a conversation.</div>
      );
    }

    return (
      <ChannelView
        channelName={channelDisplayName}
        channelId={selectedChannelId}
        channelType={currentChannel?.type || ChannelType.SERVER_TEXT}
        showMembers={isMemberSidebarOpen}
        onToggleMembers={() => setIsMemberSidebarOpen(!isMemberSidebarOpen)}
      />
    );
  };

  return (
    <div className="chat-area size-full flex relative overflow-hidden bg-[var(--background)]">
      <div className="relative z-10 size-full flex">
        {isLoadingInitialData ? (
          <AppLoading stage="workspace" />
        ) : initialDataError ? (
          <LoadFailureView
            title="Couldn't load your workspace"
            description={initialDataError}
            onRetry={retryInitialDataLoad}
            className="flex-1"
          />
        ) : (
          <Suspense fallback={<AppLoading stage="interface" />}>
            <ModernShell
              voiceServerId={voiceServerId}
              openSettings={() => setIsSettingsOpen(true)}
              openInstanceManage={() => setIsInstanceManageOpen(true)}
              createServer={() => setIsCreateServerDialogOpen(true)}
              joinServer={() => setIsJoinServerDialogOpen(true)}
              selectChannel={handleChannelSelect}
              renderConversation={renderContentPane}
              onSplitOpen={() => setIsMemberSidebarOpen(false)}
            />
          </Suspense>
        )}
      </div>

      <SettingsDialog open={isSettingsOpen} onOpenChange={setIsSettingsOpen} />

      <InstanceManageDialog open={isInstanceManageOpen} onOpenChange={setIsInstanceManageOpen} />

      <CreateServerDialog
        open={isCreateServerDialogOpen}
        onOpenChange={setIsCreateServerDialogOpen}
        onCreateServer={handleCreateServer}
      />

      <JoinServerDialog open={isJoinServerDialogOpen} onOpenChange={setIsJoinServerDialogOpen} />
    </div>
  );
}
