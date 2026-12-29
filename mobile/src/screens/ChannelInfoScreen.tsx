import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, SectionList, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  api,
  ChannelType,
  describeSlowMode,
  groupMembersByRole,
  roleNameColor,
  SocketEventType,
  toApiErrorResponse,
  UserActiveStatusLabels,
  type IChannelPin,
  type IServerRole,
  type IUserFull,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { UserPressable } from "../components/UserPressable";
import { BotBadge } from "../components/BotBadge";
import { Icon, type IconName } from "../components/Icon";
import { CustomStatus } from "../components/StatusEmoji";
import { Text } from "../components/Text";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useMentionLabel } from "../hooks/useMentionLabel";
import { formatShortTimestamp, privateChannelName, userDisplayName } from "../lib/format";
import { previewText } from "../lib/messageContent";
import type { RootStackParamList } from "../navigation/types";
import { alpha, radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "ChannelInfo">;
type Tab = "about" | "pinned" | "members";

interface Member {
  id: number;
  name: string;
  user: IUserFull;
  activeStatus: IUserFull["activeStatus"];
}

/** A channel's topic, pins and who's in it: what the web keeps in its header menus and member sidebar. */
export function ChannelInfoScreen({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { channelId, serverId } = route.params;
  const insets = useSafeAreaInsets();
  const { user } = useSession();
  const { findChannel, servers } = useData();
  const [tab, setTab] = useState<Tab>("about");

  const channel = findChannel(channelId);
  const server = serverId !== null ? servers.find((entry) => entry.id === serverId) : undefined;
  const isPrivate = channel?.type === ChannelType.PRIVATE;
  const title = channel
    ? isPrivate
      ? privateChannelName(channel, user?.id ?? null)
      : (channel.name ?? "channel")
    : "";

  return (
    <View style={[styles.screen, { paddingBottom: insets.bottom }]}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <View style={styles.headerText}>
          <Text style={styles.label}>{isPrivate ? "Conversation" : (server?.name ?? "Channel")}</Text>
          <Text style={styles.title} numberOfLines={1}>
            {isPrivate ? title : `#${title}`}
          </Text>
        </View>
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={10}
          accessibilityLabel="Close"
          style={({ pressed }) => [styles.close, pressed && styles.closePressed]}>
          <Icon name="x" size={20} color={colors.muted} />
        </Pressable>
      </View>

      <View style={styles.tabs}>
        {(["about", "pinned", "members"] as const).map((entry) => (
          <Pressable
            key={entry}
            onPress={() => setTab(entry)}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === entry }}
            style={[styles.tab, tab === entry && styles.tabActive]}>
            <Text style={[styles.tabText, tab === entry && styles.tabTextActive]}>
              {entry === "about" ? "About" : entry === "pinned" ? "Pinned" : "Members"}
            </Text>
          </Pressable>
        ))}
      </View>

      {tab === "about" ? (
        <About channelId={channelId} />
      ) : tab === "pinned" ? (
        <Pinned
          channelId={channelId}
          serverId={serverId}
          onOpen={(messageId) => navigation.popTo("Channel", { channelId, serverId, jumpTo: messageId })}
        />
      ) : (
        <Members channelId={channelId} serverId={serverId} />
      )}
    </View>
  );
}

