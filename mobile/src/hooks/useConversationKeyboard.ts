import { useCallback, useEffect, useRef } from "react";
import { Keyboard, type TextInputInstance } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import type { RootStackParamList } from "../navigation/types";

/** Focus once per visit, after navigation, without interrupting someone reading history. */
export function useConversationKeyboard({
  navigation,
  channelId,
  autoFocus,
  jumpTo,
}: {
  navigation: NativeStackNavigationProp<RootStackParamList, "Channel">;
  channelId: number;
  autoFocus: boolean;
  jumpTo?: number;
}) {
  const inputRef = useRef<TextInputInstance>(null);
  const pending = useRef(false);
  const transitionReady = useRef(false);
  const allowed = useRef(autoFocus);
  const jump = useRef(jumpTo);
  allowed.current = autoFocus;
  jump.current = jumpTo;

  const focusIfReady = useCallback(() => {
    if (!pending.current || !transitionReady.current || !allowed.current || !navigation.isFocused()) return;
    if (!inputRef.current) return;
    pending.current = false;
    inputRef.current.focus();
  }, [navigation]);

  useFocusEffect(
    useCallback(() => {
      pending.current = !jump.current;
      transitionReady.current = false;
      const ready = () => {
        transitionReady.current = true;
        focusIfReady();
      };
      // Reused routes and navigation without an animation may not emit transitionEnd.
      const fallback = setTimeout(ready, 400);
      const unsubscribeStart = navigation.addListener("transitionStart", ({ data }) => {
        // Once an animation is known to be running, wait for its actual end,
        // including slow/accessibility transitions and interactive navigation.
        clearTimeout(fallback);
        if (data.closing) pending.current = false;
      });
      const unsubscribeEnd = navigation.addListener("transitionEnd", ({ data }) => {
        if (data.closing) return;
        clearTimeout(fallback);
        ready();
      });
      return () => {
        pending.current = false;
        transitionReady.current = false;
        clearTimeout(fallback);
        unsubscribeStart();
        unsubscribeEnd();
        inputRef.current?.blur();
      };
    }, [channelId, navigation, focusIfReady]),
  );

  useEffect(() => {
    // Clearing a handled jump must not subsequently open the keyboard over that message.
    if (jumpTo) pending.current = false;
    focusIfReady();
  }, [autoFocus, jumpTo, focusIfReady]);

  const dismissOnScroll = useCallback(() => {
    pending.current = false;
    Keyboard.dismiss();
  }, []);

  return { inputRef, dismissOnScroll };
}
