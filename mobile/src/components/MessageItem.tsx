import React, { memo, useMemo, useState } from "react";
import { Alert, Image, Pressable, View, type ImageURISource } from "react-native";

import type { IMedia, IMessage, IMessageReaction } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useUserProfile } from "../contexts/UserProfileContext";
import { useMentionLabel } from "../hooks/useMentionLabel";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import { formatDay, formatTime } from "../lib/format";
import { openExternalUrl } from "../lib/links";
import { formatBytes, isAudioMedia, isImageMedia, isVideoMedia, mediaSource } from "../lib/media";
import { contentRuns, previewText, splitContent, type ContentPart } from "../lib/messageContent";
import { messageSendStatus } from "../lib/messageRows";
import { alpha, radius } from "../theme";
import { AttachmentImage } from "./AttachmentImage";
import { AttachmentVideo } from "./AttachmentVideo";
import { Avatar } from "./Avatar";
import { BotBadge } from "./BotBadge";
import { CodeBlock } from "./CodeBlock";
import { DeliveryMark } from "./DeliveryMark";
import { MediaImage } from "./MediaImage";
import { Icon } from "./Icon";
import { MessageGif } from "./MessageGif";
import { LocationPreview } from "./LocationPreview";
import { SwipeToReply } from "./SwipeToReply";
import { Text } from "./Text";
import { UserPressable } from "./UserPressable";
import { ServerInviteCard } from "./ServerInviteCard";

const AVATAR_SIZE = 28;
const MAX_MEDIA_WIDTH = 360;
const ATTACHMENT_IMAGE_HEIGHT = 190;

interface MessageItemProps {
  message: IMessage;
  serverId: number | null;
  // first of a run by one author, which shows their name and picture
  startsGroup: boolean;
  // with startsGroup: the run it opens, itself first, as its header says "Sending…" for all of them
  run?: readonly IMessage[];
  showDay: boolean;
  // the first unread message, with the NEW divider above it
  showNew: boolean;
  pinned: boolean;
  // briefly lit after jumping to it
  highlighted: boolean;
  onRetry: (message: IMessage) => void;
  onDiscard: (message: IMessage) => void;
  onToggleReaction: (message: IMessage, reaction: IMessageReaction) => void;
  // a long press; on a picture, with the picture, so it can be saved, copied or shared too
  onActions: (message: IMessage, image?: IMedia) => void;
  onPressReply: (message: IMessage) => void;
  // a swipe to the left replies; left out where replying isn't allowed
  onSwipeReply?: (message: IMessage) => void;
  onOpenImage: (source: ImageURISource, title?: string) => void;
  onOpenFile: (media: IMedia) => void;
}

