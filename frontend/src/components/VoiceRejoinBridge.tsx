import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { ChannelType } from "@refract-chat/sdk";

import { useCurrentUser } from "../hooks/useCurrentUser";
import { useLivekit } from "../contexts/LivekitContext";
import { getPrivateChannelDisplayName } from "../lib/channelNames";
import { CALL_HEARTBEAT_MS, currentAccount, rememberCall, takeRecentCall, type LastCall } from "../lib/lastPlace";
import { useServers } from "../hooks/useServers";
import { useChannel } from "../hooks/useChannels";
import { useConversations } from "../hooks/useConversations";
import { useStartupStatus } from "../hooks/useAppStatus";

// long enough for the app to settle, and for an update's own rejoin (LivekitContext) to have started first
const OFFER_DELAY_MS = 1500;
// a decision, not a notice: it waits a while for one
const OFFER_DURATION_MS = 60_000;

function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "moments ago";
  return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
}

/**
 * Offers to rejoin the call someone was in when the app last went away: it
 * was closed, reloaded or crashed mid-call, they signed out of it, or its
 * connection failed, within the last few minutes (REJOIN_OFFER_MS). A call
 * they left, or were moved or put out of, while the app was open is not
 * offered: they know it ended.
 *
 * While in a call it notes the call as going (lib/lastPlace) now and then and
 * as the page goes away, on this device only. The offer is made once and is
 * only ever an offer: nothing joins without the click.
 */
export function VoiceRejoinBridge(): null {
  const { loading: isLoadingInitialData } = useStartupStatus();
  const privateChannels = useConversations();
  const servers = useServers();
  const currentUser = useCurrentUser();
  const { isConnected, isLoading, connectedChannelId, errorChannelId, joinRTC } = useLivekit();
  const userId = currentUser?.id ?? null;
  const connectedServerChannel = useChannel(connectedChannelId);

  // what the call is called, kept once known: browsing another server unloads its channel
  const described = useRef<Omit<LastCall, "at"> | null>(null);
  if (connectedChannelId !== null) {
    const channel = connectedServerChannel ?? privateChannels.find((item) => item.id === connectedChannelId);
    if (channel) {
      const server = channel.serverId ? servers.find((item) => item.id === channel.serverId) : undefined;
      described.current = {
        channelId: channel.id,
        serverId: channel.serverId ?? null,
        name:
          channel.type === ChannelType.PRIVATE
            ? channel.name || getPrivateChannelDisplayName(channel, userId ?? undefined)
            : server
              ? `${channel.name} in ${server.name}`
              : (channel.name ?? ""),
      };
    }
  }
  const latest = useRef({ connectedChannelId, isLoading, joinRTC });
  latest.current = { connectedChannelId, isLoading, joinRTC };

  // in a call: note it as going, now, every so often, and as the page goes away
  useEffect(() => {
    if (userId === null || !isConnected || connectedChannelId === null) return;
    const account = currentAccount(userId);
    const note = () => {
      const call = described.current?.channelId === connectedChannelId ? described.current : null;
      rememberCall(account, {
        channelId: connectedChannelId,
        serverId: call?.serverId ?? null,
        name: call?.name ?? "",
        at: Date.now(),
      });
    };
    note();
    const timer = setInterval(note, CALL_HEARTBEAT_MS);
    window.addEventListener("pagehide", note);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", note);
    };
  }, [userId, isConnected, connectedChannelId]);

  // The call ended with the app open. Left, moved out or put out: nothing to
  // offer next time. Its connection failed: a disconnection to offer to
  // recover from, as of now, if the app is started again soon.
  const inCall = useRef<number | null>(null);
  useEffect(() => {
    if (connectedChannelId !== null) {
      inCall.current = connectedChannelId;
      return;
    }
    const ended = inCall.current;
    inCall.current = null;
    if (ended === null || userId === null) return;
    const call = described.current?.channelId === ended ? described.current : null;
    rememberCall(
      currentAccount(userId),
      errorChannelId === ended
        ? { channelId: ended, serverId: call?.serverId ?? null, name: call?.name ?? "", at: Date.now() }
        : null,
    );
  }, [connectedChannelId, errorChannelId, userId]);

  // once the app has loaded, offer the call it went away from, if that was recent
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || userId === null || isLoadingInitialData) return;
    const timer = setTimeout(() => {
      offered.current = true;
      const call = takeRecentCall(currentAccount(userId));
      // already in a call, or on the way into one (an update's rejoin): it has been rejoined or replaced
      if (!call || latest.current.connectedChannelId !== null || latest.current.isLoading) return;
      toast(`Reconnect to ${call.name}?`, {
        id: "voice-rejoin",
        description: `You were in this call ${ago(call.at)}.`,
        duration: OFFER_DURATION_MS,
        action: { label: "Reconnect", onClick: () => void latest.current.joinRTC(call.channelId) },
        cancel: { label: "Not now", onClick: () => {} },
      });
    }, OFFER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [userId, isLoadingInitialData]);

  return null;
}
