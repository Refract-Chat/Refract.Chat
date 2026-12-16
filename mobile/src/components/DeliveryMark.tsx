import React from "react";
import { Alert, Pressable, type StyleProp, type ViewStyle } from "react-native";
import type {
  FederationDeliveryKind,
  FederationDeliveryLook,
  IFederationDeliveryUpdate,
  IQueuedMessage,
} from "@refract-chat/sdk";

import { useTheme } from "../contexts/ThemeContext";
import { useDelivery } from "../hooks/useDelivery";
import { deliveryMarkView } from "../lib/deliveries";
import { formatTime } from "../lib/format";
import { alpha } from "../theme";
import { Icon, type IconName } from "./Icon";

// the web's glyphs for the same three (FederationDeliveryBadge)
const GLYPHS: Record<FederationDeliveryLook, IconName> = {
  failed: "triangle-alert",
  sending: "clock",
  delivered: "check-check",
};

interface DeliveryMarkProps {
  kind: FederationDeliveryKind;
  id: number;
  /** what the item carried when loaded (`delivery`) */
  loaded?: IFederationDeliveryUpdate[];
  /** a message our own instance still holds for another that can't be reached */
  queued?: IQueuedMessage;
  size?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Where something this person sent to other instances stands, as the web's
 * FederationDeliveryBadge shows it: a clock while it is on its way, a tick
 * once every instance took it, a warning if one didn't. Nothing for what went
 * to no other instance.
 *
 * The web always shows a failure and what is still on its way, and keeps the
 * tick for while the row is hovered. A phone has no hover, so here the mark
 * always shows, and a tap says what the web's tooltip does: where it stands at
 * each instance.
 */
export function DeliveryMark({ kind, id, loaded, queued, size = 14, style }: DeliveryMarkProps) {
  const { colors } = useTheme();
  const live = useDelivery(kind, id);
  const mark = deliveryMarkView(loaded, live, queued, formatTime);
  if (!mark) return null;
  // the web's tones: rose for a failure, a dimmed foreground on its way, a dimmed emerald-400 once taken
  const color =
    mark.look === "failed"
      ? colors.danger
      : mark.look === "delivered"
        ? alpha(colors.joined, 0.7)
        : alpha(colors.text, 0.45);
  return (
    <Pressable
      onPress={() => Alert.alert(mark.label, mark.detail)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={mark.label}
      accessibilityHint="Says where it stands at each instance"
      style={style}>
      <Icon name={GLYPHS[mark.look]} size={size} color={color} />
    </Pressable>
  );
}
