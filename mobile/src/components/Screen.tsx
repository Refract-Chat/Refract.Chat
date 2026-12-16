import React from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { Backdrop } from "./Backdrop";

/** A screen's root: the aurora backdrop with the screen drawn over it. */
export function Screen({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.screen, style]}>
      <Backdrop />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
});
