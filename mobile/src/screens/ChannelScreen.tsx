import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Share,
  View,
  type ImageURISource,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  ChannelType,
  reactionKey,
  sortTypingNames,
  toApiErrorResponse,
  type IMedia,
  type IMessage,
  type IMessageReaction,
  type IMessageReactionInput,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { CallBar } from "../components/CallBar";
import { CallingIndicator } from "../components/CallingIndicator";
import { NsfwChannelGate } from "../components/NsfwChannelGate";
import { Composer } from "../components/Composer";
import { EmojiPickerSheet } from "../components/EmojiPickerSheet";
import { Icon } from "../components/Icon";
import { MessageActionsSheet, type MessageShareActions } from "../components/MessageActionsSheet";
import { MessageItem } from "../components/MessageItem";
import { Screen } from "../components/Screen";
import { Text } from "../components/Text";
import { useCall } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { useToast } from "../contexts/ToastContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useUserProfile } from "../contexts/UserProfileContext";
import { useChannelMessages, type PendingAttachment } from "../hooks/useChannelMessages";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { useConversationKeyboard } from "../hooks/useConversationKeyboard";
import { useEmojiUsage } from "../hooks/useEmojiUsage";
import { useConversationKeyboardLayout } from "../hooks/useKeyboardVisible";
import { IMAGE_ACTION_DONE, useImageActions, type ImageAction } from "../hooks/useImageActions";
import { useMentionCandidates } from "../hooks/useMentionCandidates";
import { useMentionLabel } from "../hooks/useMentionLabel";
import { useSwipeBack } from "../hooks/useSwipeBack";
import { openAttachment } from "../lib/attachments";
import { incomingShares } from "../lib/incomingShare";
import { cachedAttachmentUri, isAudioMedia, isImageMedia, isVideoMedia } from "../lib/media";
import { messageLink, shareableText } from "../lib/messageContent";
import { findMessageForJump } from "../lib/messageJump";
import { firstUnreadMessageId, messageRuns, startsMessageGroup } from "../lib/messageRows";
import { dismissPushNotifications } from "../lib/pushNotifications";
import { privateChannelName, sameDay } from "../lib/format";
import { backFromChannel } from "../navigation/swipeBack";
import type { RootStackParamList } from "../navigation/types";
import { alpha, radius } from "../theme";

type Props = NativeStackScreenProps<RootStackParamList, "Channel">;

// a pause longer than this starts a new run of messages, with the name shown again
const GROUP_GAP_MS = 7 * 60 * 1000;
// how far up the list scrolls before the jump-to-latest pill shows
const JUMP_PILL_OFFSET = 600;
const HIGHLIGHT_MS = 1600;

export function ChannelScreen({ navigation, route }: Props) {
  // Navigating from a notification can reuse the route with a different channel.
  // Reset its message cache and pending jumps before the new channel is rendered.
  return (
    <NsfwChannelGate
      key={route.params.channelId}
      channelId={route.params.channelId}
      serverId={route.params.serverId}
      onBack={() => navigation.goBack()}>
      <ChannelConversation navigation={navigation} route={route} />
    </NsfwChannelGate>
  );
}

