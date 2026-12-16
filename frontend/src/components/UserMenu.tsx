import {
  cloneElement,
  isValidElement,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import {
  Ban,
  BellOff,
  Bell,
  Bot,
  Camera,
  CameraOff,
  Clock,
  Columns2,
  Eye,
  Gavel,
  MessageCircle,
  Phone,
  PhoneOff,
  ShieldOff,
  User as UserIcon,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Volume2,
  VolumeX,
  X,
  Pencil,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  IUserStatus,
  parseClientKind,
  UserActiveStatusLabels,
  USER_STATUSES,
  type IChannelLiveUser,
} from "@refract-chat/sdk";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { UserVolumeControl } from "./UserVolumeControl";
import { MemberRoleMenu } from "./roles/MemberRoleMenu";
import { UserProfileCard } from "./UserProfileCard";
import { UserProfileDialog } from "./UserProfileDialog";
import type { ProfileTabId } from "./profile/model";
import { openServerAction } from "./ServerActionDialogs";
import { openServerSettings } from "./ServerSettingsDialog";
import { UnfriendDialog } from "./UnfriendDialog";
import { InviteToServerMenu } from "./InviteToServerMenu";
import { openModeration } from "./ModerationDialogs";
import { CopyUserSubmenu, SelfMenuItems } from "./SelfMenuItems";
import { CallAudioMenuItems } from "./CallAudioMenuItems";
import { ProfileStyleMenuItem } from "./ProfileStyleMenuItem";
import { useUserLookup } from "../hooks/useUsers";
import { usePeerSettings } from "../hooks/usePeerSettings";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { useJoinUserStream } from "../hooks/useJoinUserStream";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { useUserConversationDrag } from "../hooks/useUserConversationDrag";
import { useMemberTimeout, useServers } from "../hooks/useServers";
import { useRelationship } from "../hooks/useFriends";
import { friendActions } from "../lib/friendActions";
import { serverMemberStore } from "../lib/stores/serverMemberStore";
import { requestComposerFocus } from "../lib/composerFocus";
import { managedBotUserIds } from "../lib/managedBots";
import { callContentFocus } from "../lib/callContentFocus";
import { useCurrentServer } from "../hooks/useSelection";
import { conversationActions } from "../lib/conversationActions";
import { usePermissions } from "../hooks/usePermissions";
import { openInSplitView } from "../lib/shell";
import { reportFailure } from "../lib/reportFailure";
import { useHasDirectConversation } from "../hooks/useConversations";

/** value used by the radio group for "no mask at all" */
const NO_MASK = "__real__";

/** the call a person was clicked in */
export interface VoiceMenuContext {
  channelId: number;
  channelName: string;
}

interface UserMenuProps {
  userId: number;
  username?: string;
  children: ReactNode;

  /**
   * The server they are being listed in. Enables the moderation actions your
   * roles allow, so a member list offers the same ones a voice channel does.
   */
  serverId?: number;
  /** Set when they are listed in a call: adds their volume and disconnecting them. */
  voice?: VoiceMenuContext;

  /** left-click opens the profile card; off for rows whose click already navigates */
  card?: boolean;
  cardSide?: "top" | "right" | "bottom" | "left";
  cardAlign?: "center" | "start" | "end";

  /** overrides "Message", which otherwise opens the direct message */
  onMessage?: (userId: number) => void | Promise<void>;
  /** Actions for the row's conversation, alongside the person's own actions. */
  conversationItems?: ReactNode;
  /** Explicit user rows may be dragged beside a conversation to open their DM. */
  dragToSplit?: boolean;
  /**
   * Double-clicking them opens your direct message with them, ready to type -
   * for people listed in a call or a member list. Someone streaming is still
   * joined instead, as a double-click always has.
   */
  messageOnDoubleClick?: boolean;
  /** Message authors open their full profile on double-click, even while streaming. */
  profileOnDoubleClick?: boolean;
}

/**
 * Everything you can do to a person, wherever they are listed.
 *
 * One component for both clicks - left opens their card, right opens the menu -
 * because the two used to be wired up per list and had drifted badly: the
 * member sidebar had a card whose trigger swallowed the menu entirely, the
 * friends list had its own four-item menu, and only a voice channel offered
 * moderation. What differs between places is now only the context passed in.
 *
 * The two triggers are nested rather than placed side by side so that both
 * compose onto the one row element. A wrapper that renders its own markup
 * cannot be a trigger child: radix clones the child with the handlers and ref,
 * and a component that drops unknown props drops those with them, which is
 * exactly how right-click came to do nothing in the member list.
 */
export function UserMenu({
  userId,
  username,
  children,
  serverId,
  voice,
  card = true,
  cardSide = "right",
  cardAlign = "center",
  onMessage,
  conversationItems,
  dragToSplit = false,
  messageOnDoubleClick = false,
  profileOnDoubleClick = false,
}: UserMenuProps) {
  const { hasServerPermission, hasServerPermissionIn, hasChannelPermission } = usePermissions();
  const currentServer = useCurrentServer();
  const { createPrivateChannel } = conversationActions;
  const servers = useServers();
  const { isFriend, isBlocked, incomingRequest, outgoingRequest } = useRelationship(userId);
  const {
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    removeFriend,
    blockUser,
    unblockUser,
  } = friendActions;
  const { getUser } = useUserLookup();
  const { getPeerMaskedStatus, isPeerMuted, setPeerMaskedStatus, setPeerMuted, peerSettings, setPeerSoundboardMuted } =
    usePeerSettings();
  const currentUser = useCurrentUser();

  const { startCallRTC, leaveRTC, isConnected, connectedChannelId, participants, hiddenWebcams, setWebcamHidden } =
    useLivekit();
  const isInThisCall = !!voice && isConnected && voice.channelId === connectedChannelId;
  const webcamHidden = !!hiddenWebcams[userId];
  const voiceCall = useLiveChannel(voice?.channelId);
  const voiceUser = voiceCall?.users?.find((user: IChannelLiveUser) => user.id === userId);
  const userGuid = getUser(userId)?.guid ?? voiceUser?.guid;
  // what the API names them by; anyone shown here has a record with it
  const person = userGuid ? { id: userId, guid: userGuid } : null;
  // the server refuses friend requests to and direct messages with bots, so
  // nothing here offers them
  const isBot = !!(getUser(userId)?.isBot || voiceUser?.isBot);
  const hasActiveCamera =
    isInThisCall &&
    participants.some(
      (participant) =>
        participant.hasCamera && (participant.isLocal ? currentUser?.id === userId : participant.identity === userGuid),
    );

  const [unfriendUserId, setUnfriendUserId] = useState<number | null>(null);
  const [isCardOpen, setIsCardOpen] = useState(false);
  const [narrowCard, setNarrowCard] = useState(() => window.matchMedia("(max-width: 639px)").matches);
  useEffect(() => {
    if (!isCardOpen) return;
    const media = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrowCard(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [isCardOpen]);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [profileTab, setProfileTab] = useState<ProfileTabId | undefined>(undefined);
  const { canJoinStream, joinStream } = useJoinUserStream(userId, voice?.channelId);
  const streamPointerClick = useRef(false);
  const cardLeftForElsewhere = useRef(false);
  /**
   * Whether the full profile has ever been opened on this row.
   *
   * There is one of these menus per person in a list, and the profile dialog
   * reads the whole data context and derives from it on every render - mounting
   * one per row would make a long member list re-render that many times over
   * for every presence update. It stays mounted once opened, so closing it
   * still animates out.
   */
  const [profileEverOpened, setProfileEverOpened] = useState(false);

  const displayName = username ?? getUser(userId)?.username ?? "this user";
  const isSelf = !currentUser || userId === currentUser.id;
  // a new conversation needs a friendship; one you already have opens whatever, and says if you can't
  // send in it. Strangers get the friend actions instead
  const hasConversation = useHasDirectConversation(userId);
  const canMessage = !isBot && (isFriend || !!onMessage || hasConversation);
  const userDrag = useUserConversationDrag(canMessage ? person : null);

  const maskedStatus = getPeerMaskedStatus(userId);
  const muted = isPeerMuted(userId);
  const soundboardMuted = !!peerSettings[userId]?.soundboardMuted;
  const [soundboardSaving, setSoundboardSaving] = useState(false);
  const soundboardPending = useRef(false);
  const soundboardGeneration = useRef(0);
  useEffect(() => {
    soundboardPending.current = false;
    setSoundboardSaving(false);
    return () => {
      soundboardGeneration.current++;
    };
  }, [userId, currentUser?.id]);

  /**
   * Moderation, offered wherever the server is known.
   *
   * The permission helpers answer for the server you have open, so a list of
   * some other server's members gets no moderation rather than an answer to a
   * question nobody asked. The owner is out of reach of all of it.
   */
  const server = serverId ? servers.find((item) => item.id === serverId) : undefined;
  const moderatable = !!server && server.id === currentServer?.id && server.createdBy !== userId && !isSelf;
  const canTimeout = moderatable && hasServerPermission("timeout_members");
  const canKick = moderatable && hasServerPermission("manage_members");
  const canBan = moderatable && hasServerPermission("ban_members");
  const canDisconnect =
    moderatable &&
    !!voice &&
    (hasChannelPermission("move_members", voice.channelId) || hasServerPermission("server_admin"));
  const timedOutUntil = useMemberTimeout(serverId, userId);
  // the server checks the member is below the caller's own role
  const canRename = moderatable && hasServerPermission("manage_nicknames");
  const hasModeration = canTimeout || canKick || canBan || canDisconnect || canRename;

  /**
   * Editing a bot, in its own server's settings - it is a member of that one
   * server only. Owners and administrators manage every bot there; a member
   * with Create bots only the ones they created, which the menu asks the
   * server about as it opens.
   */
  const memberServerId = useSyncExternalStore(serverMemberStore.subscribe, () =>
    isBot && !server ? servers.find((candidate) => serverMemberStore.member(candidate.id, userId))?.id : undefined,
  );
  const botServer = isBot ? (server ?? servers.find((candidate) => candidate.id === memberServerId)) : undefined;
  const managesEveryBot = !!botServer && hasServerPermissionIn(botServer.id, "server_admin");
  const createsBots = !!botServer && hasServerPermissionIn(botServer.id, "create_bots");
  const [createdThisBot, setCreatedThisBot] = useState(false);
  const checkCreatedThisBot = () => {
    if (!botServer || !currentUser || managesEveryBot || !createsBots) return;
    managedBotUserIds(botServer.id, currentUser.id).then(
      (userIds) => setCreatedThisBot(userIds.has(userId)),
      () => setCreatedThisBot(false),
    );
  };
  const canEditBot = managesEveryBot || (createsBots && createdThisBot);

  const toggleSoundboardMute = async () => {
    if (soundboardPending.current) return;
    soundboardPending.current = true;
    setSoundboardSaving(true);
    const generation = soundboardGeneration.current;
    try {
      await setPeerSoundboardMuted(userId, !soundboardMuted);
    } catch (error) {
      if (generation === soundboardGeneration.current)
        reportFailure(error, "Could not change soundboard mute. Try again.");
    } finally {
      if (generation === soundboardGeneration.current) {
        soundboardPending.current = false;
        setSoundboardSaving(false);
      }
    }
  };

  const moderationTarget =
    serverId && person ? { serverId, userId, userGuid: person.guid, username: displayName } : null;

  const openDirectMessage = async () => {
    try {
      if (onMessage) await onMessage(userId);
      else if (person) await createPrivateChannel([person]);
    } catch (error) {
      reportFailure(error, `Could not open your conversation with ${displayName}.`);
    }
  };

  const openSplitMessage = async () => {
    try {
      const channelId = person ? await conversationActions.getOrCreatePrivateChannel([person]) : null;
      if (channelId !== null) openInSplitView(channelId);
    } catch (error) {
      reportFailure(error, `Could not open your conversation with ${displayName}.`);
    }
  };

  /** the direct message, with the caret in its message box */
  const messageThem = () => {
    if (onMessage || !person) return void openDirectMessage();
    createPrivateChannel([person]).then(
      (channelId) => {
        if (channelId !== null) requestComposerFocus(channelId);
      },
      (error) => reportFailure(error, `Could not open your conversation with ${displayName}.`),
    );
  };

  /**
   * Ring them in your shared direct message.
   *
   * Navigating there as well as joining is deliberate: a call you cannot see
   * the other half of - no participant list, no way to hang up - is worse than
   * being moved to the conversation it belongs to.
   */
  const startCall = async () => {
    try {
      const channelId = person ? await createPrivateChannel([person]) : null;
      if (channelId === null) throw new Error("no direct message channel");
      await startCallRTC(channelId);
    } catch (error) {
      reportFailure(error, `Could not call ${displayName}.`);
    }
  };

  const viewProfile = (tab?: ProfileTabId) => {
    setIsCardOpen(false);
    setProfileTab(tab);
    setProfileEverOpened(true);
    setIsProfileOpen(true);
  };

  // Keep handlers on the actual row so Radix can still compose its trigger ref
  // and context-menu handlers onto it. Navigating rows act on the first click;
  // joining a stream remains available from the profile and context menu.
  const streamTrigger = isValidElement<HTMLAttributes<HTMLElement>>(children)
    ? cloneElement(children, {
        ...(dragToSplit && !isBot
          ? {
              ...userDrag,
              onDragStartCapture: (event: React.DragEvent<HTMLElement>) => {
                setIsCardOpen(false);
                userDrag.onDragStartCapture?.(event);
              },
            }
          : {}),
        onClick: (event) => {
          streamPointerClick.current = canJoinStream && event.detail > 0;
          children.props.onClick?.(event);
        },
        onDoubleClick: (event) => {
          children.props.onDoubleClick?.(event);
          if (event.defaultPrevented) return;
          if (profileOnDoubleClick) {
            event.preventDefault();
            event.stopPropagation();
            viewProfile();
            return;
          }
          if (!card && children.props.onClick) return;
          if (!canJoinStream && (!messageOnDoubleClick || isSelf || isBot || !canMessage)) return;
          event.preventDefault();
          event.stopPropagation();
          // the first click of the two opened their card; the second closed it again
          setIsCardOpen(false);
          if (canJoinStream) void joinStream();
          else messageThem();
        },
      })
    : children;

  // both triggers render the row itself; see the note on the component
  const trigger = card ? <PopoverTrigger asChild>{streamTrigger}</PopoverTrigger> : streamTrigger;
  const webcamItem = hasActiveCamera ? (
    <ContextMenuItem
      onSelect={() => {
        setWebcamHidden(userId, !webcamHidden);
        if (webcamHidden && connectedChannelId != null) {
          const participant = participants.find(
            (participant) =>
              participant.hasCamera &&
              (participant.isLocal ? currentUser?.id === userId : participant.identity === userGuid),
          );
          if (participant)
            callContentFocus.request(connectedChannelId, { kind: "camera", identity: participant.identity });
        }
      }}
      className="cursor-pointer">
      {webcamHidden ? <Camera size={16} /> : <CameraOff size={16} />}
      {webcamHidden ? "Show Webcam" : "Hide Webcam"}
    </ContextMenuItem>
  ) : null;

  const clickable = !currentUser ? (
    trigger
  ) : isSelf ? (
    <ContextMenu>
      <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>

      <ContextMenuContent className="w-60">
        {isInThisCall && (
          <>
            <CallAudioMenuItems />
            <ContextMenuSeparator />
            {webcamItem}
          </>
        )}
        <SelfMenuItems serverId={serverId} onViewProfile={() => viewProfile()} />
        <ContextMenuSeparator />
        <ProfileStyleMenuItem scope="user" userId={userId} serverId={serverId} />
        {isInThisCall && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={leaveRTC} variant="destructive" className="cursor-pointer">
              <PhoneOff size={16} />
              Disconnect
            </ContextMenuItem>
          </>
        )}
        {conversationItems && (
          <>
            <ContextMenuSeparator />
            {conversationItems}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  ) : (
    <ContextMenu onOpenChange={(open) => open && checkCreatedThisBot()}>
      <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>

      <ContextMenuContent className="w-60">
        {canMessage && (
          <>
            <ContextMenuItem onClick={openDirectMessage} className="cursor-pointer">
              <MessageCircle size={16} />
              Message
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => void openSplitMessage()} className="cursor-pointer">
              <Columns2 size={16} />
              Open in split view
            </ContextMenuItem>
          </>
        )}

        {canMessage && !isBlocked && (
          <ContextMenuItem onClick={() => void startCall()} className="cursor-pointer">
            <Phone size={16} />
            Call
          </ContextMenuItem>
        )}

        <ContextMenuItem onClick={() => viewProfile()} className="cursor-pointer">
          <UserIcon size={16} />
          View Profile
        </ContextMenuItem>

        {canEditBot && botServer && (
          <ContextMenuItem
            onClick={() => openServerSettings({ serverId: botServer.id, tab: "bots", botUserId: userId })}
            className="cursor-pointer">
            <Bot size={16} />
            Edit bot
          </ContextMenuItem>
        )}

        {isFriend && !isBlocked && person && <InviteToServerMenu userGuid={person.guid} displayName={displayName} />}

        <ContextMenuSeparator />

        <ProfileStyleMenuItem scope="user" userId={userId} serverId={serverId} />

        <ContextMenuSeparator />

        <ContextMenuSub>
          <ContextMenuSubTrigger className="cursor-pointer">
            <Eye size={16} />
            Set visible status
          </ContextMenuSubTrigger>

          <ContextMenuSubContent className="w-48">
            <ContextMenuRadioGroup
              value={maskedStatus ?? NO_MASK}
              onValueChange={(value) =>
                void setPeerMaskedStatus(userId, value === NO_MASK ? null : (value as IUserStatus))
              }>
              <ContextMenuRadioItem value={NO_MASK} className="cursor-pointer">
                My real status
              </ContextMenuRadioItem>

              <ContextMenuSeparator />

              {USER_STATUSES.map((status) => (
                <ContextMenuRadioItem key={status} value={status} className="cursor-pointer">
                  {UserActiveStatusLabels[status]}
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>

        {/* how loud someone is belongs to a call, so it is offered in one */}
        {voice && <UserVolumeControl userId={userId} client={parseClientKind(voiceUser?.client)} />}
        {voice && (
          <ContextMenuItem
            onSelect={() => void toggleSoundboardMute()}
            disabled={soundboardSaving}
            title="Entrance sounds will still play."
            className="cursor-pointer">
            {soundboardMuted ? <Volume2 size={16} /> : <VolumeX size={16} />}
            {soundboardMuted ? "Unmute soundboard" : "Mute soundboard"}
          </ContextMenuItem>
        )}
        {webcamItem}

        <ContextMenuItem onClick={() => void setPeerMuted(userId, !muted)} className="cursor-pointer">
          {muted ? <Bell size={16} /> : <BellOff size={16} />}
          {muted ? "Unmute" : "Mute"}
        </ContextMenuItem>

        <ContextMenuSeparator />

        {!isFriend && !isBlocked && !isBot && incomingRequest && (
          <>
            <ContextMenuItem
              onClick={() =>
                void acceptFriendRequest(incomingRequest.id).catch((error) =>
                  reportFailure(error, "Could not accept the friend request."),
                )
              }
              className="cursor-pointer">
              <UserCheck size={16} />
              Accept friend request
            </ContextMenuItem>

            <ContextMenuItem
              onClick={() =>
                void rejectFriendRequest(incomingRequest.id).catch((error) =>
                  reportFailure(error, "Could not decline the friend request."),
                )
              }
              className="cursor-pointer">
              <UserX size={16} />
              Decline friend request
            </ContextMenuItem>
          </>
        )}

        {!isFriend && !isBlocked && !isBot && !incomingRequest && outgoingRequest && (
          <ContextMenuItem
            onClick={() =>
              void cancelFriendRequest(outgoingRequest.id).then(
                () => toast.success(`Friend request to ${displayName} withdrawn`),
                (error) => reportFailure(error, "Could not cancel the friend request."),
              )
            }
            className="cursor-pointer">
            <X size={16} />
            Cancel friend request
          </ContextMenuItem>
        )}

        {person && !isFriend && !isBlocked && !isBot && !incomingRequest && !outgoingRequest && (
          <ContextMenuItem
            onClick={() =>
              void sendFriendRequest(person).then(
                () => toast.success(`Friend request sent to ${displayName}`),
                (error) => reportFailure(error, "Could not send the friend request."),
              )
            }
            className="cursor-pointer">
            <UserPlus size={16} />
            Add friend
          </ContextMenuItem>
        )}

        {isFriend && (
          <ContextMenuItem
            onClick={() => setUnfriendUserId(userId)}
            variant="destructive"
            className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
            <UserMinus size={16} />
            Remove friend
          </ContextMenuItem>
        )}

        {person && (
          <ContextMenuItem
            onClick={() => void (isBlocked ? unblockUser(person) : blockUser(person))}
            variant={isBlocked ? undefined : "destructive"}
            className={isBlocked ? "cursor-pointer" : "cursor-pointer focus:bg-red-500/20 focus:text-red-400"}>
            {isBlocked ? <ShieldOff size={16} /> : <Ban size={16} />}
            {isBlocked ? "Unblock" : "Block"}
          </ContextMenuItem>
        )}

        {hasModeration && <ContextMenuSeparator />}
        {serverId && person && <MemberRoleMenu serverId={serverId} member={person} />}

        {server && canRename && person && (
          <ContextMenuItem
            onClick={() =>
              openServerAction({
                kind: "nickname",
                serverId: server.id,
                userId,
                userGuid: person.guid,
                username: getUser(userId)?.username ?? displayName,
                nickname: serverMemberStore.nickname(server.id, userId) ?? null,
              })
            }
            className="cursor-pointer">
            <Pencil size={16} />
            Change nickname
          </ContextMenuItem>
        )}

        {moderationTarget && canTimeout && timedOutUntil === null && (
          <ContextMenuItem
            onClick={() => openModeration({ kind: "timeout", ...moderationTarget })}
            variant="destructive"
            className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
            <Clock size={16} />
            Timeout
          </ContextMenuItem>
        )}

        {moderationTarget && canTimeout && timedOutUntil !== null && (
          <ContextMenuItem
            onClick={() =>
              void api.moderation.removeTimeout(moderationTarget.serverId, moderationTarget.userGuid).then(
                () => toast.success(`${displayName} can talk again`),
                (error) => reportFailure(error, "Could not remove the timeout."),
              )
            }
            className="cursor-pointer">
            <Clock size={16} />
            Remove timeout
          </ContextMenuItem>
        )}

        {moderationTarget && canDisconnect && voice && (
          <ContextMenuItem
            onClick={() =>
              openModeration({
                kind: "voice_kick",
                channelId: voice.channelId,
                channelName: voice.channelName,
                ...moderationTarget,
              })
            }
            variant="destructive"
            className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
            <PhoneOff size={16} />
            Disconnect
          </ContextMenuItem>
        )}

        {moderationTarget && canKick && (
          <ContextMenuItem
            onClick={() => openModeration({ kind: "kick", ...moderationTarget })}
            variant="destructive"
            className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
            <UserMinus size={16} />
            Kick from server
          </ContextMenuItem>
        )}

        {moderationTarget && canBan && (
          <ContextMenuItem
            onClick={() => openModeration({ kind: "ban", ...moderationTarget })}
            variant="destructive"
            className="cursor-pointer focus:bg-red-500/20 focus:text-red-400">
            <Gavel size={16} />
            Ban
          </ContextMenuItem>
        )}

        <ContextMenuSeparator />

        <CopyUserSubmenu userGuid={person?.guid} displayName={displayName} />
        {conversationItems && (
          <>
            <ContextMenuSeparator />
            {conversationItems}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );

  return (
    <>
      {card ? (
        <Popover open={isCardOpen} onOpenChange={setIsCardOpen}>
          {clickable}

          <PopoverContent
            aria-label={isSelf ? "Your profile" : `${displayName}'s profile`}
            side={narrowCard ? "bottom" : cardSide}
            align={cardAlign}
            collisionPadding={12}
            className="w-[min(340px,calc(100vw-24px))] p-0 bg-popover/95 border border-border shadow-xl overflow-hidden rounded-xl"
            // start in the message box, rather than on the first badge, whose
            // tooltip would open over the name
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              // Opening a profile on touch should not summon the keyboard.
              if (window.matchMedia("(hover: none) and (pointer: coarse)").matches) return;
              // Leave a streaming user's trigger focused until the next click,
              // so opening the card does not interrupt a double-click to join.
              if (streamPointerClick.current) return;
              (event.target as HTMLElement | null)
                ?.querySelector<HTMLElement>('.profile-message-composer [role="textbox"]')
                ?.focus();
            }}
            onCloseAutoFocus={(event) => {
              if (!cardLeftForElsewhere.current) return;
              cardLeftForElsewhere.current = false;
              event.preventDefault();
            }}>
            <UserProfileCard
              userId={userId}
              serverId={serverId ?? null}
              preferredChannelId={voice?.channelId}
              onViewFullProfile={viewProfile}
              onClose={() => {
                // the card closes because it took the user somewhere (a message
                // sent, a stream joined): focus belongs there, not back here
                cardLeftForElsewhere.current = true;
                setIsCardOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      ) : (
        clickable
      )}

      {profileEverOpened && (
        <UserProfileDialog
          open={isProfileOpen}
          onOpenChange={setIsProfileOpen}
          userId={userId}
          serverId={serverId ?? null}
          initialTab={profileTab}
        />
      )}

      <UnfriendDialog
        userId={unfriendUserId}
        username={displayName}
        onCancel={() => setUnfriendUserId(null)}
        onConfirm={(id) => {
          setUnfriendUserId(null);
          void removeFriend(id);
        }}
      />
    </>
  );
}
