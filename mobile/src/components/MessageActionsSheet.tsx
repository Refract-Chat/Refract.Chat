import React, { useEffect, useRef } from "react";
import { Pressable, View } from "react-native";

import type { IMessage, IMessageReactionInput } from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useQuickReactions } from "../hooks/useEmojiUsage";
import { radius } from "../theme";
import { MediaImage } from "./MediaImage";
import { Icon } from "./Icon";
import { Sheet, SheetItem, SheetScrollView } from "./Sheet";
import { Text } from "./Text";

export interface MessageActionsAllowed {
  react: boolean;
  reply: boolean;
  edit: boolean;
  pin: boolean;
  delete: boolean;
}

interface MessageActionsSheetProps {
  message: IMessage | null;
  allowed: MessageActionsAllowed;
  pinned: boolean;
  onClose: () => void;
  onReact: (reaction: IMessageReactionInput) => void;
  onMoreReactions: () => void;
  onReply: () => void;
  onEdit: () => void;
  onCopy: () => void;
  onPin: () => void;
  onDelete: () => void;
  /** the long press was on a picture: what can be done with the picture itself */
  image?: { onSave: () => void; onCopy: () => void; onShare: () => void } | null;
  /** handing the message to another app through the system's share sheet, or saving its files */
  share?: MessageShareActions | null;
}

export interface MessageShareActions {
  /** its text; null when it has none */
  onText: (() => void) | null;
  /** the address that opens it; null for one not sent yet */
  onLink: (() => void) | null;
  /**
   * each attachment, but the picture pressed (which has its own): what to call
   * it, and saving it to a folder (null for a picture, which a long press on
   * the picture itself saves to the photos)
   */
  files: {
    key: string;
    name: string;
    icon: "file" | "image" | "video";
    onSave: (() => void) | null;
    onShare: () => void;
  }[];
}

/** What you can do with a message, on a long press: the web's hover toolbar and its menu, together. */
export function MessageActionsSheet({
  message,
  allowed,
  pinned,
  onClose,
  onReact,
  onMoreReactions,
  onReply,
  onEdit,
  onCopy,
  onPin,
  onDelete,
  image,
  share,
}: MessageActionsSheetProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const quickReactions = useQuickReactions();
  const pending = useRef<(() => void) | null>(null);
  const currentMessage = useRef(message);
  const mounted = useRef(true);
  currentMessage.current = message;
  useEffect(() => {
    if (message) pending.current = null;
  }, [message]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current = null;
    };
  }, []);

  // Retain the selected callback: the parent's message becomes null while closing.
  const run = (action: () => void) => () => {
    if (!mounted.current || !currentMessage.current || pending.current) return;
    pending.current = action;
    onClose();
  };
  const close = () => {
    pending.current = null;
    onClose();
  };

  return (
    <Sheet
      visible={message !== null}
      onClose={close}
      onDismiss={() => {
        if (!mounted.current || currentMessage.current) return;
        const action = pending.current;
        pending.current = null;
        action?.();
      }}>
      <SheetScrollView key={message?.id}>
        {allowed.react ? (
          <View style={styles.reactions}>
            {quickReactions.map(({ key, reaction, customEmoji, label }) => (
              <Pressable
                key={key}
                onPress={run(() => onReact(reaction))}
                accessibilityLabel={`React with ${label}`}
                style={({ pressed }) => [styles.reaction, pressed && styles.reactionPressed]}>
                {customEmoji ? (
                  <MediaImage media={customEmoji.media} size={26} />
                ) : (
                  <Text style={styles.emoji}>{label}</Text>
                )}
              </Pressable>
            ))}
            <Pressable
              onPress={run(onMoreReactions)}
              accessibilityLabel="More reactions"
              style={({ pressed }) => [styles.reaction, pressed && styles.reactionPressed]}>
              <Icon name="smile-plus" size={22} color={colors.muted} />
            </Pressable>
          </View>
        ) : null}

        {allowed.reply ? (
          <SheetItem icon={<Icon name="corner-up-left" color={colors.muted} />} label="Reply" onPress={run(onReply)} />
        ) : null}
        {allowed.edit ? (
          <SheetItem icon={<Icon name="pencil" color={colors.muted} />} label="Edit" onPress={run(onEdit)} />
        ) : null}
        {message?.content ? (
          <SheetItem icon={<Icon name="copy" color={colors.muted} />} label="Copy text" onPress={run(onCopy)} />
        ) : null}
        {image ? (
          <>
            <SheetItem
              icon={<Icon name="download" color={colors.muted} />}
              label="Save image"
              onPress={run(image.onSave)}
            />
            <SheetItem
              icon={<Icon name="image" color={colors.muted} />}
              label="Copy image"
              onPress={run(image.onCopy)}
            />
            <SheetItem
              icon={<Icon name="share" color={colors.muted} />}
              label="Share image"
              onPress={run(image.onShare)}
            />
          </>
        ) : null}
        {share?.onText ? (
          <SheetItem icon={<Icon name="share" color={colors.muted} />} label="Share text" onPress={run(share.onText)} />
        ) : null}
        {share?.onLink ? (
          <SheetItem icon={<Icon name="link" color={colors.muted} />} label="Share link" onPress={run(share.onLink)} />
        ) : null}
        {share?.files.flatMap((file) => [
          file.onSave ? (
            <SheetItem
              key={`save-${file.key}`}
              icon={<Icon name="download" color={colors.muted} />}
              label={`Save ${file.name}`}
              onPress={run(file.onSave)}
            />
          ) : null,
          <SheetItem
            key={`share-${file.key}`}
            icon={<Icon name={file.icon} color={colors.muted} />}
            label={`Share ${file.name}`}
            onPress={run(file.onShare)}
          />,
        ])}
        {allowed.pin ? (
          <SheetItem
            icon={<Icon name={pinned ? "pin-off" : "pin"} color={colors.muted} />}
            label={pinned ? "Unpin" : "Pin"}
            onPress={run(onPin)}
          />
        ) : null}
        {allowed.delete ? (
          <SheetItem
            icon={<Icon name="trash-2" color={colors.danger} />}
            label="Delete"
            danger
            onPress={run(onDelete)}
          />
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => ({
  reactions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 4,
    paddingBottom: 10,
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  reaction: {
    flex: 1,
    minWidth: 40,
    minHeight: 44,
    aspectRatio: 1,
    maxWidth: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xl,
    backgroundColor: colors.surface,
  },
  reactionPressed: {
    backgroundColor: colors.accentBg,
  },
  emoji: {
    fontSize: 24,
  },
}));