function About({ channelId }: { channelId: number }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { findChannel } = useData();
  const channel = findChannel(channelId);
  if (!channel) return null;

  const kind =
    channel.type === ChannelType.PRIVATE
      ? "Conversation"
      : channel.type === ChannelType.SERVER_VOICE
        ? "Voice channel"
        : "Text channel";
  const rows: { icon: IconName; label: string; value: string }[] = [
    {
      icon:
        channel.type === ChannelType.SERVER_VOICE
          ? "volume-2"
          : channel.type === ChannelType.PRIVATE
            ? "users"
            : "hash",
      label: "Type",
      value: kind,
    },
  ];
  if (channel.type !== ChannelType.PRIVATE) {
    rows.push({ icon: "lock", label: "Access", value: channel.isPrivate ? "Private" : "Everyone in the server" });
  }
  if (channel.type === ChannelType.SERVER_TEXT) {
    rows.push({ icon: "timer", label: "Slow mode", value: describeSlowMode(channel.slowModeSeconds ?? 0) });
  }
  if (channel.type === ChannelType.SERVER_VOICE) {
    rows.push({ icon: "users", label: "User limit", value: channel.userLimit ? String(channel.userLimit) : "None" });
  }

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Text style={styles.section}>Topic</Text>
      <View style={styles.card}>
        <Text style={channel.description ? styles.topic : styles.empty}>{channel.description || "No topic set."}</Text>
      </View>
      <Text style={styles.section}>Details</Text>
      <View style={styles.card}>
        {rows.map((row, index) => (
          <View key={row.label} style={[styles.row, index < rows.length - 1 && styles.rowDivider]}>
            <Icon name={row.icon} size={16} color={colors.muted} />
            <Text style={styles.rowLabel}>{row.label}</Text>
            <Text style={styles.rowValue}>{row.value}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function Pinned({
  channelId,
  serverId,
  onOpen,
}: {
  channelId: number;
  serverId: number | null;
  onOpen: (messageId: number) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { socket } = useSocket();
  const { displayName, findUser } = useData();
  const mentionLabel = useMentionLabel(serverId);
  const [pins, setPins] = useState<IChannelPin[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.message.getChannelPins(channelId);
      setPins(response.pins);
      setError(null);
    } catch (caught) {
      setError(toApiErrorResponse(caught).message ?? "Couldn't load the pinned messages.");
    }
  }, [channelId]);

  useEffect(() => {
    void load();
    const refresh = (payload: { channelId?: number }) => {
      if (Number(payload?.channelId) === channelId) void load();
    };
    const unsubscribe = [
      socket.on(SocketEventType.CHANNEL_MESSAGE_PINNED, refresh),
      socket.on(SocketEventType.CHANNEL_MESSAGE_UNPINNED, refresh),
    ];
    return () => unsubscribe.forEach((off) => off());
  }, [socket, channelId, load]);

  if (error) return <Text style={[styles.empty, styles.padded]}>{error}</Text>;
  if (!pins) return <ActivityIndicator color={colors.accent} style={styles.loading} />;
  if (pins.length === 0) {
    return (
      <View style={styles.emptyState}>
        <Icon name="pin" size={26} color={colors.faint} />
        <Text style={styles.empty}>Nothing's pinned here yet.</Text>
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.body}>
      {pins.map((pin) => {
        const message = pin.message;
        const author = message.systemType
          ? "Server"
          : message.createdBy === null
            ? "Deleted user"
            : displayName(message.createdBy, serverId, message.author);
        const authorUser =
          (message.createdBy === null ? null : findUser(message.createdBy, serverId)) ?? message.author;
        const text =
          previewText(message.content ?? "", mentionLabel) ||
          ((message.media?.length ?? 0) > 0 ? `${message.media!.length} attachment(s)` : "");
        return (
          <Pressable
            key={pin.id}
            onPress={() => onOpen(message.id)}
            style={({ pressed }) => [styles.pin, pressed && styles.pinPressed]}>
            <Avatar
              name={author}
              media={authorUser?.icon}
              shape={authorUser?.avatarShape}
              turbo={authorUser?.turbo}
              size={36}
            />
            <View style={styles.pinText}>
              <View style={styles.pinMeta}>
                <Text style={styles.pinAuthor} numberOfLines={1}>
                  {author}
                </Text>
                {message.author?.isBot ? <BotBadge /> : null}
                <Text style={styles.pinTime}>{formatShortTimestamp(message.createdAt)}</Text>
              </View>
              <Text style={styles.pinBody} numberOfLines={4}>
                {text}
              </Text>
              <Text style={styles.pinBy}>
                Pinned by {pin.pinnedBy ? displayName(pin.pinnedBy.id, serverId, pin.pinnedBy) : "Deleted user"}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function Members({ channelId, serverId }: { channelId: number; serverId: number | null }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { findChannel, servers, displayName } = useData();
  const channel = findChannel(channelId);
  const server = serverId !== null ? servers.find((entry) => entry.id === serverId) : undefined;

  const { groups, rolesByUserId } = useMemo(() => {
    const byName = (a: Member, b: Member) => a.name.localeCompare(b.name);
    if (server) {
      const roles = new Map<number, IServerRole[]>(
        (server.members ?? []).map((member) => [member.userId, member.roles ?? []]),
      );
      const members: Member[] = (server.members ?? []).map((member) => ({
        id: member.userId,
        name: member.nickname || userDisplayName(member.user),
        user: member.user,
        activeStatus: member.user.activeStatus,
      }));
      return { groups: groupMembersByRole(members, roles, byName), rolesByUserId: roles };
    }
    const members: Member[] = (channel?.members ?? []).map((member) => ({
      id: member.userId,
      name: displayName(member.userId, null, member.user),
      user: member.user,
      activeStatus: member.user.activeStatus,
    }));
    return { groups: groupMembersByRole(members, new Map(), byName), rolesByUserId: new Map<number, IServerRole[]>() };
  }, [server, channel, displayName]);

  const sections = groups.map((group) => ({ key: String(group.key), title: group.title, data: group.members }));

  return (
    <SectionList
      sections={sections}
      keyExtractor={(member) => String(member.id)}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.body}
      renderSectionHeader={({ section }) => (
        <Text style={styles.section}>
          {section.title} — {section.data.length}
        </Text>
      )}
      renderItem={({ item }) => {
        const offline = !item.activeStatus || item.activeStatus === "offline";
        const status = item.user.statusMessage || null;
        const mobile = item.activeStatus === "online" && !!item.user.mobilePlatform;
        return (
          <UserPressable
            target={{ userId: item.id, serverId, user: item.user }}
            style={[styles.member, offline && styles.memberOffline]}>
            <Avatar
              name={item.name}
              media={item.user.icon}
              shape={item.user.avatarShape}
              turbo={item.user.turbo}
              status={item.activeStatus ?? "offline"}
              mobilePlatform={item.user.mobilePlatform}
              size={32}
            />
            <View style={styles.memberText}>
              <Text
                style={[styles.memberName, { color: roleNameColor(rolesByUserId.get(item.id)) ?? colors.text }]}
                numberOfLines={1}>
                {item.name}
              </Text>
              {item.user.isBot ? <BotBadge /> : null}
              {mobile ? <Text style={styles.memberStatus}>Online - Mobile</Text> : null}
              {!offline && (status || item.user.statusEmoji) ? (
                <Text style={styles.memberStatus} numberOfLines={1}>
                  <CustomStatus emoji={item.user.statusEmoji} message={status} size={16} />
                </Text>
              ) : !offline && !mobile && item.activeStatus ? (
                <Text style={styles.memberStatus}>{UserActiveStatusLabels[item.activeStatus]}</Text>
              ) : null}
            </View>
          </UserPressable>
        );
      }}
    />
  );
}

const useStyles = makeStyles((colors, type) => ({
  screen: {
    flex: 1,
    backgroundColor: colors.overlay,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 12,
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  label: {
    ...type.label,
    color: colors.accent,
  },
  title: {
    ...type.title,
  },
  close: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  closePressed: {
    backgroundColor: colors.surfaceHover,
  },
  tabs: {
    flexDirection: "row",
    gap: 6,
    marginHorizontal: 16,
    padding: 4,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  tab: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 9,
    borderRadius: radius.lg,
  },
  tabActive: {
    backgroundColor: colors.accentBg,
  },
  tabText: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "500",
  },
  tabTextActive: {
    color: colors.accent,
    fontWeight: "600",
  },
  body: {
    padding: 16,
    gap: 8,
  },
  section: {
    ...type.label,
    marginTop: 10,
    marginBottom: 4,
    marginLeft: 4,
  },
  card: {
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  topic: {
    ...type.body,
    padding: 14,
  },
  empty: {
    ...type.small,
    color: colors.faint,
    padding: 14,
    textAlign: "center",
  },
  padded: {
    marginTop: 20,
  },
  emptyState: {
    alignItems: "center",
    gap: 4,
    marginTop: 48,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 14,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  rowLabel: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
  },
  rowValue: {
    color: colors.muted,
    fontSize: 14,
  },
  loading: {
    marginTop: 40,
  },
  pin: {
    flexDirection: "row",
    gap: 12,
    padding: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  pinPressed: {
    backgroundColor: colors.surface,
  },
  pinText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  pinMeta: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  pinAuthor: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 14,
    fontWeight: "600",
  },
  pinTime: {
    ...type.tiny,
  },
  pinBody: {
    color: alpha(colors.text, 0.9),
    fontSize: 14,
    lineHeight: 20,
  },
  pinBy: {
    ...type.tiny,
    marginTop: 2,
  },
  member: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  memberOffline: {
    opacity: 0.55,
  },
  memberText: {
    flex: 1,
    minWidth: 0,
  },
  memberName: {
    fontSize: 15,
    fontWeight: "500",
  },
  memberStatus: {
    color: alpha(colors.text, 0.5),
    fontSize: 11,
    marginTop: 1,
  },
}));
