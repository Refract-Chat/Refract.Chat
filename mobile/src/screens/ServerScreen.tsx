import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, View } from "react-native";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { ChannelType, arrangeServerChannels, type IChannel, type IServer } from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { ChannelActivityIndicator } from "../components/ActivityIndicator";
import { EventInvitationsRow } from "../components/calendar/EventInvitations";
import { useDockClearance } from "../components/Dock";
import { Icon } from "../components/Icon";
import { MediaImage } from "../components/MediaImage";
import { MarkAllReadButton } from "../components/MarkAllReadButton";
import { ConnectionPill } from "../components/ScreenHeader";
import { Screen } from "../components/Screen";
import { ServerMenuSheet } from "../components/ServerMenuSheet";
import { ServerSwitcherSheet } from "../components/ServerSwitcherSheet";
import { Text } from "../components/Text";
import { Badges, UnreadBadge } from "../components/UnreadBadge";
import { useVoiceUsers, VoiceUserList } from "../components/VoiceUsers";
import { useCall } from "../contexts/CallContext";
import { useData, type ServerChannels } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useChannelMenu } from "../hooks/useChannelMenu";
import { useCalendarUnread } from "../hooks/useServerCalendar";
import { serverHasCalendar } from "../lib/calendar";
import { mediaSource } from "../lib/media";
import type { RootNavigation, TabParamList } from "../navigation/types";
import { alpha, radius } from "../theme";

interface ChannelSection {
  key: string;
  /** null for the channels in no category, which have no header */
  title: string | null;
  isPrivate: boolean;
  data: IChannel[];
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * The channels in no category, then each category with its channels, text
 * and voice together, as the web sidebar and Server Settings lay them out.
 * A category with nothing in it is left out: there is nothing to open.
 */
function toSections(entry: ServerChannels | undefined): ChannelSection[] {
  if (!entry) return [];
  return arrangeServerChannels(entry.channels, entry.categories)
    .filter((section) => section.channels.length > 0)
    .map(({ category, channels }) => ({
      key: category ? `category-${category.id}` : "uncategorised",
      title: category?.name ?? null,
      isPrivate: !!category?.isPrivate,
      data: channels,
    }));
}

/** The server you have open: its banner, then its channels. Tapping the Server tab again switches to another. */
export function ServerScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<RootNavigation>();
  const tab = useNavigation<BottomTabNavigationProp<TabParamList, "Server">>();
  const clearance = useDockClearance();
  const { servers, serversLoaded, selectedServerId, channelsByServer, unread, loadServerChannels, refresh } = useData();

  const [refreshing, setRefreshing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [menu, setMenu] = useState<{ server: IServer; canSwitch: boolean } | null>(null);
  const hasOthers = servers.length > 1;
  const server = servers.find((entry) => entry.id === selectedServerId) ?? null;
  const channels = server ? channelsByServer[server.id] : undefined;
  const sections = useMemo(() => toSections(channels), [channels]);

  useEffect(
    () =>
      tab.addListener("tabPress", () => {
        // coming from another tab, this one isn't focused yet
        if (hasOthers && tab.isFocused()) setSwitching(true);
      }),
    [tab, hasOthers],
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    if (server) await loadServerChannels(server.id);
    setRefreshing(false);
  }, [refresh, loadServerChannels, server]);

