import React, { useRef } from "react";
import { Platform, Pressable, View } from "react-native";

import { useCall } from "../contexts/CallContext";
import { useData } from "../contexts/DataContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { alpha } from "../theme";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { Text } from "./Text";
import { navigationRef } from "../navigation/ref";

/** Someone calling in a conversation: the web's IncomingCallCard, as a sheet that rings until answered. */
export function IncomingCallSheet() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { incomingCall, acceptCall, declineCall } = useCall();
  const { findChannel, findUser, displayName } = useData();
  const acceptedChannel = useRef<number | null>(null);
  const openAcceptedCall = () => {
    const channelId = acceptedChannel.current;
    acceptedChannel.current = null;
    if (channelId && navigationRef.isReady()) navigationRef.navigate("VoiceStage", { channelId });
  };

  const channel = incomingCall ? findChannel(incomingCall.channelId) : undefined;
  const caller = incomingCall ? findUser(incomingCall.caller.id, null) : null;
  const name = incomingCall
    ? displayName(incomingCall.caller.id, null, { username: incomingCall.caller.username })
    : "";
  const isGroup = (channel?.members?.length ?? 0) > 2;

  return (
    <Sheet visible={incomingCall !== null} onClose={declineCall} onDismiss={openAcceptedCall}>
      <View style={styles.body}>
        <Avatar name={name} media={caller?.icon} shape={caller?.avatarShape} turbo={caller?.turbo} size={72} />
        <Text style={styles.name} numberOfLines={1}>
          {name}
        </Text>
        <Text style={styles.label}>{isGroup ? "Incoming group call" : "Incoming call"}</Text>
        <View style={styles.actions}>
          <Pressable
            onPress={declineCall}
            accessibilityRole="button"
            accessibilityLabel="Decline"
            style={({ pressed }) => [styles.action, styles.decline, pressed && styles.pressed]}>
            <Icon name="phone-off" size={24} color={colors.danger} />
          </Pressable>
          <Pressable
            onPress={() => {
              acceptedChannel.current = incomingCall?.channelId ?? null;
              acceptCall();
              // iOS cannot push the call screen while this native modal is dismissing.
              if (Platform.OS !== "ios") openAcceptedCall();
            }}
            accessibilityRole="button"
            accessibilityLabel="Accept"
            style={({ pressed }) => [styles.action, styles.accept, pressed && styles.pressed]}>
            <Icon name="phone" size={24} color={colors.online} />
          </Pressable>
        </View>
      </View>
    </Sheet>
  );
}

const useStyles = makeStyles((colors) => ({
  body: {
    alignItems: "center",
    gap: 6,
    paddingTop: 10,
    paddingBottom: 10,
  },
  name: {
    color: colors.text,
    fontSize: 20,
    fontWeight: "600",
    marginTop: 10,
  },
  label: {
    color: colors.muted,
    fontSize: 13,
  },
  actions: {
    flexDirection: "row",
    gap: 48,
    marginTop: 24,
  },
  action: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  decline: {
    backgroundColor: alpha(colors.badge, 0.15),
  },
  accept: {
    backgroundColor: alpha(colors.online, 0.2),
  },
  pressed: {
    opacity: 0.7,
  },
}));
