import React, { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Keyboard, Platform, Pressable, RefreshControl, View } from "react-native";
import { useNavigation } from "@react-navigation/native";

import type { IChannel } from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { useDockClearance } from "../components/Dock";
import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ConnectionPill, ScreenHeader } from "../components/ScreenHeader";
import { MarkAllReadButton } from "../components/MarkAllReadButton";
import { PeopleSheet, type PeopleMode } from "../components/PeopleSheet";
import { Text } from "../components/Text";
import { Badges } from "../components/UnreadBadge";
import { UserPressable } from "../components/UserPressable";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useUserProfile } from "../contexts/UserProfileContext";
import { useMentionLabel } from "../hooks/useMentionLabel";
import { formatShortTimestamp, privateChannelName } from "../lib/format";
import { previewText } from "../lib/messageContent";
import type { RootNavigation } from "../navigation/types";
import { alpha, radius } from "../theme";

export function ChatsScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const navigation = useNavigation<RootNavigation>();
  const { privateChannels, privateLoaded, incomingRequests, refresh } = useData();
  const clearance = useDockClearance();
  const [refreshing, setRefreshing] = useState(false);
  const [peopleMode, setPeopleMode] = useState<PeopleMode | null>(null);
  const pendingChannel = useRef<number | null>(null);

  const finishOpen = useCallback(() => {
    if (pendingChannel.current === null) return;
    const channelId = pendingChannel.current;
    pendingChannel.current = null;
    navigation.navigate("Channel", { channelId, serverId: null });
  }, [navigation]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }, [refresh]);

  return (
    <Screen>
      <ScreenHeader
        label="Friends"
        title="Messages"
        right={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ConnectionPill />
            <MarkAllReadButton
              channelIds={privateChannels.map((channel) => channel.id)}
              label="Mark all conversations as read"
            />
          </View>
        }
      />
      <View style={styles.actions}>
        <Button title="New chat" icon="plus" onPress={() => setPeopleMode("chat")} style={styles.action} />
        <Button
          title="Add friends"
          icon="users"
          variant="secondary"
          onPress={() => setPeopleMode("add")}
          style={styles.action}
        />
      </View>
      <Pressable onPress={() => setPeopleMode("friends")} accessibilityRole="button" style={styles.friendsLink}>
        <Icon name="users" size={18} color={colors.muted} />
        <Text style={styles.friendsLabel}>Friends & requests</Text>
        <Badges unread={incomingRequests.length} mentions={0} />
        <Icon name="chevron-right" size={18} color={colors.faint} />
      </Pressable>
      <FlatList
        data={privateChannels}
        keyExtractor={(channel) => String(channel.id)}
        renderItem={({ item }) => (
          <ConversationRow
            channel={item}
            onPress={() => navigation.navigate("Channel", { channelId: item.id, serverId: null })}
          />
        )}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: clearance, flexGrow: 1 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.accent}
            colors={[colors.accent]}
            progressBackgroundColor={colors.panel}
          />
        }
        ListEmptyComponent={
          privateLoaded ? (
            <View style={styles.empty}>
              <Icon name="message-circle" size={28} color={colors.faint} />
              <Text style={styles.emptyTitle}>No conversations yet</Text>
              <Text style={styles.emptyText}>Direct messages and group chats you're in show up here.</Text>
            </View>
          ) : (
            <ActivityIndicator color={colors.accent} style={styles.loading} />
          )
        }
      />
      <PeopleSheet
        mode={peopleMode}
        onClose={() => setPeopleMode(null)}
        onDismiss={finishOpen}
        onOpenChannel={(channelId) => {
          pendingChannel.current = channelId;
          Keyboard.dismiss();
          setPeopleMode(null);
          // iOS waits for the sheet's native dismissal before pushing a screen.
          if (Platform.OS !== "ios") finishOpen();
        }}
      />
    </Screen>
  );
}

function ConversationRow({ channel, onPress }: { channel: IChannel; onPress: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { user } = useSession();
  const { unread, displayName, markChannelRead } = useData();
  const { openActions } = useUserProfile();
  const mentionLabel = useMentionLabel(null);

  const others = (channel.members ?? []).filter((member) => member.userId !== user?.id);
  const isGroup = others.length > 1;
  const other = others[0]?.user;
  const name = privateChannelName(channel, user?.id ?? null);
  const count = unread.channels[channel.id] ?? 0;
  const mentions = unread.mentions.channels[channel.id] ?? 0;

  const last = channel.lastMessage;
  let preview = "No messages yet";
  if (last) {
    const text = previewText(last.content, mentionLabel) || (last.hasMedia ? "Sent an attachment" : "");
    const who =
      last.createdBy === user?.id
        ? "You"
        : isGroup
          ? last.createdBy === null
            ? "Deleted user"
            : displayName(last.createdBy, null)
          : null;
    preview = who ? `${who}: ${text}` : text;
  }

  return (
    <Pressable
      onPress={onPress}
      onLongPress={() =>
        Alert.alert(name, undefined, [
          {
            text: "Mark all as read",
            onPress: () =>
              void markChannelRead(channel.id).catch(() =>
                Alert.alert("Couldn't mark the conversation as read", "Try again."),
              ),
          },
          ...(!isGroup && other
            ? [{ text: "User actions", onPress: () => openActions({ userId: other.id, user: other }) }]
            : []),
          { text: "Cancel", style: "cancel" },
        ])
      }
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}`}
      accessibilityHint="Touch and hold for conversation actions"
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      {isGroup || !other ? (
        <View style={styles.groupIcon}>
          <Icon name="users" size={20} color={colors.accent} />
        </View>
      ) : (
        <UserPressable target={{ userId: other.id, user: other }}>
          <Avatar
            name={name}
            media={other.icon}
            shape={other.avatarShape}
            turbo={other.turbo}
            status={"activeStatus" in other ? other.activeStatus : null}
            mobilePlatform={other.mobilePlatform}
            surface={colors.bg}
            size={44}
          />
        </UserPressable>
      )}
      <View style={styles.rowText}>
        <View style={styles.rowTop}>
          <Text style={[styles.name, count > 0 && styles.nameUnread]} numberOfLines={1}>
            {name}
          </Text>
          {channel.lastMessageAt ? (
            <Text style={styles.time}>{formatShortTimestamp(channel.lastMessageAt)}</Text>
          ) : null}
        </View>
        <View style={styles.rowTop}>
          <Text style={[styles.preview, count > 0 && styles.previewUnread]} numberOfLines={1}>
            {preview}
          </Text>
          <Badges unread={count} mentions={mentions} />
        </View>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  actions: { flexDirection: "row", gap: 10, paddingHorizontal: 20, paddingBottom: 10 },
  action: { flex: 1, paddingHorizontal: 10 },
  friendsLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 24,
    minHeight: 44,
    marginBottom: 8,
  },
  friendsLabel: { ...type.small, flex: 1, color: colors.muted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 9,
  },
  rowPressed: {
    backgroundColor: alpha(colors.accent, 0.11),
  },
  groupIcon: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.accent, 0.14),
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  name: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
  },
  nameUnread: {
    fontWeight: "700",
  },
  time: {
    ...type.tiny,
  },
  preview: {
    flex: 1,
    ...type.small,
    color: colors.faint,
  },
  previewUnread: {
    color: colors.muted,
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 40,
  },
  emptyTitle: {
    ...type.heading,
  },
  emptyText: {
    ...type.small,
    textAlign: "center",
    color: colors.faint,
  },
  loading: {
    marginTop: 40,
  },
}));
