import { useRef, type ReactNode } from "react";
import { ClientKind, type IChannel, type IChannelLiveUser } from "@refract-chat/sdk";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useLivekit } from "../../contexts/LivekitContext";
import { UserAvatar } from "../UserAvatar";
import { UserMenu } from "../UserMenu";
import { BotBadge } from "../BotBadge";
import { startConversationDrag } from "../../lib/shell";
import { useCallPeople, voiceStatus, type CallPerson } from "../../hooks/useCallPeople";
import { useLiveChannel } from "../../hooks/useLiveChannels";
import { useActivitySession } from "../../hooks/useActivitySession";
import { ChannelActivityEntry } from "../activities/ChannelActivityEntry";
import { prefetchVoiceEngine } from "../../lib/voice/loadEngine";
import { VoiceAfkIcon, VoiceStatusIcons } from "../VoiceStatusIcons";
import { usePermissions } from "../../hooks/usePermissions";

/** The joined room supplies immediate status; other rooms use server presence. */
export function VoiceChannelEntry({
  channel,
  children,
  onMemberDragStart,
  onMemberDragEnd,
  movingMember = null,
}: {
  channel: IChannel;
  children: (count: number) => ReactNode;
  onMemberDragStart?: (member: { userId: number; userGuid: string; channelId: number }) => void;
  onMemberDragEnd?: () => void;
  movingMember?: number | null;
}) {
  const { hasChannelPermission } = usePermissions();
  const getDisplayName = useDisplayName();
  const currentUser = useCurrentUser();
  const live = useLiveChannel(channel.id);
  const dragging = useRef(false);
  const suppressClickUntil = useRef(0);
  const { isConnected, connectedChannelId } = useLivekit();
  const { people: inCall } = useCallPeople();
  const cached: IChannelLiveUser[] = live?.users ?? [];
  // Load activities for occupied rooms as well as following live starts, so
  // an activity already running is visible when opening a server's sidebar.
  const session = useActivitySession(cached.length > 0 || connectedChannelId === channel.id ? channel.id : null);
  const inThisRoom = isConnected && connectedChannelId === channel.id && inCall.length > 0;
  const people: Omit<CallPerson, "isLocal">[] = inThisRoom
    ? inCall
    : cached.map((person) => ({
        sid: String(person.id),
        identity: person.guid,
        userId: person.id,
        name: getDisplayName(person.id, channel.serverId, person.username),
        username: person.username,
        isBot: person.isBot,
        speaking: false,
        muted: person.isMuted,
        deafened: person.isDeaf,
        afk: !!person.isAfk,
        camera: !!person.streams?.some((stream) => stream.streamType === "webcam"),
        screen: !!person.streams?.some((stream) => stream.streamType === "screen"),
        mobile: person.client === ClientKind.MOBILE,
      }));
  // Whoever is in the channel's activity is listed first, straight beneath its
  // entry and at the same level as everyone else in the call.
  const playing = (person: (typeof people)[number]) =>
    person.userId !== undefined && !!session?.participantIds.includes(person.userId);
  const listed = session ? [...people.filter(playing), ...people.filter((person) => !playing(person))] : people;

  return (
    // pointing at a voice channel is a good sign of joining it: the voice engine starts downloading
    <div className="shell-channel-entry" onPointerEnter={prefetchVoiceEngine}>
      {children(people.length)}
      {session && <ChannelActivityEntry session={session} />}
      {people.length > 0 && (
        <ul className="shell-voice-people" aria-label={`People in ${channel.name}`}>
          {listed.map((person) => {
            const canMove =
              person.userId !== undefined &&
              !!onMemberDragStart &&
              movingMember === null &&
              hasChannelPermission("move_members", channel.id);
            const canSplit = person.userId !== undefined && person.userId !== currentUser?.id;
            const inActivity = playing(person);
            const status = voiceStatus(person, inActivity);
            const contents = (
              <>
                <UserAvatar
                  userId={person.userId}
                  speaking={person.speaking}
                  name={person.name}
                  size="sm"
                  avatarClassName="h-6 w-6"
                  fallbackClassName="text-[9px]"
                />
                {person.afk && <VoiceAfkIcon size={12} />}
                <span className="shell-voice-person-name">{person.name}</span>
                <BotBadge isBot={person.isBot} />
                <span className="shell-voice-person-status" aria-hidden="true">
                  <VoiceStatusIcons person={person} inActivity={inActivity} />
                </span>
              </>
            );
            return (
              <li
                key={person.sid}
                data-voice-user-id={person.userId}
                data-in-activity={inActivity || undefined}
                draggable={canMove || canSplit}
                onDragStartCapture={(event) => {
                  if (!canMove && !canSplit) {
                    event.preventDefault();
                    return;
                  }
                  dragging.current = true;
                  event.dataTransfer.clearData();
                  if (canSplit)
                    startConversationDrag(event, { kind: "user", userId: person.userId!, userGuid: person.identity });
                  if (canMove) {
                    onMemberDragStart!({ userId: person.userId!, userGuid: person.identity, channelId: channel.id });
                    event.dataTransfer.setData("application/x-refract-voice-member", String(person.userId));
                  }
                  event.dataTransfer.effectAllowed = canMove && canSplit ? "copyMove" : canMove ? "move" : "copy";
                  const bounds = event.currentTarget.getBoundingClientRect();
                  event.dataTransfer.setDragImage(
                    event.currentTarget,
                    event.clientX - bounds.left,
                    event.clientY - bounds.top,
                  );
                }}
                onDragEndCapture={() => {
                  dragging.current = false;
                  suppressClickUntil.current = Date.now() + 250;
                  onMemberDragEnd?.();
                }}
                onClickCapture={(event) => {
                  if (!dragging.current && Date.now() >= suppressClickUntil.current) return;
                  event.preventDefault();
                  event.stopPropagation();
                }}>
                {person.userId !== undefined ? (
                  <UserMenu
                    userId={person.userId}
                    username={person.username}
                    serverId={channel.serverId ?? undefined}
                    voice={{ channelId: channel.id, channelName: channel.name || "voice" }}
                    messageOnDoubleClick>
                    <button
                      type="button"
                      className="shell-voice-person"
                      data-speaking={person.speaking || undefined}
                      data-afk={person.afk || undefined}
                      aria-label={`${person.name}, ${status}`}
                      title={`${person.name} — ${status}`}>
                      {contents}
                    </button>
                  </UserMenu>
                ) : (
                  <div
                    className="shell-voice-person"
                    data-speaking={person.speaking || undefined}
                    data-afk={person.afk || undefined}
                    title={`${person.name} — ${status}`}>
                    {contents}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
