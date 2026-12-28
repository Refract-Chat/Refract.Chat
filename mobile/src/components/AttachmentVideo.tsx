import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Image } from "expo-image";
import type { IMedia } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { useAttachmentDownload } from "../hooks/useAttachmentDownload";
import { useCacheOwner } from "../hooks/useCacheOwner";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { decodesNatively, formatBytes, videoThumbnail } from "../lib/media";
import { alpha, radius } from "../theme";
import { AttachmentFile } from "./AttachmentFile";
import { Icon } from "./Icon";
import { Text } from "./Text";

const MAX_WIDTH = 260;

interface AttachmentVideoProps {
  media: IMedia;
  onOpen: () => void;
  onLongPress?: () => void;
}

/**
 * A still preview; playback starts only after opening the full-screen route.
 * While the video is being saved, a row under it shows how far that has got and
 * stops it.
 */
export function AttachmentVideo({ media, onOpen, onLongPress }: AttachmentVideoProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { token } = useSession();
  const owner = useCacheOwner();
  const download = useAttachmentDownload(media.guid);
  // a JPEG kept on the phone (see `videoThumbnail`)
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const { url, extension, filename } = media;

  useEffect(() => {
    let cancelled = false;
    setThumbnail(null);
    setLoading(true);
    // don't download a WebM on iOS just to fail at making its thumbnail
    if (!owner || !decodesNatively({ extension, filename })) {
      setLoading(false);
      return;
    }
    void videoThumbnail(owner, token, { url, extension })
      .then((preview) => {
        if (!cancelled) setThumbnail(preview);
      })
      .catch(() => {
        // Unsupported codecs still offer the file and the playable fallback.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [owner, token, url, extension, filename]);

  return (
    <>
      <Pressable
        onPress={onOpen}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={`Play ${media.filename ?? "video"}`}
        style={styles.card}>
        <View style={styles.preview}>
          {thumbnail ? <Image source={{ uri: thumbnail }} contentFit="cover" style={styles.image} /> : null}
          <View style={styles.play}>
            {loading ? (
              <ActivityIndicator color={colors.white} accessibilityLabel="Loading video preview" />
            ) : (
              <Icon name="play" size={24} color={colors.white} />
            )}
          </View>
        </View>
        <View style={styles.details}>
          <Text style={styles.name} numberOfLines={1}>
            {media.filename ?? "Video"}
          </Text>
          <Text style={styles.size}>Play video{media.size ? ` · ${formatBytes(media.size)}` : ""}</Text>
        </View>
      </Pressable>
      {download ? <AttachmentFile media={media} kind="video" onLongPress={onLongPress} maxWidth={MAX_WIDTH} /> : null}
    </>
  );
}

const useStyles = makeStyles((colors, type) => ({
  card: {
    width: "100%",
    maxWidth: MAX_WIDTH,
    marginTop: 4,
    borderRadius: radius.xl,
    overflow: "hidden",
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  preview: {
    aspectRatio: 16 / 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.black,
  },
  image: {
    position: "absolute",
    width: "100%",
    height: "100%",
  },
  play: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: alpha(colors.black, 0.6),
  },
  details: { padding: 10, gap: 2 },
  name: { color: colors.text, fontSize: 14, fontWeight: "500" },
  size: { ...type.tiny },
}));