  const openChannel = (channel: IChannel) => {
    if (channel.type === ChannelType.SERVER_VOICE) {
      navigation.navigate("VoiceStage", { channelId: channel.id, serverId: channel.serverId, join: true });
    } else {
      navigation.navigate("Channel", { channelId: channel.id, serverId: channel.serverId });
    }
  };

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressBackgroundColor={colors.panel}
    />
  );

  if (serversLoaded && servers.length === 0) {
    return (
      <Screen>
        <ScrollView
          contentContainerStyle={[styles.center, { paddingTop: insets.top, paddingBottom: clearance }]}
          refreshControl={refreshControl}>
          <ConnectionPill />
          <Icon name="layout-grid" size={28} color={colors.faint} />
          <Text style={styles.emptyTitle}>No servers yet</Text>
          <Text style={styles.emptyText}>Servers you join on this instance show up here.</Text>
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      {server ? (
        <SectionList
          sections={sections}
          keyExtractor={(channel) => String(channel.id)}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + 10, paddingBottom: clearance }]}
          ListHeaderComponent={
            <>
              <ServerHeader server={server} onOpenMenu={() => setMenu({ server, canSwitch: hasOthers })} />
              <EventInvitationsRow />
              <EventsRow server={server} />
            </>
          }
          renderSectionHeader={({ section }) =>
            section.title === null ? null : (
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionTitle} numberOfLines={1}>
                  {section.title}
                </Text>
                {section.isPrivate ? <Icon name="lock" size={11} color={colors.faint} /> : null}
              </View>
            )
          }
          renderItem={({ item }) =>
            item.type === ChannelType.SERVER_VOICE ? (
              <VoiceChannelRow channel={item} onPress={() => openChannel(item)} />
            ) : (
              <TextChannelRow
                channel={item}
                unread={unread.channels[item.id] ?? 0}
                mentions={unread.mentions.channels[item.id] ?? 0}
                onPress={() => openChannel(item)}
              />
            )
          }
          refreshControl={refreshControl}
          ListEmptyComponent={
            channels ? (
              <Text style={styles.emptyChannels}>No channels you can see here yet.</Text>
            ) : (
              <ActivityIndicator color={colors.accent} style={styles.loading} />
            )
          }
        />
      ) : (
        <ActivityIndicator color={colors.accent} style={[styles.loading, { marginTop: insets.top + 60 }]} />
      )}

      <ServerSwitcherSheet
        visible={switching}
        onClose={() => setSwitching(false)}
        onOpenMenu={(held) => setMenu({ server: held, canSwitch: false })}
      />
      <ServerMenuSheet
        server={menu?.server ?? null}
        onClose={() => setMenu(null)}
        onSwitch={menu?.canSwitch ? () => setSwitching(true) : undefined}
      />
    </Screen>
  );
}

/** The web's FusionServerHeader: the banner, with the server's name over it opening its menu. */
function ServerHeader({ server, onOpenMenu }: { server: IServer; onOpenMenu: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { instanceUrl, token } = useSession();
  // a video banner's still frame stands in for it
  const picture = server.banner?.posterUrl ? { url: server.banner.posterUrl } : server.banner;
  const banner = instanceUrl ? mediaSource(instanceUrl, token, picture) : null;
  const tint = server.color && HEX_COLOR.test(server.color) ? server.color : colors.accent;
  const memberCount = server.members?.length ?? 0;

  const body = (
    <View style={styles.bannerBody}>
      <View style={styles.bannerTop}>
        <ConnectionPill />
        <MarkAllReadButton serverIds={[server.id]} label="Mark all messages in this server as read" />
      </View>
      <Pressable
        onPress={onOpenMenu}
        accessibilityRole="button"
        accessibilityLabel={`${server.name}, server options`}
        style={({ pressed }) => [styles.nameplate, pressed && styles.nameplatePressed]}>
        <Avatar name={server.name} media={server.icon} color={server.color} shape="rounded" size={42} />
        <View style={styles.nameText}>
          <Text style={styles.serverName} numberOfLines={1}>
            {server.name}
          </Text>
          <Text style={styles.serverMeta}>
            {memberCount} {memberCount === 1 ? "member" : "members"}
          </Text>
        </View>
        <Icon name="chevron-down" size={18} color={colors.muted} />
      </Pressable>
    </View>
  );

  return (
    <View style={styles.banner}>
      {banner ? (
        <View style={styles.bannerFill}>
          <MediaImage media={picture} contentFit="cover" style={StyleSheet.absoluteFill} />
          <View style={styles.bannerShade} />
          {body}
        </View>
      ) : (
        <View style={styles.bannerFill}>
          <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
            <Defs>
              <RadialGradient id="server-glow" cx="15%" cy="10%" rx="90%" ry="120%">
                <Stop offset="0" stopColor={tint} stopOpacity={0.38} />
                <Stop offset="1" stopColor={tint} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={colors.panel} />
            <Rect width="100%" height="100%" fill="url(#server-glow)" />
          </Svg>
          {body}
        </View>
      )}
    </View>
  );
}

/** The way into a server's events, above its channels as on the web, when the server has turned its calendar on. */
function EventsRow({ server }: { server: IServer }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const enabled = serverHasCalendar(server);
  const { count, reload } = useCalendarUnread(server.id, enabled);
  // events opened on the calendar screen are no longer new on the way back
  useFocusEffect(reload);
  if (!enabled) return null;
  return (
    <Pressable
      onPress={() => navigation.navigate("Calendar", { serverId: server.id })}
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `Events, ${count} new` : "Events"}
      style={({ pressed }) => [styles.channel, styles.events, pressed && styles.channelPressed]}>
      <Icon name="calendar-days" size={17} color={colors.text} />
      <Text style={[styles.channelName, styles.channelNameUnread]} numberOfLines={1}>
        Events
      </Text>
      <UnreadBadge count={count} />
      <Icon name="chevron-right" size={16} color={colors.faint} />
    </Pressable>
  );
}

