import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import type { IChannel } from "@refract-chat/sdk";
import { useData } from "../contexts/DataContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSession } from "../contexts/SessionContext";
import { Button } from "./Button";
import { NsfwChannelWarning } from "./NsfwChannelWarning";
import { Screen } from "./Screen";
import { ScreenHeader } from "./ScreenHeader";

/** Keep message/voice hooks unmounted until channel metadata and consent are known. */
export function NsfwChannelGate({
  channelId,
  serverId,
  onBack,
  children,
  fallbackChannel,
  requireChannel = false,
}: {
  channelId: number;
  serverId: number | null;
  onBack: () => void;
  children: React.ReactNode;
  fallbackChannel?: IChannel | null;
  requireChannel?: boolean;
}) {
  const { findChannel, loadServerChannels, refresh } = useData();
  const { preferences } = usePreferences();
  const { user } = useSession();
  const channel = findChannel(channelId) ?? (fallbackChannel?.id === channelId ? fallbackChannel : undefined);
  const [acceptedBy, setAcceptedBy] = useState<{ channelId: number; userId: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // While the account-wide choice is enabled, discard any earlier one-visit
    // consent so turning it off restores the warning immediately.
    if (preferences.alwaysShowNsfwChannels) setAcceptedBy(null);
  }, [preferences.alwaysShowNsfwChannels]);
  useEffect(() => {
    if (channel || (serverId === null && !requireChannel)) return;
    let active = true;
    setLoading(true);
    const request = serverId === null ? refresh() : loadServerChannels(serverId);
    void request
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [!!channel, serverId, attempt, loadServerChannels, refresh, requireChannel]);
  const blocked =
    !!channel?.isNsfw &&
    !preferences.alwaysShowNsfwChannels &&
    !(acceptedBy?.channelId === channelId && acceptedBy?.userId === user?.id);
  if (blocked || (!channel && (serverId !== null || requireChannel))) {
    return (
      <Screen>
        <ScreenHeader
          label={channel?.name ?? "Channel"}
          title={blocked ? "18+ channel" : "Loading channel"}
          onBack={onBack}
          right={null}
        />
        {blocked ? (
          <NsfwChannelWarning
            onAccept={() => {
              if (user) setAcceptedBy({ channelId, userId: user.id });
            }}
          />
        ) : loading ? (
          <ActivityIndicator />
        ) : (
          <View style={{ padding: 24 }}>
            <Button title="Retry loading channel" onPress={() => setAttempt((value) => value + 1)} />
          </View>
        )}
      </Screen>
    );
  }
  return children;
}
