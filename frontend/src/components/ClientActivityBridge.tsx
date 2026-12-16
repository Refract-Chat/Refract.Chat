import { useEffect } from "react";
import { SocketEventType, socketManager } from "@refract-chat/sdk";

import { electronAPI } from "../lib/electron";
import { ACTIVITY_REPORT_INTERVAL_MS, createClientActivityReporter } from "../lib/clientActivity";

// Programmatic focus (including restoring the composer after reconnect) is not input.
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

/**
 * Tells the server while someone is using this client, so their phone is not
 * pushed to while they sit at their desk, and is once they walk away.
 *
 * Only that someone touched it lately crosses: no detail of what they did. In
 * the desktop app, input in any other app counts too, since someone working
 * elsewhere still sees this app's own notifications.
 */
export function ClientActivityBridge(): null {
  useEffect(() => {
    const reporter = createClientActivityReporter({
      isConnected: () => socketManager.isConnected,
      getSystemIdleSeconds: () => electronAPI.getSystemIdleSeconds(),
      emit: (data) =>
        socketManager.emit(SocketEventType.CLIENT_ACTIVE, {
          ...data,
          foreground: electronAPI.isElectron() || document.visibilityState === "visible",
        }),
    });
    const touch = () => reporter.touch();
    for (const name of INPUT_EVENTS) window.addEventListener(name, touch, { passive: true, capture: true });

    const report = () => void reporter.report();
    document.addEventListener("visibilitychange", report);
    const unsubscribe = socketManager.on("connect", report);
    report();
    const timer = setInterval(report, ACTIVITY_REPORT_INTERVAL_MS);

    return () => {
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", report);
      reporter.stop();
      for (const name of INPUT_EVENTS) window.removeEventListener(name, touch, { capture: true });
    };
  }, []);

  return null;
}
