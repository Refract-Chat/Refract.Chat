import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  StyleSheet,
  View,
  useWindowDimensions,
  type ImageLoadEvent,
  type ImageURISource,
  type LayoutChangeEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import {
  clampNumber,
  clampTranslation,
  containSize,
  doubleTapView,
  focalZoom,
  MAX_PINCH_SCALE,
  MAX_ZOOM,
  MIN_PINCH_SCALE,
  type Size,
} from "../lib/zoom";

// a second tap this soon after the first is a double tap; a single tap closing waits this long to be sure
const DOUBLE_TAP_MS = 250;
const SETTLE = { duration: 180 };

interface ZoomableImageProps {
  source: ImageURISource;
  onClose: () => void;
}

/**
 * A picture filling its parent, fitted whole. Pinch to zoom about your fingers,
 * drag to move a zoomed picture, double tap to zoom in on the spot and back
 * out, and a single tap closes. A pinch may stretch past the limits and
 * springs back when let go.
 *
 * The gestures sit on an unmoving view and the picture moves inside it: a
 * gesture on a view that is itself being scaled reports its fingers in the
 * scaled view's own coordinates, and the zoom would chase them.
 */
export function ZoomableImage({ source, onClose }: ZoomableImageProps) {
  // until the container is measured, it is taken to be the screen
  const screen = useWindowDimensions();
  const [container, setContainer] = useState<Size>({ width: screen.width, height: screen.height });
  const [natural, setNatural] = useState<Size | null>(null);
  // the picture as drawn when fitted, which is what a zoomed picture can be moved over
  const content = useMemo(() => (natural ? containSize(natural, container) : container), [natural, container]);

  // read by the gestures, which run on the UI thread
  const bounds = useSharedValue({
    containerWidth: container.width,
    containerHeight: container.height,
    contentWidth: content.width,
    contentHeight: content.height,
  });
  useEffect(() => {
    bounds.value = {
      containerWidth: container.width,
      containerHeight: container.height,
      contentWidth: content.width,
      contentHeight: content.height,
    };
  }, [bounds, container, content]);

  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  // where the picture and the fingers were when a pinch took hold
  const pinchStart = useSharedValue({ scale: 1, x: 0, y: 0, focalX: 0, focalY: 0 });
  const panStart = useSharedValue({ x: 0, y: 0 });

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const close = useCallback(() => onCloseRef.current(), []);

  const gesture = useMemo(() => {
    /** back into the limits: a pinch that went past them springs in, and a picture left off centre is brought back */
    const settle = () => {
      "worklet";
      const { containerWidth, containerHeight, contentWidth, contentHeight } = bounds.value;
      const next = clampNumber(scale.value, 1, MAX_ZOOM);
      scale.value = withTiming(next, SETTLE);
      x.value = withTiming(clampTranslation(x.value, contentWidth, containerWidth, next), SETTLE);
      y.value = withTiming(clampTranslation(y.value, contentHeight, containerHeight, next), SETTLE);
    };

    const pinch = Gesture.Pinch()
      .onStart((event) => {
        const { containerWidth, containerHeight } = bounds.value;
        pinchStart.value = {
          scale: scale.value,
          x: x.value,
          y: y.value,
          focalX: event.focalX - containerWidth / 2,
          focalY: event.focalY - containerHeight / 2,
        };
      })
      .onUpdate((event) => {
        const { containerWidth, containerHeight } = bounds.value;
        const start = pinchStart.value;
        const next = clampNumber(start.scale * event.scale, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
        const view = focalZoom(
          start,
          { x: start.focalX, y: start.focalY },
          { x: event.focalX - containerWidth / 2, y: event.focalY - containerHeight / 2 },
          next,
        );
        scale.value = view.scale;
        x.value = view.x;
        y.value = view.y;
      })
      .onEnd(settle);

    // a second finger belongs to the pinch, which moves the picture with the fingers itself
    const pan = Gesture.Pan()
      .maxPointers(1)
      .onStart(() => {
        panStart.value = { x: x.value, y: y.value };
      })
      .onUpdate((event) => {
        const { containerWidth, containerHeight, contentWidth, contentHeight } = bounds.value;
        x.value = clampTranslation(panStart.value.x + event.translationX, contentWidth, containerWidth, scale.value);
        y.value = clampTranslation(panStart.value.y + event.translationY, contentHeight, containerHeight, scale.value);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDelay(DOUBLE_TAP_MS)
      .onEnd((event, success) => {
        if (!success) return;
        const { containerWidth, containerHeight, contentWidth, contentHeight } = bounds.value;
        const view = doubleTapView(
          { scale: scale.value, x: x.value, y: y.value },
          { x: event.x - containerWidth / 2, y: event.y - containerHeight / 2 },
          { width: contentWidth, height: contentHeight },
          { width: containerWidth, height: containerHeight },
        );
        scale.value = withTiming(view.scale, SETTLE);
        x.value = withTiming(view.x, SETTLE);
        y.value = withTiming(view.y, SETTLE);
      });

    const singleTap = Gesture.Tap().onEnd((_event, success) => {
      if (success) scheduleOnRN(close);
    });

    return Gesture.Race(Gesture.Simultaneous(pinch, pan), Gesture.Exclusive(doubleTap, singleTap));
  }, [bounds, scale, x, y, pinchStart, panStart, close]);

  const pictureStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setContainer((current) => (current.width === width && current.height === height ? current : { width, height }));
  };
  const onLoad = (event: ImageLoadEvent) => {
    const { width, height } = event.nativeEvent.source;
    if (width && height) setNatural({ width, height });
  };

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.fill}
        onLayout={onLayout}
        accessible
        accessibilityRole="button"
        accessibilityLabel="Close image"
        accessibilityActions={[{ name: "activate" }]}
        onAccessibilityAction={(event) => event.nativeEvent.actionName === "activate" && close()}>
        <Animated.View style={[styles.fill, pictureStyle]}>
          <Image source={source} resizeMode="contain" onLoad={onLoad} style={styles.fill} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
