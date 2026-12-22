import React from "react";
import { Pressable, View } from "react-native";
import type { IMedia } from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { confirmStopDownload, useAttachmentDownload } from "../hooks/useAttachmentDownload";
import { downloadProgress } from "../lib/attachmentDownloads";
import { formatBytes } from "../lib/media";
import { radius } from "../theme";
import { Icon } from "./Icon";
import { Text } from "./Text";

interface AttachmentFileProps {
  media: IMedia;
  kind: "file" | "audio" | "video" | "broken";
  /** a file saves, audio or video plays; left out for one not sent yet */
  onOpen?: () => void;
  onLongPress?: () => void;
  maxWidth: number;
}

/**
 * An attachment shown as its name and size: any file, audio, a video without
 * an address, or a picture that couldn't be shown. While it downloads it shows
 * how far it has got, and pressing it offers to stop.
 */
export function AttachmentFile({ media, kind, onOpen, onLongPress, maxWidth }: AttachmentFileProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const download = useAttachmentDownload(media.guid);
  const name = media.filename ?? "Attachment";
  const playable = kind === "audio" || kind === "video";

  const detail = download
    ? downloadProgress(download)
    : kind === "broken"
      ? "This image couldn't be shown"
      : playable
        ? `Play ${kind}${media.size ? ` · ${formatBytes(media.size)}` : ""}`
        : formatBytes(media.size);
  const fraction = download?.total ? Math.min(1, download.received / download.total) : null;

  return (
    <Pressable
      onPress={download ? () => confirmStopDownload(media) : onOpen}
      onLongPress={onLongPress}
      disabled={!download && !onOpen && !onLongPress}
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={
        download ? "Stops the download" : playable ? `Plays the ${kind}` : onOpen ? "Saves the file" : undefined
      }
      style={({ pressed }) => [styles.file, { maxWidth }, pressed && styles.pressed]}>
      <Icon
        name={kind === "broken" ? "image-off" : kind === "audio" ? "headphones" : kind === "video" ? "video" : "file"}
        size={18}
        color={kind === "broken" ? colors.faint : colors.muted}
      />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        {detail ? (
          <Text style={styles.detail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
        {fraction !== null ? (
          <View style={styles.track}>
            <View style={[styles.bar, { width: `${Math.round(fraction * 100)}%` }]} />
          </View>
        ) : null}
      </View>
      <Icon name={download ? "x" : playable ? "chevron-right" : "download"} size={16} color={colors.faint} />
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
    padding: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  pressed: {
    backgroundColor: colors.surface,
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "500",
  },
  detail: {
    ...type.tiny,
  },
  track: {
    height: 3,
    marginTop: 6,
    borderRadius: 2,
    overflow: "hidden",
    backgroundColor: colors.line,
  },
  bar: {
    height: 3,
    backgroundColor: colors.accent,
  },
}));
