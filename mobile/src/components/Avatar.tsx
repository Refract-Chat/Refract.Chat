import React, { memo, useEffect, useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";
import MaskedViewBase from "@react-native-masked-view/masked-view";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import {
  AVATAR_SHAPE_PATHS,
  type IAvatarShape,
  type IMedia,
  type IMobilePlatform,
  type IUserStatus,
} from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { initials } from "../lib/format";
import { resolveMediaUrl } from "../lib/media";
import { MediaImage } from "./MediaImage";
import { Text } from "./Text";

// masked-view's typings extend a React Native type that 0.87 removed
const MaskedView = MaskedViewBase as unknown as React.ComponentType<ViewProps & { maskElement: React.ReactElement }>;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

interface AvatarProps {
  name: string;
  media?: IMedia | null;
  size?: number;
  // "rounded" is a server's glyph: a rounded square, like the web's ServerGlyph
  shape?: IAvatarShape | "rounded" | null;
  status?: IUserStatus | null;
  mobilePlatform?: IMobilePlatform | null;
  /** The account's built-in Turbo Pro Max badge; never applies to server glyphs. */
  turbo?: boolean;
  // a server's chosen colour, behind its initials when it has no icon
  color?: string | null;
  // what the status dot is cut out of
  surface?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Corner radius for the shapes a border radius can draw. The squircle is the
 * superellipse the web masks with, near enough at these sizes; the hexagon
 * needs a mask (see below).
 */
function cornerRadius(shape: AvatarProps["shape"], size: number): number {
  switch (shape) {
    case "square":
      return size * 0.06;
    case "squircle":
      return size * 0.27;
    case "rounded":
    case "hexagon":
      return size * 0.25;
    default:
      return size / 2;
  }
}

export const Avatar = memo(function Avatar({
  name,
  media,
  size = 40,
  shape,
  status,
  mobilePlatform,
  turbo = false,
  color,
  surface,
  style,
}: AvatarProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const statusColors: Record<IUserStatus, string> = {
    online: colors.online,
    idle: colors.idle,
    busy: colors.busy,
    dnd: colors.dnd,
    offline: colors.offline,
  };
  const { instanceUrl } = useSession();
  const [failed, setFailed] = useState(false);

  // a video picture's still frame stands in for it
  const picture = media?.posterUrl ? { url: media.posterUrl } : media;
  useEffect(() => setFailed(false), [picture?.url]);
  const shown = !!instanceUrl && !failed && !!resolveMediaUrl(instanceUrl, picture?.url);
  const isServer = shape === "rounded";
  const dot = Math.max(10, Math.round(size * 0.3));
  const mobile = status === "online" && (mobilePlatform === "ios" || mobilePlatform === "android");
  const mobileSize = Math.max(15, Math.round(size * 0.38));

  let face: React.ReactNode;
  if (shown) {
    face = <MediaImage media={picture} size={size} contentFit="cover" onError={() => setFailed(true)} />;
  } else if (isServer) {
    face = (
      <View
        style={[
          styles.center,
          { width: size, height: size, backgroundColor: color && HEX_COLOR.test(color) ? color : colors.glyph },
        ]}>
        <Text style={[styles.serverInitials, { fontSize: size * 0.34 }]}>{initials(name)}</Text>
      </View>
    );
  } else {
    face = (
      <View style={[styles.center, { width: size, height: size }]}>
        <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id="avatar-fill" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={colors.avatarFrom} />
              <Stop offset="1" stopColor={colors.avatarTo} />
            </LinearGradient>
          </Defs>
          <Rect width={size} height={size} fill="url(#avatar-fill)" />
        </Svg>
        <Text style={[styles.initials, { fontSize: size * 0.36 }]}>{initials(name)}</Text>
      </View>
    );
  }

  const frame =
    shape === "hexagon" ? (
      // a border radius can't cut a hexagon; mask with the same path the web uses
      <MaskedView
        style={{ width: size, height: size }}
        maskElement={
          <Svg width={size} height={size} viewBox="0 0 100 100">
            <Path d={AVATAR_SHAPE_PATHS.hexagon} fill="#000" />
          </Svg>
        }>
        {face}
      </MaskedView>
    ) : (
      <View style={[styles.frame, { width: size, height: size, borderRadius: cornerRadius(shape, size) }]}>{face}</View>
    );

  return (
    <View style={[{ width: size, height: size }, style]}>
      {frame}
      {turbo && !isServer ? <TurboBadge size={Math.max(12, Math.min(30, Math.round(size * 0.42)))} /> : null}
      {mobile ? (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={`Online - Mobile (${mobilePlatform === "ios" ? "iOS" : "Android"})`}
          style={[
            styles.status,
            {
              width: mobileSize,
              height: mobileSize,
              borderWidth: 0,
              borderRadius: mobileSize / 2,
              backgroundColor: surface ?? colors.bg,
            },
          ]}>
          <Svg
            width={mobileSize}
            height={mobileSize}
            viewBox={mobilePlatform === "ios" ? "3 2 18 20" : "1 0 22 18"}
            accessible={false}>
            <Path
              fill={colors.online}
              fillRule="evenodd"
              d={
                mobilePlatform === "ios"
                  ? "M17.1 12.3c0-2 1.6-3 1.7-3.1-1-1.5-2.6-1.7-3.1-1.7-1.3-.1-2.5.8-3.2.8-.6 0-1.6-.8-2.7-.7-1.4 0-2.7.8-3.4 2-1.4 2.4-.4 6 1 8 .7 1 1.5 2.1 2.6 2.1 1 0 1.4-.6 2.7-.6 1.2 0 1.6.6 2.7.6s1.8-1 2.5-2c.8-1.1 1.1-2.2 1.1-2.3-.1 0-1.9-.7-1.9-3.1ZM15 6.2c.6-.8 1.1-1.8 1-2.9-.9 0-2 .6-2.6 1.3-.6.7-1.2 1.8-1 2.8 1 .1 2-.5 2.6-1.2Z"
                  : "m6.2 7.6-1.7-3 .9-.5 1.8 3.1A10 10 0 0 1 12 6c1.8 0 3.4.4 4.8 1.2l1.8-3.1.9.5-1.7 3A9.4 9.4 0 0 1 22 15H2a9.4 9.4 0 0 1 4.2-7.4ZM7.5 10a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm9 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
              }
            />
          </Svg>
        </View>
      ) : status ? (
        <View
          style={[
            styles.status,
            {
              width: dot,
              height: dot,
              borderRadius: dot / 2,
              borderColor: surface ?? colors.bg,
              backgroundColor: statusColors[status] ?? colors.offline,
            },
          ]}
        />
      ) : null}
    </View>
  );
});

/** Kept outside the picture's mask so every avatar shape retains the gold badge. */
export function TurboBadge({ size = 22, overlay = true }: { size?: number; overlay?: boolean }) {
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Turbo Pro Max"
      style={[{ width: size, height: size }, overlay && { position: "absolute", bottom: -1, left: -1, zIndex: 2 }]}>
      <Svg width={size} height={size} viewBox="0 0 22 22" accessible={false}>
        <Defs>
          <LinearGradient id="turbo-gold" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#fff9d8" />
            <Stop offset="0.3" stopColor="#ffe783" />
            <Stop offset="0.55" stopColor="#eeb321" />
            <Stop offset="0.8" stopColor="#fff2a8" />
            <Stop offset="1" stopColor="#cb8b08" />
          </LinearGradient>
        </Defs>
        <Rect x="1" y="1" width="20" height="20" rx="6" fill="url(#turbo-gold)" stroke="#fff1b2" />
        <Path
          d="M5 7l3 3 3-5 3 5 3-3-2 8H7L5 7Zm2 11h8"
          fill="none"
          stroke="#664000"
          strokeWidth="1.6"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <Path d="m19 0 0.8 2.2L22 3l-2.2.8L19 6l-.8-2.2L16 3l2.2-.8Z" fill="#fff9d5" />
      </Svg>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  frame: {
    overflow: "hidden",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
  },
  initials: {
    color: colors.white,
    fontWeight: "600",
  },
  serverInitials: {
    color: colors.text,
    fontWeight: "600",
  },
  status: {
    position: "absolute",
    right: -2,
    bottom: -2,
    borderWidth: 2,
  },
}));
