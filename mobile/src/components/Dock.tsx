import React from "react";
import { Pressable, View } from "react-native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useCall } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import type { TabParamList } from "../navigation/types";
import { alpha, radius } from "../theme";
import { Avatar } from "./Avatar";
import { CALL_BAR_HEIGHT, CallBar } from "./CallBar";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";

const ICONS: Record<keyof TabParamList, IconName> = {
  Server: "layout-grid",
  Friends: "users",
  Settings: "settings",
};

const DOCK_HEIGHT = 63;
const DOCK_GAP = 10;

/** How far a tab's scrolling content must clear the floating dock, and the call bar above it. */
export function useDockClearance(): number {
  const insets = useSafeAreaInsets();
  const { channelId } = useCall();
  const callBar = channelId !== null ? CALL_BAR_HEIGHT + DOCK_GAP : 0;
  return DOCK_HEIGHT + callBar + Math.max(insets.bottom, DOCK_GAP) + DOCK_GAP * 2;
}

/** Fusion's floating dock (the web's .shell-dock), as the tab bar. */
export function Dock({ state, descriptors, navigation }: BottomTabBarProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { servers, selectedServerId } = useData();
  const call = useCall();
  const server = servers.find((entry) => entry.id === selectedServerId) ?? null;
  // while in a call, the server tab wears the call's server and a live ring, as the web dock swaps it in
  const callServerId = call.channel?.serverId ?? null;
  const callServer = callServerId !== null ? (servers.find((entry) => entry.id === callServerId) ?? null) : null;
  const tabServer = callServer ?? server;

  return (
    <View pointerEvents="box-none" style={[styles.anchor, { bottom: Math.max(insets.bottom, DOCK_GAP) + 4 }]}>
      <CallBar style={styles.callBar} />
      <View style={styles.dock}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;
          const { options } = descriptors[route.key];
          const label = typeof options.title === "string" ? options.title : route.name;
          const badge = options.tabBarBadge;
          const tint = focused ? colors.accent : colors.muted;

          const onPress = () => {
            const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) navigation.navigate(route.name, route.params);
          };

          // tapped again, the server tab opens the switcher (ServerScreen)
          const switches = route.name === "Server" && focused && servers.length > 1;

          // the server tab wears the open server's glyph
          const glyph =
            route.name === "Server" && tabServer ? (
              <View>
                <View style={[styles.glyph, callServer && styles.glyphLive]}>
                  <Avatar
                    name={tabServer.name}
                    media={tabServer.icon}
                    color={tabServer.color}
                    shape="rounded"
                    size={21}
                  />
                </View>
                {switches ? (
                  <View style={styles.switches}>
                    <Icon name="chevrons-up-down" size={12} color={tint} />
                  </View>
                ) : null}
              </View>
            ) : (
              <Icon name={ICONS[route.name as keyof TabParamList] ?? "layout-grid"} size={19} color={tint} />
            );

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              accessibilityHint={switches ? "Switches server" : undefined}
              style={({ pressed }) => [
                styles.item,
                focused && styles.itemActive,
                pressed && !focused && styles.itemPressed,
              ]}>
              {glyph}
              <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
                {label}
              </Text>
              {badge !== undefined ? <View style={styles.badge} /> : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  anchor: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: 12,
  },
  callBar: {
    alignSelf: "stretch",
    marginHorizontal: 12,
    marginBottom: DOCK_GAP,
  },
  glyph: {
    padding: 1,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "transparent",
  },
  glyphLive: {
    borderColor: colors.online,
  },
  // beside the glyph without moving it off centre; on its left, as the unread badge is on the right
  switches: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: "100%",
    marginRight: 3,
    justifyContent: "center",
  },
  dock: {
    flexDirection: "row",
    width: "100%",
    maxWidth: 360,
    gap: 6,
    height: DOCK_HEIGHT,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: radius.dock,
    borderWidth: 1,
    borderColor: colors.line,
    borderTopColor: colors.highlight,
    backgroundColor: colors.glass,
    shadowColor: colors.shadow,
    shadowOpacity: 0.4,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 14,
  },
  item: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.xl,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderWidth: 1,
    borderColor: "transparent",
  },
  itemActive: {
    backgroundColor: colors.accentFaint,
    borderColor: alpha(colors.accent, 0.22),
  },
  itemPressed: {
    backgroundColor: colors.surface,
  },
  label: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  badge: {
    position: "absolute",
    top: 6,
    right: 18,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.badge,
    borderWidth: 2,
    borderColor: colors.raised,
  },
}));
