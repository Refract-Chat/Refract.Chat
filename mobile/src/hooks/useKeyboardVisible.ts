import { useEffect, useState } from "react";
import { Keyboard, Platform, useWindowDimensions, type KeyboardEvent } from "react-native";

/** One keyboard event drives both the conversation inset and composer safe-area spacing. */
export function useConversationKeyboardLayout() {
  const { height: windowHeight } = useWindowDimensions();
  const [layout, setLayout] = useState(() => ({
    visible: Keyboard.isVisible(),
    bottom: Platform.OS === "ios" ? Math.max(0, windowHeight - (Keyboard.metrics()?.screenY ?? windowHeight)) : 0,
  }));
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const change = (event: KeyboardEvent, hidden = false) => {
      const frame = event.endCoordinates;
      // A floating iPad keyboard does not cover the conversation's bottom edge.
      const docked = !hidden && frame.height > 0 && frame.screenY + frame.height >= windowHeight - 1;
      const bottom = ios && docked ? Math.max(0, windowHeight - frame.screenY) : 0;
      // Schedule before the single state update. Awaiting measurements or letting
      // a second listener adjust safe-area padding starts a later animation.
      if (ios) Keyboard.scheduleLayoutAnimation(event);
      setLayout({ visible: !hidden && frame.height > 0 && frame.screenY < windowHeight, bottom });
    };
    const shown = Keyboard.addListener(ios ? "keyboardWillChangeFrame" : "keyboardDidShow", change);
    const hidden = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", (event) => change(event, true));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [windowHeight]);
  return layout;
}
