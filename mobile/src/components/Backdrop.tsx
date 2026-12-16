import React, { memo } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";

import { makeStyles } from "../contexts/ThemeContext";
import { alpha } from "../theme";

// React Native does not export the gradient type by name
type BackgroundImageValue = Exclude<NonNullable<ViewStyle["experimental_backgroundImage"]>, string>[number];

// where each glow sits, as the web's --fusion-aurora and colour themes place
// them (the first three are Fusion's), stretched for a portrait screen
const GLOWS = [
  { cx: "5%", cy: "12%", rx: "75%", ry: "45%" },
  { cx: "92%", cy: "34%", rx: "75%", ry: "45%" },
  { cx: "48%", cy: "110%", rx: "90%", ry: "50%" },
  { cx: "96%", cy: "100%", rx: "72%", ry: "43%" },
  { cx: "0%", cy: "72%", rx: "72%", ry: "43%" },
  { cx: "58%", cy: "-12%", rx: "72%", ry: "43%" },
] as const;

/** The aurora behind Fusion's glass: the theme's soft glows over the canvas. */
export const Backdrop = memo(function Backdrop() {
  const styles = useStyles();
  return <View pointerEvents="none" style={styles.fill} />;
});

const useStyles = makeStyles((colors) => ({
  fill: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.bg,
    // RN's native gradients use Core Animation layers on iOS and shaders on
    // Android. A full-screen SVG repaints its radial gradients on the CPU when
    // keyboard layout changes, blocking the very animation it sits behind.
    experimental_backgroundImage: colors.aurora
      .map<BackgroundImageValue>(({ color, opacity }, index) => {
        const place = GLOWS[index % GLOWS.length];
        return {
          type: "radial-gradient",
          shape: "ellipse",
          size: { x: place.rx, y: place.ry },
          position: { left: place.cx, top: place.cy },
          colorStops: [
            { color: alpha(color, opacity), positions: ["0%"] },
            { color: alpha(color, 0), positions: ["100%"] },
          ],
        };
      })
      // Background images paint first-on-top; SVG painted last-on-top.
      .reverse(),
  },
}));