function ChannelConversation({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { channelId, serverId, jumpTo } = route.params;
  const insets = useSafeAreaInsets();
  const { user, instanceUrl, token } = useSession();
  const cacheOwner = useCacheOwner();
  const { findChannel, servers, displayName, setActiveChannel, markRead, can, unread, selectServer } = useData();
  const call = useCall();
  const { openProfile, openActions } = useUserProfile();

  const channel = findChannel(channelId);
  const server = serverId !== null ? servers.find((entry) => entry.id === serverId) : undefined;
  const isPrivate = serverId === null;

  const manageMessages = can("manage_messages", channel);
  const {
    messages,
    getMessages,
    loading,
    loadingOlder,
    hasOlder,
    error,
    typing,
    pinnedIds,
    slowModeUntil,
    loadOlder,
    loadLatest,
    reload,
    send,
    edit,
    remove,
    discardFailed,
    resendQueued,
    discardQueued,
    toggleReaction,
    react,
    setPinned,
    notifyTyping,
    stopTyping,
  } = useChannelMessages(channelId, { seconds: channel?.slowModeSeconds ?? 0, exempt: manageMessages });

  // a reaction counts towards the quick reactions when it is added, not taken back, as on the web
  const { recordEmojiUse } = useEmojiUsage();
  const toggleChip = useCallback(
    (message: IMessage, reaction: IMessageReaction) => {
      if (!reaction.me) recordEmojiUse([reaction.emojiKey]);
      return toggleReaction(message, reaction);
    },
    [toggleReaction, recordEmojiUse],
  );
  const reactWith = useCallback(
    (message: IMessage, reaction: IMessageReactionInput) => {
      const key = reactionKey(reaction);
      if (!message.reactions?.some((entry) => entry.me && entry.emojiKey === key)) recordEmojiUse([key]);
      void react(message, reaction);
    },
    [react, recordEmojiUse],
  );

  const listRef = useRef<FlatList<IMessage>>(null);
  const keyboard = useConversationKeyboardLayout();
  const [showJump, setShowJump] = useState(false);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [actionsFor, setActionsFor] = useState<IMessage | null>(null);
  // the picture a long press was on, kept after the sheet closes: its action runs once the sheet has gone
  const [actionsImage, setActionsImage] = useState<IMedia | null>(null);
  const [pickerFor, setPickerFor] = useState<IMessage | null>(null);
  const [replyTo, setReplyTo] = useState<IMessage | null>(null);
  const [editing, setEditing] = useState<IMessage | null>(null);

  const title = channel
    ? isPrivate
      ? privateChannelName(channel, user?.id ?? null)
      : (channel.name ?? "channel")
    : "";
  const others = (channel?.members ?? []).filter((member) => member.userId !== user?.id);
  const directPeer = isPrivate && others.length === 1 ? others[0].user : null;
  const isVoice = channel?.type === ChannelType.SERVER_VOICE;

  // new messages here aren't unread while it's on screen, and its notifications have been seen
  useFocusEffect(
    useCallback(() => {
      setActiveChannel(channelId);
      void dismissPushNotifications((target) => target.channelId === channelId && target.type !== "incoming_call");
      return () => setActiveChannel(null);
    }, [channelId, setActiveChannel]),
  );

  // where the NEW divider goes: worked out once, from how many were unread on arrival
  const unreadOnArrival = useRef(unread.channels[channelId] ?? 0);
  const [firstUnreadId, setFirstUnreadId] = useState<number | null>(null);
  const placedDivider = useRef(false);
  useEffect(() => {
    if (placedDivider.current || loading) return;
    placedDivider.current = true;
    setFirstUnreadId(firstUnreadMessageId(messages, unreadOnArrival.current, user?.id ?? null));
  }, [loading, messages, user?.id]);

  const newestId = messages.find((message) => message.id > 0)?.id;
  // read up to the instance's newest, not what was kept from last time
  useEffect(() => {
    if (newestId && !loading) markRead(channelId, newestId);
  }, [channelId, newestId, loading, markRead]);

  let disabledReason: string | null = null;
  if (channel?.messagingRefusal === "messaging_blocked") {
    disabledReason = "You can't message each other while a block is in place.";
  } else if (channel?.messagingRefusal === "messaging_not_allowed") {
    disabledReason = `You aren't friends with ${title}, so you can't message them.`;
  } else if (channel && !can("send_messages", channel)) {
    disabledReason = "You can't send messages in this channel.";
  }

  const mentions = useMentionCandidates(channel, serverId);

  const { inputRef: composerRef, dismissOnScroll } = useConversationKeyboard({
    navigation,
    channelId,
    autoFocus: !!channel && isPrivate && !disabledReason,
    jumpTo,
  });

  const typingLine = useMemo(() => {
    const names = sortTypingNames(
      typing.map((entry) => displayName(entry.userId, serverId, { username: entry.username })),
    );
    if (names.length === 0) return null;
    if (names.length === 1) return `${names[0]} is typing…`;
    if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
    return "Several people are typing…";
  }, [typing, displayName, serverId]);

  // ---- jumping to a message: a reply's original, or a pin picked from the info screen ----
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const jumpRequest = useRef(0);
  const [scrollTarget, setScrollTarget] = useState<{ messageId: number; request: number } | null>(null);
  useEffect(
    () => () => {
      jumpRequest.current += 1;
    },
    [],
  );

  const scrollTo = useCallback((messageId: number) => {
    const index = messagesRef.current.findIndex((message) => message.id === messageId);
    if (index === -1 || !listRef.current) return false;
    listRef.current.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
    setHighlightId(messageId);
    setTimeout(() => setHighlightId((current) => (current === messageId ? null : current)), HIGHLIGHT_MS);
    return true;
  }, []);

  // Wait for the fetched message to render rather than guessing how long React will take.
  useEffect(() => {
    if (loading || !scrollTarget || !messages.some((message) => message.id === scrollTarget.messageId)) return;
    const frame = requestAnimationFrame(() => {
      if (scrollTarget.request !== jumpRequest.current) return;
      if (scrollTo(scrollTarget.messageId)) setScrollTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollTarget, messages, loading, scrollTo]);

  const jumpToMessage = useCallback(
    async (messageId: number) => {
      const request = ++jumpRequest.current;
      setScrollTarget(null);
      const isCurrent = () => request === jumpRequest.current;
      if (scrollTo(messageId)) return;
      try {
        const result = await findMessageForJump(messageId, {
          getMessages,
          loadLatest,
          loadOlder,
          isCurrent,
        });
        if (result === "found") {
          setScrollTarget({ messageId, request });
        } else if (result === "missing") {
          Alert.alert("Couldn't find that message", "It's too far back, or it was deleted.");
        }
      } catch (caught) {
        if (isCurrent()) Alert.alert("Couldn't load that message", toApiErrorResponse(caught).message);
      }
    },
    [scrollTo, getMessages, loadLatest, loadOlder],
  );

  // handled once, then cleared, so picking the same pin again jumps again
  useEffect(() => {
    if (!jumpTo || loading || (error && messages.length === 0)) return;
    navigation.setParams({ jumpTo: undefined });
    void jumpToMessage(jumpTo);
  }, [jumpTo, loading, error, messages.length, jumpToMessage, navigation]);

  // ---- message actions ----
  const isMine = (message: IMessage) => message.createdBy === user?.id;

  const retry = useCallback(
    (message: IMessage) => {
      // one our instance held for another and gave up on is still the same message there: sent again as itself
      if (message.queued) {
        void resendQueued(message).then((failure) => {
          if (failure) Alert.alert("Couldn't send that message", failure);
        });
        return;
      }
      discardFailed(message.id);
      void send(message.content);
    },
    [discardFailed, resendQueued, send],
  );
  const discard = useCallback(
    (message: IMessage) => {
      // held, or given up on, by our instance: it is told, so it doesn't send it after all
      if (message.queued) {
        void discardQueued(message).then((failure) => {
          if (failure) Alert.alert("Couldn't discard that message", failure);
        });
        return;
      }
      discardFailed(message.id);
    },
    [discardFailed, discardQueued],
  );

  const pressReply = useCallback(
    (message: IMessage) => {
      if (message.replyTo?.id) void jumpToMessage(message.replyTo.id);
    },
    [jumpToMessage],
  );

  // from a message's actions sheet, or by swiping it
  const startReply = useCallback((message: IMessage) => {
    setEditing(null);
    setReplyTo(message);
  }, []);

  const openMessageActions = useCallback((message: IMessage, image?: IMedia) => {
    setActionsImage(image ?? null);
    setActionsFor(message);
  }, []);

  // a picture long-pressed in the conversation: saved, copied or shared without opening it first
  const toast = useToast();
  const imageActions = useImageActions((action) =>
    toast.show({ id: `image-${action}-${Date.now()}`, icon: "image", ...IMAGE_ACTION_DONE[action] }),
  );
  const actOnImage = (action: ImageAction) => {
    const media = actionsImage;
    if (!media || !instanceUrl || !cacheOwner) return;
    void imageActions.run(action, async () => {
      const uri = await cachedAttachmentUri(cacheOwner, token, media);
      // one hosted elsewhere is fetched from there, and the session is never sent with it
      const headers = token && uri.startsWith(`${instanceUrl}/`) ? { Authorization: `Bearer ${token}` } : undefined;
      return { uri, headers, filename: media.filename };
    });
  };

  const openImage = useCallback(
    (source: ImageURISource, imageTitle?: string) => navigation.navigate("ImageViewer", { source, title: imageTitle }),
    [navigation],
  );

  const openFile = useCallback(
    (media: IMedia) => {
      if (isVideoMedia(media) || isAudioMedia(media)) {
        navigation.navigate("VideoPlayer", { media });
        return;
      }
      if (!instanceUrl) return;
      openAttachment(instanceUrl, token, media).catch((caught) =>
        Alert.alert("Couldn't open that file", caught instanceof Error ? caught.message : undefined),
      );
    },
    [instanceUrl, token, navigation],
  );

  // what another app shared, once it was given to this conversation
  const incoming = useSyncExternalStore(incomingShares.subscribe, () => incomingShares.forChannel(channelId));

  // handing a message to another app through the system's share sheet: its text, a link to it, its files
  const mentionLabel = useMentionLabel(serverId);
  const shareFor = (message: IMessage | null): MessageShareActions | null => {
    if (!message || !instanceUrl) return null;
    const text = message.content ? shareableText(message.content, mentionLabel) : "";
    // one still on its way has no address yet, and its files are only on this phone
    const sent = !message.isPending && !message.isFailed && !message.queued;
    const media = message.media ?? [];
    const kinds = media.map((each): "image" | "video" | "file" =>
      isImageMedia(each) ? "image" : isVideoMedia(each) ? "video" : "file",
    );
    return {
      onText: text ? () => void Share.share({ message: text }).catch(() => undefined) : null,
      onLink: sent
        ? () => {
            const link = messageLink(instanceUrl, message.guid);
            void Share.share(Platform.OS === "ios" ? { url: link } : { message: link }).catch(() => undefined);
          }
        : null,
      files: sent
        ? media.flatMap((each, index) => {
            const kind = kinds[index];
            if (actionsImage && each.guid === actionsImage.guid) return [];
            // the only one of its kind is named by its kind, one of several by its name
            const alone = kinds.filter((other) => other === kind).length === 1;
            return [
              {
                key: `${each.guid}-${index}`,
                icon: kind,
                label: `Share ${alone || !each.filename ? kind : each.filename}`,
                onShare: () =>
                  void openAttachment(instanceUrl, token, each).catch((caught) =>
                    Alert.alert("Couldn't share that file", caught instanceof Error ? caught.message : undefined),
                  ),
              },
            ];
          })
        : [],
    };
  };

  const confirmDelete = (message: IMessage) =>
    Alert.alert("Delete message?", "This can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const failure = await remove(message);
          if (failure) Alert.alert("Couldn't delete", failure);
        },
      },
    ]);

  const togglePin = async (message: IMessage) => {
    const failure = await setPinned(message, !pinnedIds.has(message.id));
    if (failure) Alert.alert("Couldn't change the pin", failure);
  };

  const sendMessage = useCallback(
    async (content: string, attachments: PendingAttachment[]) => {
      const result = await send(content, { replyTo, attachments });
      if (!result.error || !result.restoreDraft) setReplyTo(null);
      // what was just sent is at the bottom; go there
      listRef.current?.scrollToOffset({ offset: 0, animated: true });
      return result;
    },
    [send, replyTo],
  );

  // Each header's run: its own message and those grouped under it, as the header says "Sending…" for
  // all of them. A run keeps its list while its messages are the same, so its header isn't drawn again
  const knownRuns = useRef<ReadonlyMap<number, readonly IMessage[]>>(new Map());
  const runs = useMemo(() => {
    // the list is newest first, so the message before one in time is the next item
    const opens = (index: number) => {
      const item = messages[index];
      const older = messages[index + 1];
      return (
        !older ||
        !sameDay(older.createdAt, item.createdAt) ||
        item.id === firstUnreadId ||
        startsMessageGroup(item, older, GROUP_GAP_MS)
      );
    };
    return (knownRuns.current = messageRuns(messages, opens, knownRuns.current));
  }, [messages, firstUnreadId]);

  const renderItem = useCallback(
    ({ item, index }: { item: IMessage; index: number }) => {
      // the list is newest first, so the message before this one in time is the next item
      const older = messages[index + 1];
      const showDay = !older || !sameDay(older.createdAt, item.createdAt);
      const showNew = item.id === firstUnreadId;
      const run = runs.get(item.id);
      return (
        <MessageItem
          message={item}
          serverId={serverId}
          startsGroup={!!run}
          run={run}
          showDay={showDay}
          showNew={showNew}
          pinned={pinnedIds.has(item.id)}
          highlighted={item.id === highlightId}
          onRetry={retry}
          onDiscard={discard}
          onToggleReaction={toggleChip}
          onActions={openMessageActions}
          onPressReply={pressReply}
          onSwipeReply={disabledReason ? undefined : startReply}
          onOpenImage={openImage}
          onOpenFile={openFile}
        />
      );
    },
    [
      messages,
      runs,
      serverId,
      firstUnreadId,
      pinnedIds,
      highlightId,
      retry,
      discard,
      toggleChip,
      openMessageActions,
      pressReply,
      disabledReason,
      startReply,
      openImage,
      openFile,
    ],
  );

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    setShowJump(event.nativeEvent.contentOffset.y > JUMP_PILL_OFFSET);
  }, []);

  const back = () => backFromChannel(navigation, serverId, selectServer);
  const swipe = useSwipeBack(back);

  const subtitle = isPrivate ? (others.length > 1 ? `${others.length + 1} people` : "Direct message") : server?.name;
  const inThisCall = call.channelId === channelId;
  const calling = call.outgoingCallChannelId === channelId;
  const canHangUp = inThisCall && !calling;

  return (
    <Animated.View style={[styles.flex, swipe.style]}>
      <Screen style={{ paddingBottom: keyboard.bottom }}>
        <GestureDetector gesture={swipe.headerGesture}>
          <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
            <Pressable onPress={back} hitSlop={10} style={styles.back} accessibilityLabel="Back">
              <Icon name="chevron-left" size={26} color={colors.text} />
            </Pressable>
            <Pressable
              onPress={() =>
                directPeer
                  ? openProfile({ userId: others[0].userId, serverId, user: directPeer })
                  : navigation.navigate("ChannelInfo", { channelId, serverId })
              }
              onLongPress={
                directPeer ? () => openActions({ userId: others[0].userId, serverId, user: directPeer }) : undefined
              }
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${directPeer ? "view profile" : "channel info"}`}
              accessibilityHint={directPeer ? "Long press for user actions" : undefined}
              style={styles.headerMain}>
              {directPeer ? (
                <Avatar
                  name={title}
                  media={directPeer.icon}
                  shape={directPeer.avatarShape}
                  turbo={directPeer.turbo}
                  status={directPeer.activeStatus}
                  mobilePlatform={directPeer.mobilePlatform}
                  surface={colors.panel}
                  size={34}
                />
              ) : (
                <View style={styles.headerIcon}>
                  <Icon name={isPrivate ? "users" : isVoice ? "volume-2" : "hash"} size={18} color={colors.muted} />
                </View>
              )}
              <View style={styles.headerText}>
                <Text style={styles.title} numberOfLines={1}>
                  {title}
                </Text>
                {subtitle ? (
                  <Text style={styles.subtitle} numberOfLines={1}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
            </Pressable>
            {isPrivate && (inThisCall || calling || (channel && can("connect", channel))) ? (
              <CallingIndicator active={calling}>
                <Pressable
                  onPress={canHangUp ? call.leave : () => call.startCall(channelId)}
                  disabled={calling}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={calling ? "Calling…" : canHangUp ? "Hang up" : "Start a call"}
                  style={({ pressed }) => [
                    styles.headerButton,
                    pressed && styles.headerButtonPressed,
                    calling && styles.headerCalling,
                    canHangUp && styles.headerHangUp,
                    pressed && canHangUp && styles.headerFilledPressed,
                  ]}>
                  {/* as the web's: plain until there is a call, then white on green while it rings and on red to end it */}
                  <Icon
                    name={canHangUp ? "phone-off" : "phone"}
                    size={19}
                    color={canHangUp || calling ? colors.white : colors.muted}
                  />
                </Pressable>
              </CallingIndicator>
            ) : null}
            <Pressable
              onPress={() => navigation.navigate("ChannelInfo", { channelId, serverId })}
              hitSlop={8}
              accessibilityLabel="Channel info"
              style={({ pressed }) => [styles.headerButton, pressed && styles.headerButtonPressed]}>
              <Icon name={isPrivate ? "users" : "info"} size={19} color={colors.muted} />
            </Pressable>
          </View>
        </GestureDetector>

        {call.channelId !== null ? <CallBar style={styles.callBar} /> : null}

        <KeyboardAvoidingView enabled={Platform.OS !== "ios"} behavior="padding" style={styles.flex}>
          <View style={styles.flex}>
            {loading && messages.length === 0 ? (
              <View style={styles.center}>
                <ActivityIndicator color={colors.accent} />
              </View>
            ) : error && messages.length === 0 ? (
              <View style={styles.center}>
                <Text style={styles.errorText}>{error}</Text>
                <Pressable onPress={reload} style={styles.retry}>
                  <Text style={styles.retryText}>Try again</Text>
                </Pressable>
              </View>
            ) : (
              <GestureDetector gesture={swipe.bodyGesture}>
                <View style={styles.flex}>
                  {error ? (
                    <View style={styles.stale}>
                      <Text style={styles.staleText}>Couldn't refresh. Showing saved messages.</Text>
                      <Pressable onPress={reload} accessibilityRole="button" hitSlop={8}>
                        <Text style={styles.staleRetry}>Try again</Text>
                      </Pressable>
                    </View>
                  ) : null}
                  <FlatList
                    ref={listRef}
                    data={messages}
                    inverted
                    keyExtractor={(message) => String(message.id)}
                    renderItem={renderItem}
                    onEndReached={() => void loadOlder().catch(() => undefined)}
                    onEndReachedThreshold={0.4}
                    onScroll={onScroll}
                    onScrollBeginDrag={dismissOnScroll}
                    scrollEventThrottle={100}
                    onScrollToIndexFailed={(info) => {
                      // rows vary in height; get close, then try again once they're measured
                      const messageId = messagesRef.current[info.index]?.id;
                      const request = jumpRequest.current;
                      listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
                      setTimeout(() => {
                        if (request !== jumpRequest.current || !messageId) return;
                        const index = messagesRef.current.findIndex((message) => message.id === messageId);
                        if (index !== -1) listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
                      }, 250);
                    }}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode="on-drag"
                    contentInsetAdjustmentBehavior="never"
                    automaticallyAdjustContentInsets={false}
                    automaticallyAdjustKeyboardInsets={false}
                    contentContainerStyle={styles.list}
                    ListFooterComponent={
                      loadingOlder ? (
                        <ActivityIndicator color={colors.accent} style={styles.older} />
                      ) : !hasOlder ? (
                        <View style={styles.beginning}>
                          <View style={styles.beginningIcon}>
                            <Icon name={isPrivate ? "message-circle" : "hash"} size={24} color={colors.accent} />
                          </View>
                          <Text style={styles.beginningTitle}>{isPrivate ? title : `Welcome to #${title}`}</Text>
                          <Text style={styles.beginningText}>
                            {isPrivate
                              ? "This is the start of your conversation."
                              : channel?.description || "This is the start of the channel."}
                          </Text>
                        </View>
                      ) : undefined
                    }
                  />
                  {showJump ? (
                    <Pressable
                      onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
                      accessibilityRole="button"
                      style={styles.jump}>
                      <Icon name="arrow-down" size={14} color={colors.cyanText} />
                      <Text style={styles.jumpText}>Jump to latest</Text>
                    </Pressable>
                  ) : null}
                </View>
              </GestureDetector>
            )}
          </View>

          <View style={styles.typingRow} accessibilityLiveRegion="polite">
            <Text style={styles.typing} numberOfLines={1}>
              {typingLine ?? ""}
            </Text>
          </View>
          <Composer
            keyboardVisible={keyboard.visible}
            inputRef={composerRef}
            placeholder={isPrivate ? `Message ${title}` : `Message #${title}`}
            disabledReason={disabledReason}
            canUpload={!!channel && can("upload_files", channel)}
            replyingTo={
              replyTo
                ? replyTo.systemType
                  ? "Server"
                  : replyTo.createdBy === null
                    ? "Deleted user"
                    : displayName(replyTo.createdBy, serverId, replyTo.author)
                : null
            }
            onCancelReply={() => setReplyTo(null)}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            onSaveEdit={(content) => (editing ? edit(editing, content) : Promise.resolve(null))}
            slowModeUntil={slowModeUntil}
            onSend={sendMessage}
            onTyping={notifyTyping}
            onStopTyping={stopTyping}
            incoming={incoming}
            onIncomingTaken={incomingShares.take}
            mentions={mentions.candidates}
            onMentionSearch={mentions.load}
          />
        </KeyboardAvoidingView>

        <MessageActionsSheet
          message={actionsFor}
          pinned={actionsFor ? pinnedIds.has(actionsFor.id) : false}
          allowed={{
            react: !!channel && can("add_reactions", channel),
            reply: !disabledReason,
            edit: !!actionsFor && isMine(actionsFor) && !disabledReason,
            pin: !!channel && can("manage_pins", channel),
            delete: !!actionsFor && (isMine(actionsFor) || manageMessages),
          }}
          onClose={() => setActionsFor(null)}
          onReact={(reaction) => actionsFor && reactWith(actionsFor, reaction)}
          onMoreReactions={() => setPickerFor(actionsFor)}
          onReply={() => actionsFor && startReply(actionsFor)}
          onEdit={() => {
            setReplyTo(null);
            setEditing(actionsFor);
          }}
          onCopy={() => actionsFor && void Clipboard.setStringAsync(actionsFor.content)}
          onPin={() => actionsFor && void togglePin(actionsFor)}
          onDelete={() => actionsFor && confirmDelete(actionsFor)}
          image={
            actionsImage
              ? {
                  onSave: () => actOnImage("save"),
                  onCopy: () => actOnImage("copy"),
                  onShare: () => actOnImage("share"),
                }
              : null
          }
          share={shareFor(actionsFor)}
        />
        <EmojiPickerSheet
          visible={pickerFor !== null}
          onClose={() => setPickerFor(null)}
          onPick={(picked) =>
            pickerFor &&
            reactWith(pickerFor, "emoji" in picked ? { emoji: picked.emoji } : { customEmojiId: picked.customEmojiId })
          }
        />
      </Screen>
    </Animated.View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.panel,
  },
  back: {
    padding: 2,
  },
  headerMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  headerButton: {
    width: 38,
    height: 38,
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  headerButtonPressed: {
    backgroundColor: colors.surface,
  },
  // the web's call button: filled red once connected, green while it dials
  headerHangUp: {
    backgroundColor: colors.callEnd,
  },
  headerCalling: {
    backgroundColor: colors.callDial,
  },
  headerFilledPressed: {
    opacity: 0.8,
  },
  title: {
    ...type.heading,
    fontSize: 16,
  },
  subtitle: {
    ...type.tiny,
    marginTop: 1,
  },
  typingRow: {
    height: 20,
    paddingHorizontal: 18,
    justifyContent: "center",
  },
  typing: {
    fontSize: 11,
    lineHeight: 16,
    color: colors.accent,
  },
  callBar: {
    marginHorizontal: 10,
    marginTop: 8,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  errorText: {
    ...type.small,
    textAlign: "center",
  },
  retry: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  retryText: {
    color: colors.text,
    fontWeight: "600",
  },
  stale: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  staleText: {
    ...type.small,
    flex: 1,
  },
  staleRetry: {
    color: colors.accent,
    fontWeight: "600",
  },
  list: {
    paddingTop: 12,
  },
  older: {
    marginVertical: 18,
  },
  beginning: {
    paddingHorizontal: 18,
    paddingTop: 30,
    paddingBottom: 8,
    gap: 6,
  },
  beginningIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accentBg,
    marginBottom: 6,
  },
  beginningTitle: {
    ...type.title,
  },
  beginningText: {
    ...type.small,
    color: colors.faint,
  },
  jump: {
    position: "absolute",
    bottom: 12,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: alpha(colors.cyanEdge, 0.4),
    backgroundColor: alpha(colors.cyanFill, 0.95),
  },
  jumpText: {
    color: colors.cyanText,
    fontSize: 12,
    fontWeight: "600",
  },
}));