function TextChannelRow({
  channel,
  unread,
  mentions,
  onPress,
}: {
  channel: IChannel;
  unread: number;
  mentions: number;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const openMenu = useChannelMenu(channel);
  const active = unread > 0 || mentions > 0;
  // the row's icons take its name's colour, as the web's take the row's
  const tone = active ? colors.text : colors.muted;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={openMenu}
      accessibilityRole="button"
      accessibilityHint="Touch and hold for channel options"
      style={({ pressed }) => [styles.channel, pressed && styles.channelPressed]}>
      <Icon name="hash" size={17} color={tone} />
      <Text style={[styles.channelName, active && styles.channelNameUnread]} numberOfLines={1}>
        {channel.name ?? "channel"}
      </Text>
      {channel.isPrivate ? <Icon name="lock" size={12} color={tone} /> : null}
      {channel.isNsfw ? <Text style={styles.count}>18+</Text> : null}
      <Badges unread={unread} mentions={mentions} />
    </Pressable>
  );
}

function VoiceChannelRow({ channel, onPress }: { channel: IChannel; onPress: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const call = useCall();
  const navigation = useNavigation<RootNavigation>();
  const users = useVoiceUsers(channel.id, channel.serverId);
  const openMenu = useChannelMenu(channel);
  const here = call.channelId === channel.id;
  const tone = here ? colors.accent : colors.muted;
  const count = users.length;

  return (
    <View>
      <Pressable
        onPress={onPress}
        onLongPress={openMenu}
        accessibilityRole="button"
        accessibilityHint={openMenu ? "Touch and hold for channel options" : undefined}
        style={({ pressed }) => [styles.channel, here && styles.channelCurrent, pressed && styles.channelPressed]}>
        <Icon name="headphones" size={17} color={tone} />
        <Text style={[styles.channelName, here && styles.channelNameCurrent]} numberOfLines={1}>
          {channel.name ?? "voice"}
        </Text>
        {channel.isPrivate ? <Icon name="lock" size={12} color={tone} /> : null}
        {channel.isNsfw ? <Text style={styles.count}>18+</Text> : null}
        {count > 0 || channel.userLimit ? (
          <Text style={styles.count}>{channel.userLimit ? `${count}/${channel.userLimit}` : count}</Text>
        ) : null}
      </Pressable>
      <ChannelActivityIndicator
        channelId={channel.id}
        onPress={() => navigation.navigate("VoiceStage", { channelId: channel.id, serverId: channel.serverId })}
      />
      <VoiceUserList users={users} />
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  center: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 40,
  },
  content: {
    paddingHorizontal: 12,
  },
  banner: {
    aspectRatio: 2.2,
    marginBottom: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
    backgroundColor: colors.panel,
  },
  bannerFill: {
    flex: 1,
  },
  bannerShade: {
    ...StyleSheet.absoluteFill,
    backgroundColor: alpha(colors.bg, 0.4),
  },
  bannerBody: {
    flex: 1,
    justifyContent: "space-between",
    padding: 10,
  },
  bannerTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  nameplate: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: alpha(colors.panel, 0.9),
  },
  nameplatePressed: {
    backgroundColor: colors.accentBg,
  },
  nameText: {
    flex: 1,
    minWidth: 0,
  },
  serverName: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.3,
  },
  serverMeta: {
    ...type.tiny,
    marginTop: 2,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 20,
    paddingBottom: 8,
  },
  sectionTitle: {
    ...type.label,
    flexShrink: 1,
  },
  channel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 10,
    borderRadius: 9,
  },
  channelCurrent: {
    backgroundColor: colors.accentBg,
  },
  events: {
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  channelPressed: {
    backgroundColor: colors.surface,
  },
  channelName: {
    flex: 1,
    color: colors.muted,
    fontSize: 15,
  },
  channelNameUnread: {
    color: colors.text,
    fontWeight: "600",
  },
  channelNameCurrent: {
    color: colors.accent,
    fontWeight: "500",
  },
  count: {
    color: colors.faint,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  emptyTitle: {
    ...type.heading,
  },
  emptyText: {
    ...type.small,
    textAlign: "center",
    color: colors.faint,
  },
  emptyChannels: {
    ...type.small,
    color: colors.faint,
    padding: 18,
  },
  loading: {
    marginTop: 40,
  },
}));