export const MessageItem = memo(function MessageItem({
  message,
  serverId,
  startsGroup,
  run,
  showDay,
  showNew,
  pinned,
  highlighted,
  onRetry,
  onDiscard,
  onToggleReaction,
  onActions,
  onPressReply,
  onSwipeReply,
  onOpenImage,
  onOpenFile,
}: MessageItemProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { user, instanceUrl, token } = useSession();
  const { displayName, findUser } = useData();
  const { openProfile, openActions } = useUserProfile();
  const mentionLabel = useMentionLabel(serverId);
  const { byName: emojiByName } = useCustomEmoji();
  // Failed attachments become files; failed emoji keep their original token.
  const [brokenImages, setBrokenImages] = useState<ReadonlySet<string>>(() => new Set());
  const [revealed, setRevealed] = useState(false);

  const content = useMemo(() => splitContent(message.content ?? "", emojiByName), [message.content, emojiByName]);
  const emojiCount = content.parts.filter((part) => part.kind === "emoji").length;
  const jumboEmoji =
    emojiCount > 0 &&
    emojiCount <= 2 &&
    content.gifs.length === 0 &&
    content.locations.length === 0 &&
    content.parts.every((part) => part.kind === "emoji" || (part.kind === "text" && !part.text.trim()));
  const emojiSize = jumboEmoji ? (emojiCount === 1 ? 48 : 40) : 22;
  const mentionsMe = !!user && (message.mentionUserIds?.includes(user.id) ?? false);
  const hidden = !!message.hiddenReason && !revealed;
  const settled = !message.isPending && !message.isFailed;
  // dimmed until our own server has it; where it stands at other instances is its mark's to say
  const sending = !!message.isPending;
  // and its run's header says "Sending…" beside the time, once for every message under it not yet
  // taken; one our instance holds for another says what it waits for under itself
  const runSending = startsGroup && (run ?? [message]).some((item) => item.isPending && !item.queued);
  const sendStatus = messageSendStatus(message);
  // A hold on a message that wasn't sent discards it: one that failed, and one our instance holds
  // for another, which can be called off while it waits. On a sent one it opens what can be done
  const unsent = message.isFailed || !!message.queued;
  const onHold = unsent ? () => onDiscard(message) : settled ? () => onActions(message) : undefined;

  // one run of what was said: a mention, a link, an emoji or plain text
  // someone mentioned, when they are known here
  const mentionTarget = (part: Extract<ContentPart, { kind: "mention" }>) => {
    const mentioned = part.mention.type === "user" && part.mention.id ? findUser(part.mention.id, serverId) : null;
    return mentioned ? { userId: mentioned.id, serverId, user: mentioned } : null;
  };

  const renderPart = (part: ContentPart, index: number) =>
    part.kind === "mention" ? (
      <Text
        key={index}
        style={[styles.mention, part.mention.id === user?.id && styles.mentionMe]}
        onPress={
          mentionTarget(part)
            ? (event) => {
                event.stopPropagation();
                openProfile(mentionTarget(part)!);
              }
            : undefined
        }
        onLongPress={
          mentionTarget(part)
            ? (event) => {
                event.stopPropagation();
                openActions(mentionTarget(part)!);
              }
            : undefined
        }>
        {mentionLabel(part.mention)}
      </Text>
    ) : part.kind === "link" ? (
      <Text
        key={index}
        style={styles.link}
        accessibilityRole="link"
        onPress={(event) => {
          event.stopPropagation();
          void openExternalUrl(part.href).catch(() =>
            Alert.alert("Couldn't open that link", "Check that a browser is installed, then try again."),
          );
        }}>
        {part.text}
      </Text>
    ) : part.kind === "emoji" && (!instanceUrl || !part.emoji.media || brokenImages.has(part.emoji.media.url)) ? (
      <Text key={index}>{part.text}</Text>
    ) : part.kind === "emoji" ? (
      <Image
        key={index}
        source={instanceUrl ? (mediaSource(instanceUrl, token, part.emoji.media) ?? undefined) : undefined}
        accessibilityLabel={part.text}
        resizeMode="contain"
        style={{ width: emojiSize, height: emojiSize }}
        onError={() => setBrokenImages((previous) => new Set(previous).add(part.emoji.media?.url ?? ""))}
      />
    ) : part.kind === "text" ? (
      part.text
    ) : null;
  // after the last of the text: (edited), and pinned where the header that says so isn't shown
  const hasSuffix = !!message.isEdited || (!startsGroup && !!pinned);
  const suffix = (
    <>
      {message.isEdited ? <Text style={styles.edited}> (edited)</Text> : null}
      {!startsGroup && pinned ? <Text style={styles.edited}> · pinned</Text> : null}
    </>
  );
  const endsInCode = content.parts[content.parts.length - 1]?.kind === "code";

  if (message.systemType === "member_joined" || message.systemType === "calendar_event_reminder") {
    return (
      <View>
        {showDay ? (
          <View style={styles.divider}>
            <View style={styles.dividerLine} />
            <Text style={styles.dayText}>{formatDay(message.createdAt)}</Text>
            <View style={styles.dividerLine} />
          </View>
        ) : null}
        {showNew ? (
          <View style={styles.divider}>
            <View style={[styles.dividerLine, styles.newLine]} />
            <View style={styles.newPill}>
              <Text style={styles.newText}>New</Text>
            </View>
          </View>
        ) : null}
        <View style={[styles.row, styles.groupStart, highlighted && styles.highlighted]}>
          <View style={styles.header}>
            {message.systemType === "calendar_event_reminder" ? (
              <Icon name="calendar-days" size={20} color={colors.accent} />
            ) : (
              <Icon name="user-plus" size={20} color={colors.joined} />
            )}
            <View style={styles.meta}>
              <Text style={styles.time}>
                {message.systemType === "calendar_event_reminder" ? "Event reminder" : "Member joined"}
              </Text>
              <Text style={styles.time}>{formatTime(message.createdAt)}</Text>
            </View>
          </View>
          <Text style={styles.content}>{previewText(message.content ?? "", mentionLabel)}</Text>
        </View>
      </View>
    );
  }

  const author = message.createdBy === null ? "Deleted user" : displayName(message.createdBy, serverId, message.author);
  const authorUser = message.createdBy === null ? null : (findUser(message.createdBy, serverId) ?? message.author);
  const authorTarget =
    message.createdBy === null || !authorUser ? null : { userId: message.createdBy, serverId, user: authorUser };

  return (
    <View>
      {showDay ? (
        <View style={styles.divider}>
          <View style={styles.dividerLine} />
          <Text style={styles.dayText}>{formatDay(message.createdAt)}</Text>
          <View style={styles.dividerLine} />
        </View>
      ) : null}
      {showNew ? (
        <View style={styles.divider}>
          <View style={[styles.dividerLine, styles.newLine]} />
          <View style={styles.newPill}>
            <Text style={styles.newText}>New</Text>
          </View>
        </View>
      ) : null}

      {/* always wrapped, so a message that finishes sending keeps its attachments loaded */}
      <SwipeToReply enabled={!!onSwipeReply && settled} onReply={() => onSwipeReply?.(message)}>
        <Pressable
          onPress={message.isFailed ? () => onRetry(message) : undefined}
          onLongPress={onHold}
          delayLongPress={350}
          style={({ pressed }) => [
            styles.row,
            startsGroup ? styles.groupStart : styles.groupContinue,
            mentionsMe && styles.mentioned,
            message.isUrgent && styles.urgent,
            highlighted && styles.highlighted,
            pressed && settled && styles.pressed,
            sending && styles.pending,
          ]}>
          {startsGroup ? (
            <View style={styles.header}>
              {authorTarget ? (
                <UserPressable target={authorTarget}>
                  <Avatar
                    name={author}
                    media={authorUser?.icon}
                    shape={authorUser?.avatarShape}
                    turbo={authorUser?.turbo}
                    size={AVATAR_SIZE}
                  />
                </UserPressable>
              ) : (
                <Avatar name={author} size={AVATAR_SIZE} />
              )}
              <View style={styles.meta}>
                {authorTarget ? (
                  <UserPressable target={authorTarget} style={styles.authorTarget}>
                    <Text style={styles.author} numberOfLines={1}>
                      {author}
                    </Text>
                  </UserPressable>
                ) : (
                  <Text style={styles.author} numberOfLines={1}>
                    {author}
                  </Text>
                )}
                {authorTarget && message.author?.isBot ? <BotBadge /> : null}
                <Text style={styles.time}>{formatTime(message.createdAt)}</Text>
                {runSending ? <Text style={styles.sending}>Sending…</Text> : null}
                {pinned ? <Icon name="pin" size={12} color={colors.accent} /> : null}
              </View>
            </View>
          ) : null}

          <View style={styles.body}>
            {message.replyTo ? (
              <Pressable
                onPress={() => onPressReply(message)}
                disabled={message.replyTo.unavailable}
                hitSlop={4}
                style={styles.reference}>
                <Icon name="corner-up-left" size={12} color={colors.faint} />
                <Text style={styles.referenceText} numberOfLines={1}>
                  {message.replyTo.unavailable ? (
                    "Original message was deleted"
                  ) : (
                    <>
                      <Text style={styles.referenceAuthor}>
                        {message.replyTo.author
                          ? displayName(message.replyTo.author.id, serverId, message.replyTo.author)
                          : "Someone"}
                      </Text>
                      {message.replyTo.author?.isBot ? " [BOT] " : " "}
                      {previewText(message.replyTo.content ?? "", mentionLabel) ||
                        (message.replyTo.hasAttachments ? "Attachment" : "")}
                    </>
                  )}
                </Text>
              </Pressable>
            ) : null}

            {message.forwardedFrom ? (
              <View style={styles.reference}>
                <Icon name="forward" size={12} color={colors.faint} />
                <Text style={styles.referenceText} numberOfLines={1}>
                  Forwarded{message.forwardedFrom.channelName ? ` from #${message.forwardedFrom.channelName}` : ""}
                  {message.forwardedFrom.author?.isBot ? " · BOT" : ""}
                </Text>
              </View>
            ) : null}

            {/* what was said, and at its right where it stands at other instances, level with its first line */}
            <View style={styles.said}>
              <View style={styles.saidBody}>
                {hidden ? (
                  <Pressable onPress={() => setRevealed(true)}>
                    <Text style={styles.hidden}>Message hidden after a ban · tap to show</Text>
                  </Pressable>
                ) : (
                  <>
                    {message.invite ? (
                      <ServerInviteCard message={message} invite={message.invite} />
                    ) : content.parts.length > 0 ? (
                      <>
                        {contentRuns(content.parts).map((part, runIndex, runs) =>
                          part.kind === "code" ? (
                            <CodeBlock key={`code-${part.start}`} language={part.code.language} code={part.code.code} />
                          ) : (
                            <Text key={`text-${part.start}`} style={styles.content}>
                              {part.parts.map((each, offset) => renderPart(each, part.start + offset))}
                              {runIndex === runs.length - 1 ? suffix : null}
                            </Text>
                          ),
                        )}
                        {/* a message that ends in code has its marks on a line of their own */}
                        {endsInCode && hasSuffix ? <Text style={styles.content}>{suffix}</Text> : null}
                      </>
                    ) : null}

                    {[
                      ...content.gifs.map((gif) => ({ kind: "gif" as const, start: gif.start, gif })),
                      ...content.locations.map((location) => ({
                        kind: "location" as const,
                        start: location.start,
                        location,
                      })),
                    ]
                      .sort((a, b) => a.start - b.start)
                      .map((embed) =>
                        embed.kind === "gif" ? (
                          <MessageGif key={`gif-${embed.start}`} gif={embed.gif} onLongPress={onHold} />
                        ) : (
                          <LocationPreview
                            key={`location-${embed.start}-${embed.location.text}`}
                            location={embed.location}
                            onLongPress={onHold}
                          />
                        ),
                      )}

                    {(message.media ?? []).map((media, index) => {
                      const image = isImageMedia(media);
                      const video = isVideoMedia(media);
                      const audio = isAudioMedia(media);
                      const broken = image && !!media.url && brokenImages.has(media.url);
                      if (image && media.url && !broken) {
                        return (
                          <AttachmentImage
                            key={`${media.url}-${index}`}
                            media={media}
                            width={MAX_MEDIA_WIDTH}
                            height={ATTACHMENT_IMAGE_HEIGHT}
                            onOpen={(source) => onOpenImage(source, media.filename ?? undefined)}
                            onLongPress={unsent ? onHold : settled ? () => onActions(message, media) : undefined}
                            onError={() => setBrokenImages((previous) => new Set(previous).add(media.url))}
                          />
                        );
                      }
                      if (video && media.url) {
                        return (
                          <AttachmentVideo
                            key={`${media.url}-${index}`}
                            media={media}
                            onOpen={() => onOpenFile(media)}
                            onLongPress={onHold}
                          />
                        );
                      }
                      // a picture that wouldn't load is still offered as its file, to save or try elsewhere
                      return (
                        <Pressable
                          key={`${media.url}-${index}`}
                          onPress={() => onOpenFile(media)}
                          onLongPress={onHold}
                          style={({ pressed }) => [styles.file, pressed && styles.filePressed]}>
                          <Icon
                            name={broken ? "image-off" : audio ? "headphones" : video ? "video" : "file"}
                            size={18}
                            color={broken ? colors.faint : colors.muted}
                          />
                          <View style={styles.fileText}>
                            <Text style={styles.fileName} numberOfLines={1}>
                              {media.filename ?? "Attachment"}
                            </Text>
                            {broken ? (
                              <Text style={styles.fileSize}>This image couldn't be shown</Text>
                            ) : video || audio ? (
                              <Text style={styles.fileSize}>
                                Play {audio ? "audio" : "video"}
                                {media.size ? ` · ${formatBytes(media.size)}` : ""}
                              </Text>
                            ) : media.size ? (
                              <Text style={styles.fileSize}>{formatBytes(media.size)}</Text>
                            ) : null}
                          </View>
                          <Icon name={video || audio ? "chevron-right" : "download"} size={16} color={colors.faint} />
                        </Pressable>
                      );
                    })}
                  </>
                )}
              </View>
              <DeliveryMark
                kind="message"
                id={message.id}
                loaded={message.delivery}
                queued={message.queued}
                style={styles.delivery}
              />
            </View>

            {message.reactions && message.reactions.length > 0 ? (
              <View style={styles.reactions}>
                {message.reactions.map((reaction) => (
                  <Pressable
                    key={reaction.emojiKey}
                    onPress={() => onToggleReaction(message, reaction)}
                    accessibilityLabel={`${reaction.emoji ?? reaction.customEmoji?.name ?? "reaction"}, ${reaction.count}`}
                    accessibilityState={{ selected: !!reaction.me }}
                    style={[styles.reaction, reaction.me && styles.reactionMine]}>
                    {reaction.customEmoji?.media ? (
                      <MediaImage media={reaction.customEmoji.media} size={22} />
                    ) : (
                      <Text style={styles.emoji}>{reaction.emoji ?? "?"}</Text>
                    )}
                    <Text style={[styles.reactionCount, reaction.me && styles.reactionCountMine]}>
                      {reaction.count}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {sendStatus ? (
              <Text style={sendStatus.tone === "failed" ? styles.failed : styles.sending}>{sendStatus.text}</Text>
            ) : null}
          </View>
        </Pressable>
      </SwipeToReply>
    </View>
  );
});

const useStyles = makeStyles((colors, type) => ({
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    marginTop: 20,
    marginBottom: 4,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.line,
  },
  dayText: {
    ...type.label,
    fontSize: 10,
  },
  newLine: {
    backgroundColor: alpha(colors.badge, 0.6),
  },
  newPill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.sm - 2,
    backgroundColor: colors.badge,
  },
  newText: {
    color: colors.onBadge,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  row: {
    gap: 4,
    marginHorizontal: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.lg,
    borderLeftWidth: 2,
    borderLeftColor: "transparent",
  },
  groupStart: {
    marginTop: 12,
    paddingTop: 6,
  },
  groupContinue: {
    marginTop: 0,
  },
  mentioned: {
    backgroundColor: colors.accentFaint,
    borderLeftColor: colors.accent,
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  urgent: {
    backgroundColor: alpha(colors.badge, 0.05),
    borderLeftColor: colors.badge,
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  highlighted: {
    backgroundColor: colors.accentSoft,
  },
  pressed: {
    backgroundColor: alpha(colors.text, 0.05),
  },
  pending: {
    opacity: 0.6,
  },
  // Author details sit above the content so every message uses the full width.
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  body: {
    minWidth: 0,
    gap: 3,
  },
  // What was said, with its mark at the right edge: down a conversation the marks form one column.
  // Without a mark (nothing went to another instance) what was said keeps the full width
  said: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  saidBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  // as tall as a line of what was said, so the mark sits level with the first
  delivery: {
    height: type.body.lineHeight,
    justifyContent: "center",
  },
  meta: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  author: {
    flexShrink: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  authorTarget: {
    flexShrink: 1,
  },
  time: {
    color: colors.faint,
    fontSize: 12,
  },
  content: {
    ...type.body,
    color: alpha(colors.text, 0.9),
  },
  mention: {
    color: colors.accent,
    fontWeight: "500",
    backgroundColor: colors.accentSoft,
  },
  mentionMe: {
    fontWeight: "600",
  },
  link: {
    color: colors.accent,
    textDecorationLine: "underline",
  },
  edited: {
    color: alpha(colors.text, 0.3),
    fontSize: 11,
  },
  hidden: {
    ...type.small,
    color: colors.faint,
    fontStyle: "italic",
  },
  reference: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  referenceText: {
    flex: 1,
    ...type.small,
    color: colors.faint,
  },
  referenceAuthor: {
    color: colors.muted,
    fontWeight: "600",
  },
  media: {
    marginTop: 4,
    borderRadius: radius.xl,
    backgroundColor: colors.panel,
  },
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
    padding: 12,
    maxWidth: MAX_MEDIA_WIDTH + 40,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  filePressed: {
    backgroundColor: colors.surface,
  },
  fileText: {
    flex: 1,
    minWidth: 0,
  },
  fileName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  fileSize: {
    ...type.tiny,
  },
  reactions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  reaction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 9,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: alpha(colors.text, 0.15),
    backgroundColor: alpha(colors.text, 0.05),
  },
  reactionMine: {
    borderColor: alpha(colors.accent, 0.6),
    backgroundColor: colors.accentSoft,
  },
  emoji: {
    fontSize: 17,
  },
  reactionCount: {
    color: alpha(colors.text, 0.7),
    fontSize: 13,
    fontWeight: "500",
  },
  reactionCountMine: {
    color: colors.cyanText,
  },
  sending: {
    color: colors.warning,
    fontSize: 11,
  },
  failed: {
    color: colors.danger,
    fontSize: 12,
    marginTop: 2,
  },
}));
