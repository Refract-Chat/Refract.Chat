import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { isStreaming, toApiErrorResponse, type IChannelLiveUser } from "@refract-chat/sdk";

import { useUserLookup } from "./useUsers";
import { useCurrentUser } from "./useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { useLiveChannels } from "./useLiveChannels";
import { useOpenConversation } from "./useOpenConversation";
import { useChannelLookup } from "./useChannels";
import { useConversations } from "./useConversations";
import { usePermissions } from "./usePermissions";

type UserStream = { channelId: number; identity: string };

/** The same stream destination for a person's profile, row and mini profile card. */
export function useJoinUserStream(userId: number, preferredChannelId?: number) {
  const { hasChannelPermission, hasChannelPermissionIn } = usePermissions();
  const privateChannels = useConversations();
  const findChannel = useChannelLookup();
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const liveChannels = useLiveChannels();
  const { participants, isConnected, connectedChannelId, joinRTC, requestStream } = useLivekit();
  const openConversation = useOpenConversation();
  const [isJoining, setIsJoining] = useState(false);
  const pending = useRef(false);
  const userGuid = getUser(userId)?.guid;

  const stream = useMemo(() => {
    if (!currentUser || currentUser.id === userId) return null;
    const streams: UserStream[] = [];
    for (const [id, live] of Object.entries(liveChannels)) {
      const user = (live?.users as IChannelLiveUser[] | undefined)?.find((candidate) => candidate.id === userId);
      if (user && isStreaming(user) && (user.guid || userGuid)) {
        streams.push({ channelId: Number(id), identity: user.guid || userGuid! });
      }
    }

    // Within our current call, LiveKit sees publications before the presence
    // webhook arrives, including a screen share that has just stopped.
    if (isConnected && connectedChannelId !== null) {
      const identity = userGuid ?? streams.find((candidate) => candidate.channelId === connectedChannelId)?.identity;
      const participant = participants.find((candidate) => !candidate.isLocal && candidate.identity === identity);
      if (participant) {
        const cachedIndex = streams.findIndex((candidate) => candidate.channelId === connectedChannelId);
        if (cachedIndex !== -1) streams.splice(cachedIndex, 1);
        if (participant.hasScreenShare)
          streams.unshift({ channelId: connectedChannelId, identity: participant.identity });
      }
    }

    const available = streams.filter(({ channelId }) => {
      const channel = findChannel(channelId) ?? privateChannels.find((candidate) => candidate.id === channelId);
      // Permissions for another server are only known after its channels load;
      // the normal token endpoint remains authoritative when joining it. A
      // loaded channel carries its own mask, so one in a server that is not
      // open yet (joinStream loads it on the way there) still answers.
      const may = (permission: "view_channel" | "connect") =>
        hasChannelPermission(permission, channelId) || (!!channel && hasChannelPermissionIn(channel, permission));
      return !channel || (may("view_channel") && may("connect"));
    });
    return (
      available.find((candidate) => candidate.channelId === preferredChannelId) ??
      available.find((candidate) => candidate.channelId === connectedChannelId) ??
      available[0] ??
      null
    );
  }, [
    currentUser,
    userId,
    liveChannels,
    userGuid,
    isConnected,
    connectedChannelId,
    participants,
    findChannel,
    privateChannels,
    hasChannelPermission,
    hasChannelPermissionIn,
    preferredChannelId,
  ]);

  // The card may stay open across a stream ending or its author changing calls.
  const latest = useRef({ stream, openConversation, joinRTC, requestStream });
  latest.current = { stream, openConversation, joinRTC, requestStream };

  const joinStream = async (): Promise<boolean> => {
    const target = latest.current.stream;
    if (pending.current || !target) return false;
    pending.current = true;
    setIsJoining(true);
    try {
      if (!(await latest.current.openConversation(target.channelId, undefined, { preserveSplit: true }))) return false;
      const current = latest.current.stream;
      if (!current || current.channelId !== target.channelId || current.identity !== target.identity) {
        toast.info("This user is no longer streaming in that call.");
        return false;
      }
      latest.current.requestStream(target.channelId, target.identity);
      await latest.current.joinRTC(target.channelId);
      return true;
    } catch (error) {
      toast.error(toApiErrorResponse(error).message || "Couldn't join the stream. Try again.");
      return false;
    } finally {
      pending.current = false;
      setIsJoining(false);
    }
  };

  return { canJoinStream: stream !== null, isJoining, joinStream };
}
