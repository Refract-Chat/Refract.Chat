import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, SectionList, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ChannelType } from "@refract-chat/sdk";

import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { privateChannelName } from "../lib/format";
import { incomingShares, shareTargets, type IncomingShare, type ShareTarget } from "../lib/incomingShare";
import type { RootStackParamList } from "../navigation/types";
import { alpha, radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "ShareTarget">;

/** "2 photos, 1 file": what a share's files are, in a few words */
export function describeSharedFiles(files: IncomingShare["files"]): string {
  const images = files.filter((file) => file.isImage).length;
  const videos = files.filter((file) => !file.isImage && file.mimeType.startsWith("video/")).length;
  const others = files.length - images - videos;
  const parts: string[] = [];
  if (images) parts.push(`${images} ${images === 1 ? "photo" : "photos"}`);
  if (videos) parts.push(`${videos} ${videos === 1 ? "video" : "videos"}`);
  if (others) parts.push(`${others} ${others === 1 ? "file" : "files"}`);
  return parts.join(", ");
}

/**
 * Where something shared from another app goes: a direct message, a group
 * chat or a channel, opened with it in the composer, ready to send.
 */
export function ShareTargetScreen({ navigation }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { user } = useSession();
  const { privateChannels, servers, serversLoaded, channelsByServer, loadServerChannels, can } = useData();
  const share = useSyncExternalStore(incomingShares.subscribe, incomingShares.current);
  const [query, setQuery] = useState("");

  // the channels of servers not opened yet, to choose from too
  const requested = useRef(new Set<number>());
  useEffect(() => {
    for (const server of servers) {
      if (channelsByServer[server.id] || requested.current.has(server.id)) continue;
      requested.current.add(server.id);
      void loadServerChannels(server.id).catch(() => undefined);
    }
  }, [servers, channelsByServer, loadServerChannels]);

  // leaving any way but by choosing a conversation drops the share
  const chosen = useRef(false);
  useEffect(
    () =>
      navigation.addListener("beforeRemove", () => {
        if (!chosen.current) incomingShares.discard();
      }),
    [navigation],
  );

  const sections = useMemo(
    () =>
      shareTargets({
        privateChannels,
        servers,
        channelsByServer,
        can,
        privateName: (channel) => privateChannelName(channel, user?.id ?? null),
        withFiles: (share?.files.length ?? 0) > 0,
        query,
      }),
    [privateChannels, servers, channelsByServer, can, user?.id, share, query],
  );
  const loadingChannels = !serversLoaded || servers.some((server) => !channelsByServer[server.id]);

  const choose = (target: ShareTarget) => {
    chosen.current = true;
    incomingShares.deliver(target.channel.id);
    const serverId = target.channel.type === ChannelType.PRIVATE ? null : (target.channel.serverId ?? null);
    navigation.replace("Channel", { channelId: target.channel.id, serverId });
  };

  const files = share ? describeSharedFiles(share.files) : "";
  return (
    <Screen>
      <ScreenHeader label="Share" title="Send to" onBack={() => navigation.goBack()} right={null} />
      {share ? (
        <>
          <View style={styles.preview}>
            {share.text ? (
              <Text style={styles.previewText} numberOfLines={3}>
                {share.text}
              </Text>
            ) : null}
            {files ? (
              <View style={styles.previewFiles}>
                <Icon name="paperclip" size={14} color={colors.muted} />
                <Text style={styles.previewMeta} numberOfLines={1}>
                  {files}
                </Text>
              </View>
            ) : null}
            {share.dropped > 0 ? (
              <Text style={styles.previewMeta}>
                {share.dropped} {share.dropped === 1 ? "file" : "files"} couldn't be added.
              </Text>
            ) : null}
          </View>
          <View style={styles.search}>
            <TextField
              accessibilityLabel="Search conversations"
              placeholder="Search conversations"
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={100}
            />
          </View>
          <SectionList
            sections={sections}
            keyExtractor={(target) => String(target.channel.id)}
            keyboardShouldPersistTaps="handled"
            stickySectionHeadersEnabled={false}
            contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 24 }}
            renderSectionHeader={({ section }) => (
              <Text style={styles.sectionTitle} numberOfLines={1}>
                {section.title}
              </Text>
            )}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => choose(item)}
                accessibilityRole="button"
                accessibilityLabel={`Send to ${item.title}`}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
                <View style={styles.rowIcon}>
                  <Icon
                    name={item.channel.type === ChannelType.PRIVATE ? "message-circle" : "hash"}
                    size={18}
                    color={colors.muted}
                  />
                </View>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.title}
                </Text>
              </Pressable>
            )}
            ListEmptyComponent={
              loadingChannels ? (
                <ActivityIndicator color={colors.accent} style={styles.loading} />
              ) : (
                <Text style={styles.empty}>
                  {query.trim()
                    ? "No conversations match."
                    : share.files.length > 0
                      ? "There's nowhere you can send files yet."
                      : "There's nowhere you can send messages yet."}
                </Text>
              )
            }
          />
        </>
      ) : (
        <Text style={styles.empty}>Nothing is waiting to be shared.</Text>
      )}
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  preview: {
    marginHorizontal: 20,
    marginBottom: 12,
    padding: 12,
    gap: 6,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  previewText: {
    ...type.body,
  },
  previewFiles: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  previewMeta: {
    ...type.small,
    color: colors.muted,
  },
  search: {
    paddingHorizontal: 20,
    paddingBottom: 4,
  },
  sectionTitle: {
    ...type.label,
    paddingHorizontal: 12,
    paddingTop: 18,
    paddingBottom: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 9,
  },
  rowPressed: {
    backgroundColor: alpha(colors.accent, 0.11),
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  rowTitle: {
    ...type.body,
    flex: 1,
  },
  loading: {
    marginTop: 32,
  },
  empty: {
    ...type.small,
    color: colors.muted,
    textAlign: "center",
    paddingHorizontal: 32,
    marginTop: 32,
  },
}));
