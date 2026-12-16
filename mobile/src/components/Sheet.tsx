import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Reanimated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { makeStyles } from "../contexts/ThemeContext";
import { shouldDismissSheet } from "../lib/sheetGesture";
import { alpha, radius } from "../theme";
import { Text } from "./Text";

const OPEN = { duration: 240 };
const CLOSE = { duration: 180 };
const SETTLE = { damping: 24, stiffness: 280, overshootClamping: true };

interface SheetProps {
  visible: boolean;
  onClose: () => void;
  /** Native presentation is visible; inputs can now take keyboard focus. */
  onShow?: () => void;
  /** The presentation has finished dismissing; safe to open another modal. */
  onDismiss?: () => void;
  title?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

/**
 * A bottom sheet in Fusion's overlay glass, for menus and pickers: slides up,
 * closes on a downward header swipe, a tap outside or the back button.
 */
export function Sheet({ visible, onClose, onShow, onDismiss, title, children, style }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const bottom = Math.max(insets.bottom, 8);
  const maxHeight = Math.max(1, Math.min(height * 0.8, height - insets.top - bottom - 24));
  const [presented, setPresented] = useState(visible);
  const presentedRef = useRef(presented);
  const shown = useRef(false);
  const measured = useRef(false);
  const enterPending = useRef(true);
  const awaitingDismiss = useRef(false);
  const mounted = useRef(true);
  const transition = useRef(0);
  const dismissalPending = useRef(false);
  const content = useRef({ title, children, style });
  // Callers often clear a selection on close. Retain its body until it has slid away.
  if (visible) content.current = { title, children, style };
  const offset = useSharedValue(height);
  const backdrop = useSharedValue(0);
  const sheetHeight = useSharedValue(maxHeight);
  const dragStart = useSharedValue(0);
  const closing = useSharedValue(!visible);
  const visibleRef = useRef(visible);
  const onCloseRef = useRef(onClose);
  const onDismissRef = useRef(onDismiss);
  const closeFrame = useRef<number | null>(null);
  presentedRef.current = presented;
  visibleRef.current = visible;
  onCloseRef.current = onClose;
  onDismissRef.current = onDismiss;

  const springBack = useCallback(() => {
    offset.value = withSpring(0, SETTLE);
    backdrop.value = withTiming(1, OPEN);
  }, [offset, backdrop]);

  const open = useCallback(() => {
    offset.value = withTiming(0, OPEN);
    backdrop.value = withTiming(1, OPEN);
  }, [offset, backdrop]);

  const startEnter = useCallback(() => {
    if (!visibleRef.current || !shown.current || !measured.current || !enterPending.current) return;
    enterPending.current = false;
    offset.value = sheetHeight.value + bottom;
    open();
  }, [bottom, offset, sheetHeight, open]);

  const finishClose = useCallback((serial: number) => {
    // A new presentation can cancel an exit after its UI callback was queued.
    if (mounted.current && !visibleRef.current && transition.current === serial) {
      awaitingDismiss.current = Platform.OS === "ios";
      setPresented(false);
    }
  }, []);

  const handleDismiss = useCallback(() => {
    if (!mounted.current || presentedRef.current) return;
    shown.current = false;
    const reopening = awaitingDismiss.current && visibleRef.current;
    awaitingDismiss.current = false;
    if (reopening) {
      // UIKit must finish dismissing the old controller before a rapid reopen.
      setPresented(true);
      return;
    }
    if (dismissalPending.current && !visibleRef.current) {
      dismissalPending.current = false;
      onDismissRef.current?.();
    }
  }, []);

  const requestClose = useCallback(() => {
    if (!mounted.current || !visibleRef.current) return;
    onCloseRef.current();
    if (closeFrame.current !== null) cancelAnimationFrame(closeFrame.current);
    closeFrame.current = requestAnimationFrame(() => {
      closeFrame.current = null;
      // A busy sheet can decline to close. Restore its handle in that case.
      if (mounted.current && visibleRef.current) springBack();
    });
  }, [springBack]);

  useLayoutEffect(() => {
    const serial = ++transition.current;
    closing.value = !visible;
    cancelAnimation(offset);
    cancelAnimation(backdrop);
    if (visible) {
      dismissalPending.current = true;
      if (presentedRef.current && shown.current) {
        if (enterPending.current) startEnter();
        else open();
      } else {
        measured.current = false;
        enterPending.current = true;
        offset.value = height;
        backdrop.value = 0;
        if (!awaitingDismiss.current) setPresented(true);
      }
    } else if (presentedRef.current) {
      // Only the panel moves. The full-screen scrim fades in place.
      backdrop.value = withTiming(0, CLOSE);
      offset.value = withTiming(sheetHeight.value + bottom, CLOSE, (finished) => {
        if (finished) scheduleOnRN(finishClose, serial);
      });
    }
  }, [visible, height, bottom, offset, backdrop, closing, sheetHeight, open, startEnter, finishClose]);

  useEffect(() => {
    // Android does not emit Modal.onDismiss; notify after the hidden state commits.
    if (!presented && Platform.OS !== "ios") handleDismiss();
  }, [presented, handleDismiss]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (closeFrame.current !== null) cancelAnimationFrame(closeFrame.current);
      cancelAnimation(offset);
      cancelAnimation(backdrop);
    };
  }, [offset, backdrop]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(visible)
        .maxPointers(1)
        .activeOffsetY(4)
        .failOffsetY(-4)
        .failOffsetX([-24, 24])
        .onBegin(() => {
          if (closing.value) return;
          cancelAnimation(offset);
          cancelAnimation(backdrop);
          dragStart.value = offset.value;
        })
        .onUpdate((event) => {
          if (closing.value) return;
          offset.value = Math.max(0, dragStart.value + event.translationY);
          backdrop.value = Math.max(0, 1 - offset.value / Math.max(1, sheetHeight.value + bottom));
        })
        .onEnd((event, success) => {
          if (closing.value) return;
          if (
            success &&
            shouldDismissSheet(dragStart.value + event.translationY, event.velocityY / 1000, sheetHeight.value)
          ) {
            scheduleOnRN(requestClose);
          } else {
            offset.value = withSpring(0, SETTLE);
            backdrop.value = withTiming(1, OPEN);
          }
        })
        .onFinalize((_event, success) => {
          if (!success && !closing.value) {
            offset.value = withSpring(0, SETTLE);
            backdrop.value = withTiming(1, OPEN);
          }
        }),
    [visible, offset, backdrop, dragStart, closing, sheetHeight, bottom, requestClose],
  );

  const panelStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const scrimStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));

  return (
    <Modal
      visible={presented}
      transparent
      animationType="none"
      onRequestClose={requestClose}
      onAccessibilityEscape={requestClose}
      onShow={() => {
        shown.current = true;
        startEnter();
        if (visibleRef.current) onShow?.();
      }}
      onDismiss={handleDismiss}
      statusBarTranslucent
      hardwareAccelerated>
      <GestureHandlerRootView style={styles.root}>
        <Reanimated.View style={[styles.scrim, scrimStyle]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={requestClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
          />
        </Reanimated.View>
        <KeyboardAvoidingView
          behavior="padding"
          style={[
            styles.position,
            { marginBottom: bottom, marginLeft: Math.max(insets.left, 12), marginRight: Math.max(insets.right, 12) },
          ]}>
          <Reanimated.View
            onLayout={(event) => {
              sheetHeight.value = event.nativeEvent.layout.height;
              measured.current = true;
              startEnter();
            }}
            pointerEvents={visible ? "auto" : "none"}
            style={[styles.sheet, { maxHeight }, content.current.style, panelStyle]}>
            <GestureDetector gesture={pan}>
              <View
                collapsable={false}
                style={styles.header}
                accessible
                accessibilityRole="button"
                accessibilityLabel="Close menu"
                accessibilityHint="Swipe down to close"
                accessibilityActions={[{ name: "activate" }, { name: "dismiss" }]}
                onAccessibilityTap={requestClose}
                onAccessibilityAction={(event) => {
                  if (event.nativeEvent.actionName === "activate" || event.nativeEvent.actionName === "dismiss") {
                    requestClose();
                  }
                }}>
                <View style={styles.grabberTarget}>
                  <View style={styles.grabber} />
                </View>
                {content.current.title ? <Text style={styles.title}>{content.current.title}</Text> : null}
              </View>
            </GestureDetector>
            {content.current.children}
          </Reanimated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

interface SheetScrollViewProps extends ScrollViewProps {
  /** Fill the remaining space in a sheet with an explicit height. */
  fill?: boolean;
}

/** Content-sized by default, with an overflow thumb visible before the first swipe. */
export function SheetScrollView({
  children,
  fill = false,
  style,
  contentContainerStyle,
  onLayout,
  onContentSizeChange,
  onScroll,
  ...props
}: SheetScrollViewProps) {
  const styles = useStyles();
  const [viewportHeight, setViewportHeight] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const offset = useRef(new Animated.Value(0)).current;
  const overflowing = viewportHeight > 0 && contentHeight > viewportHeight + 1;
  const thumbHeight = Math.min(
    viewportHeight,
    Math.max(28, (viewportHeight * viewportHeight) / Math.max(contentHeight, 1)),
  );
  const thumbTop = offset.interpolate({
    inputRange: [0, Math.max(contentHeight - viewportHeight, 1)],
    outputRange: [0, Math.max(viewportHeight - thumbHeight, 0)],
    extrapolate: "clamp",
  });
  const handleScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: offset } } }], {
        useNativeDriver: true,
        listener: onScroll,
      }),
    [offset, onScroll],
  );

  return (
    <View style={[styles.scroll, fill && styles.scrollFill, style]}>
      <Animated.ScrollView
        {...props}
        style={[styles.scroll, fill && styles.scrollFill]}
        contentContainerStyle={[styles.scrollContent, contentContainerStyle]}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={(event) => {
          setViewportHeight(event.nativeEvent.layout.height);
          onLayout?.(event);
        }}
        onContentSizeChange={(width, height) => {
          setContentHeight(height);
          onContentSizeChange?.(width, height);
        }}
        onScroll={handleScroll}>
        {children}
      </Animated.ScrollView>
      {overflowing ? (
        <View pointerEvents="none" accessible={false} style={[styles.scrollTrack, { height: viewportHeight }]}>
          <Animated.View style={[styles.scrollThumb, { height: thumbHeight, transform: [{ translateY: thumbTop }] }]} />
        </View>
      ) : null}
    </View>
  );
}

