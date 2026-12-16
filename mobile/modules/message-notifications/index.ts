import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{
        clear(): void;
        dismissEvent(identifier: string, messageId: number, sentAt: number): boolean;
      }>("RefractMessageNotifications")
    : null;

/** Also invalidates avatar downloads that have not posted yet, before an account is signed out. */
export function clearMessageNotifications(): void {
  try {
    native?.clear();
  } catch {
    // Old development clients have no module; Expo's normal dismissal remains available.
  }
}

/** True means the native rollup handled this event, even when a newer message kept the card visible. */
export function dismissMessageNotificationEvent(identifier: string, data: unknown): boolean {
  if (!native || !identifier.startsWith("refract.message.") || !data || typeof data !== "object") return false;
  const { messageId, sentAt } = data as { messageId?: unknown; sentAt?: unknown };
  if (
    typeof messageId !== "number" ||
    !Number.isSafeInteger(messageId) ||
    messageId <= 0 ||
    typeof sentAt !== "number" ||
    !Number.isFinite(sentAt)
  )
    return false;
  try {
    return native.dismissEvent(identifier, messageId, sentAt);
  } catch {
    return false;
  }
}
