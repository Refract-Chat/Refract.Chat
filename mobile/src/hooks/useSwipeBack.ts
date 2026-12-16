import { useCallback, useMemo, useRef } from "react";
import { Keyboard, useWindowDimensions } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { Gesture } from "react-native-gesture-handler";
import { cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { shouldGoBack } from "../lib/swipe";
import type { RootNavigation } from "../navigation/types";

// how far a finger moves before a swipe is told from a tap or a scroll
const CLAIM_DISTANCE = 12;
const BACK_EDGE = 32;

/**
 * Swipe either way on the header to go back. In the conversation, a right
 * swipe anywhere or a left swipe from the right edge goes back, leaving
 * ordinary left swipes on messages available for replying.
 *
 * Only clearly sideways movement is taken, so lists still scroll and rows
 * can still be long-pressed. Put each gesture in a
 * `GestureDetector` around a view it should start from, and `style` on the
 * animated view that should move. The whole screen, including its background,
 * must move over a transparent native scene which retains the previous route.
 * These routes disable the native dismiss gesture so both edges use this pan.
 */
export function useSwipeBack(
  onBack: () => void,
  animation: "slide_from_right" | "slide_from_bottom" = "slide_from_right",
) {
  const navigation = useNavigation<RootNavigation>();
  const { width } = useWindowDimensions();
  const offset = useSharedValue(0);
  const startOffset = useSharedValue(0);
  const owner = useSharedValue<"right" | "left" | "either" | null>(null);
  const closing = useSharedValue(false);
  const focused = useRef(false);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const goBack = useCallback(() => {
    if (focused.current) onBackRef.current();
  }, []);
  const prepare = useCallback(() => {
    if (!focused.current) return;
    Keyboard.dismiss();
    // The pan supplies the transition. Apply this before its completion so
    // removing the native route cannot play a second slide in the other direction.
    navigation.setOptions({ animation: "none" });
  }, [navigation]);
  const restore = useCallback(() => {
    if (focused.current) navigation.setOptions({ animation });
  }, [animation, navigation]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      cancelAnimation(offset);
      offset.value = 0;
      closing.value = false;
      owner.value = null;
      restore();
      return () => {
        focused.current = false;
        cancelAnimation(offset);
        owner.value = null;
        // Keep a completed swipe offscreen until the native route is removed.
        // Resetting here would flash the departing page during dismissal.
      };
    }, [offset, owner, closing, restore]),
  );

  const { headerGesture, bodyGesture, edgeGesture } = useMemo(() => {
    // a gesture can sit in only one detector, so each place gets its own, moving the same offset
    const makeGesture = (direction: "right" | "left" | "either", edgeOnly = false) => {
      const pan = Gesture.Pan()
        .failOffsetY([-CLAIM_DISTANCE, CLAIM_DISTANCE])
        .onStart(() => {
          if (closing.value) return;
          cancelAnimation(offset);
          startOffset.value = offset.value;
          owner.value = direction;
          scheduleOnRN(prepare);
        })
        .onUpdate((event) => {
          if (closing.value || owner.value !== direction) return;
          offset.value = Math.max(-width, Math.min(width, startOffset.value + event.translationX));
        })
        .onEnd((event, success) => {
          if (closing.value || owner.value !== direction) return;
          if (success && shouldGoBack(offset.value, event.velocityX, width, direction)) {
            closing.value = true;
            offset.value = withTiming(offset.value < 0 ? -width : width, { duration: 180 }, (finished) => {
              if (finished) scheduleOnRN(goBack);
            });
          } else {
            offset.value = withSpring(0, { overshootClamping: true }, (finished) => {
              if (finished) scheduleOnRN(restore);
            });
          }
        })
        .onFinalize((_event, success) => {
          // onEnd does not run when another gesture or the OS cancels a pan.
          // A cancelled left/right competitor must not reset the active pan.
          if (owner.value !== direction || closing.value) return;
          if (!success) {
            offset.value = withSpring(0, { overshootClamping: true }, (finished) => {
              if (finished) scheduleOnRN(restore);
            });
          }
          owner.value = null;
        });
      if (direction === "either") return pan.activeOffsetX([-CLAIM_DISTANCE, CLAIM_DISTANCE]);
      if (direction === "right") {
        pan.activeOffsetX(CLAIM_DISTANCE).failOffsetX(-CLAIM_DISTANCE);
        if (edgeOnly) {
          pan.onTouchesDown((event, manager) => {
            if ((event.allTouches[0]?.absoluteX ?? width) > BACK_EDGE) manager.fail();
          });
        }
        return pan;
      }
      return pan
        .activeOffsetX(-CLAIM_DISTANCE)
        .failOffsetX(CLAIM_DISTANCE)
        .onTouchesDown((event, manager) => {
          if ((event.allTouches[0]?.absoluteX ?? 0) < width - BACK_EDGE) manager.fail();
        });
    };
    return {
      headerGesture: makeGesture("either"),
      bodyGesture: Gesture.Race(makeGesture("right"), makeGesture("left")),
      // Native video controls need the middle of the screen for scrubbing.
      edgeGesture: Gesture.Race(makeGesture("right", true), makeGesture("left")),
    };
  }, [offset, startOffset, owner, closing, width, prepare, goBack, restore]);

  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }));

  return { style, headerGesture, bodyGesture, edgeGesture };
}