/** One row of a sheet menu. */
export function SheetItem({
  icon,
  label,
  onPress,
  danger,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [styles.item, pressed && styles.itemPressed, disabled && styles.itemDisabled]}>
      <View style={styles.itemIcon}>{icon}</View>
      <Text style={[styles.itemLabel, danger && styles.itemDanger]}>{label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors, type) => ({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: alpha(colors.shadow, 0.6),
  },
  position: {
    flexShrink: 1,
  },
  sheet: {
    flexShrink: 1,
    paddingBottom: 12,
    paddingHorizontal: 12,
    borderRadius: radius.dock,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.line,
    borderTopColor: colors.highlight,
    backgroundColor: colors.overlay,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  scrollFill: {
    // Yoga gives an explicit flexGrow priority over the flex shorthand.
    flexGrow: 1,
    flexBasis: 0,
  },
  scrollContent: {
    paddingRight: 10,
  },
  scrollTrack: {
    position: "absolute",
    right: 0,
    top: 0,
    width: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.line,
  },
  scrollThumb: {
    position: "absolute",
    top: 0,
    width: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.muted,
  },
  header: {
    flexShrink: 0,
    marginHorizontal: -12,
  },
  grabberTarget: {
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  title: {
    flexShrink: 0,
    ...type.label,
    paddingHorizontal: 20,
    paddingBottom: 10,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 46,
    paddingHorizontal: 10,
    borderRadius: radius.lg,
  },
  itemPressed: {
    backgroundColor: colors.accentBg,
  },
  itemDisabled: {
    opacity: 0.45,
  },
  itemIcon: {
    width: 22,
    alignItems: "center",
  },
  itemLabel: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
  },
  itemDanger: {
    color: colors.danger,
  },
}));
