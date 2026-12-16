import { useEffect, useRef } from "react";
import { Alert, AppState } from "react-native";

import { useCall } from "../contexts/CallContext";
import { useAppUpdate } from "../hooks/useAppUpdate";
import { navigationRef } from "../navigation/ref";

// expo-updates only checks by itself at launch, and Android rarely relaunches an app
const RECHECK_MS = 15 * 60_000;

/**
 * Keeps the app's update moving: checks again when the app comes back to the
 * foreground, and offers the restart once an update has downloaded. It never
 * asks during a call, since restarting would end it.
 */
export function UpdateBridge() {
  const { state, check, install } = useAppUpdate();
  const { status, incomingCall } = useCall();
  const inCall = status !== "idle" || !!incomingCall;

  const checkedAtRef = useRef(state.checkedAt);
  checkedAtRef.current = state.checkedAt;
  useEffect(() => {
    if (!state.enabled) return;
    const subscription = AppState.addEventListener("change", (next) => {
      const last = checkedAtRef.current?.getTime() ?? 0;
      if (next === "active" && Date.now() - last > RECHECK_MS) void check();
    });
    return () => subscription.remove();
  }, [state.enabled, check]);

  // asked once per update; "Later" leaves it to install on the next launch
  const promptedRef = useRef<string | null>(null);
  const pendingKey = state.pending
    ? `${state.pending.updateId ?? "rollback"}:${state.pending.createdAt.getTime()}`
    : null;
  useEffect(() => {
    if (!pendingKey || inCall || promptedRef.current === pendingKey) return;
    promptedRef.current = pendingKey;
    // the Updates screen offers the same choice itself
    if (navigationRef.isReady() && navigationRef.getCurrentRoute()?.name === "Updates") return;
    Alert.alert("Update ready", "Restart now to update, or it installs the next time the app starts.", [
      { text: "Later", style: "cancel" },
      { text: "Update now", onPress: () => void install() },
    ]);
  }, [pendingKey, inCall, install]);

  return null;
}
