import React, { useCallback, useMemo, useRef, type ReactNode } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { reachedReplyThreshold, replyOffset, replyProgress } from "../lib/swipe";
import { alpha } from "../theme";
import { Icon } from "./Icon";

// how far a finger moves before a swipe is told from a tap or a scroll
const CLAIM_DISTANCE = 12;
const ICON_SIZE = 30;

interface SwipeToReplyProps {
  enabled: boolean;
  onReply: () => void;
  children: ReactNode;
}

/**
 * Swipe what it wraps to the left to reply to it. The row follows the finger
 * (pulling harder against it past the reply distance), a reply icon comes in
 * behind it, and letting go past that distance replies. The row always springs
 * back. Only a clearly sideways move to the left is taken, so the list still
 * scrolls, a long press still opens the message's actions, and a swipe to the
 * right is left for going back.
 */
export function SwipeToReply({ enabled, onReply, children }: SwipeToReplyProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  // how far the finger has moved across (negative to the left)
  const drag = useSharedValue(0);
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;
  const reply = useCallback(() => onReplyRef.current(), []);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX(-CLAIM_DISTANCE)
        .failOffsetX(CLAIM_DISTANCE)
        .failOffsetY([-CLAIM_DISTANCE, CLAIM_DISTANCE])
        .onUpdate((event) => {
          drag.value = Math.min(0, event.translationX);
        })
        .onEnd((event, success) => {
          if (success && reachedReplyThreshold(event.translationX)) scheduleOnRN(reply);
        })
        .onFinalize(() => {
          if (drag.value !== 0) drag.value = withSpring(0, { overshootClamping: true });
        }),
    [enabled, drag, reply],
  );

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: replyOffset(drag.value) }] }));
  const iconStyle = useAnimatedStyle(() => {
    const progress = replyProgress(drag.value);
    return {
      opacity: interpolate(progress, [0.3, 1], [0, 1], Extrapolation.CLAMP),
      transform: [{ scale: interpolate(progress, [0, 1], [0.6, 1], Extrapolation.CLAMP) }],
    };
  });

  return (
    <View>
      <Animated.View style={[styles.icon, iconStyle]}>
        <Icon name="corner-up-left" size={16} color={colors.accent} />
      </Animated.View>
      <GestureDetector gesture={gesture}>
        <Animated.View style={rowStyle}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  // behind the row, at the right edge, where the swipe uncovers it
  icon: {
    position: "absolute",
    right: 14,
    top: "50%",
    marginTop: -ICON_SIZE / 2,
    width: ICON_SIZE,
    height: ICON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: ICON_SIZE / 2,
    backgroundColor: alpha(colors.accent, 0.16),
    pointerEvents: "none",
  },
}));
