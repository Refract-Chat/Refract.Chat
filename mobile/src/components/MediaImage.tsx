import React from "react";
import type { StyleProp } from "react-native";
import { Image, type ImageContentFit, type ImageStyle } from "expo-image";

import type { IMedia } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { mediaSource } from "../lib/media";

interface MediaImageProps {
  media: Pick<IMedia, "url"> | null | undefined;
  /** a square of this size, or `style` for anything else */
  size?: number;
  style?: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  label?: string;
  onError?: () => void;
}

/**
 * A picture the instance serves: an avatar, a banner, a custom emoji outside
 * the text. Expo Image keeps it on disk between launches (on iOS, React
 * Native's image cache doesn't keep these), reuses its view in long lists and
 * plays animated GIF and WebP on both platforms; the Storage page measures and
 * clears that cache. Emoji inside message text stay a React Native Image,
 * which lays out inline.
 */
export function MediaImage({ media, size, style, contentFit = "contain", label, onError }: MediaImageProps) {
  const { instanceUrl, token } = useSession();
  const source = instanceUrl ? mediaSource(instanceUrl, token, media) : null;
  if (!source) return null;
  return (
    <Image
      source={source}
      recyclingKey={source.uri}
      contentFit={contentFit}
      cachePolicy="disk"
      useAppleWebpCodec={false}
      accessibilityLabel={label}
      style={size === undefined ? style : [{ width: size, height: size }, style]}
      onError={onError}
    />
  );
}
