import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { NotificationResponse } from "expo-notifications";
import { api, PushAction } from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { dismissPushNotifications, getPushNotifications } from "../lib/pushNotifications";
import {
  CALL_RING_SECONDS,
  dismissPresentedPushEvent,
  isEventPush,
  markPushEventHandled,
  parsePushTarget,
  pushEventKey,
  pushTargetMatchesSession,
} from "../lib/pushTarget";
import { navigationRef } from "../navigation/ref";
import { recordIncomingCall } from "../lib/callHistory";
import { dismissMessageNotificationEvent } from "../../modules/message-notifications";

/** Retain a cold-start tap until session restoration and navigation have both finished. */
export function PushNotificationsBridge({ ready }: { ready: boolean }) {
  const { status, instanceUrl, user } = useSession();
  const [pending, setPending] = useState<NotificationResponse | null>(null);
  const handled = useRef(new Set<string>());
  // Retain missed calls before removing their stale ringing notification.
  useEffect(() => {
    if (!instanceUrl || !user || status !== "signedIn") return;
    let cancelled = false;
    const clearOldCalls = () =>
      void getPushNotifications()
        .then(async (notifications) => {
          if (!notifications) return;
          const shown = await notifications.getPresentedNotificationsAsync();
          for (const notification of shown) {
            if (cancelled) return;
            const target = parsePushTarget(notification.request.content.data);
            if (
              !target ||
              !target.channelId ||
              !pushTargetMatchesSession(target, instanceUrl, user.id) ||
              (target.type !== "incoming_call" && !target.callStartedAt)
            )
              continue;
            const startedAt = target.callStartedAt ?? target.sentAt ?? 0;
            const expired = Date.now() - startedAt > CALL_RING_SECONDS * 1000;
            await recordIncomingCall(
              { instanceUrl, userId: user.id },
              {
                channelId: target.channelId,
                startedAt,
                callerName: notification.request.content.title ?? "Incoming call",
                outcome: expired ? "missed" : "ringing",
              },
            );
            if (expired && target.type === "incoming_call")
              await notifications.dismissNotificationAsync(notification.request.identifier);
          }
          if (!cancelled && user.activeStatus === "dnd")
            await dismissPushNotifications((target) => pushTargetMatchesSession(target, instanceUrl, user.id));
        })
        .catch(() => undefined);
    clearOldCalls();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") clearOldCalls();
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, [instanceUrl, user?.id, user?.activeStatus, status]);

  useEffect(() => {
    let cancelled = false;
    let listener: { remove: () => void } | undefined;
    void getPushNotifications()
      .then((notifications) => {
        if (!notifications || cancelled) return;
        const receive = (response: NotificationResponse) => {
          // replies, declined calls, invitation answers and reminder snoozes are handled in the background (lib/pushBackground)
          if (
            response.actionIdentifier === notifications.DEFAULT_ACTION_IDENTIFIER ||
            response.actionIdentifier === PushAction.OPEN ||
            response.actionIdentifier === PushAction.ANSWER
          ) {
            setPending(response);
          }
        };
        listener = notifications.addNotificationResponseReceivedListener(receive);
        const last = notifications.getLastNotificationResponse();
        if (last) receive(last);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      listener?.remove();
    };
  }, []);

  useEffect(() => {
    if (!pending || !ready || status !== "signedIn" || !instanceUrl || !user || !navigationRef.isReady()) return;
    const identifier = pending.notification.request.identifier;
    const target = parsePushTarget(pending.notification.request.content.data);
    if (
      target &&
      pushTargetMatchesSession(target, instanceUrl, user.id) &&
      markPushEventHandled(handled.current, pushEventKey(identifier, pending.notification.request.content.data))
    ) {
      const callStartedAt = target.callStartedAt ?? target.sentAt ?? 0;
      const expiredCall = Date.now() - callStartedAt > CALL_RING_SECONDS * 1000;
      if (target.channelId && (target.type === "incoming_call" || target.callStartedAt))
        void recordIncomingCall(
          { instanceUrl, userId: user.id },
          {
            channelId: target.channelId,
            startedAt: callStartedAt,
            callerName: pending.notification.request.content.title ?? "Incoming call",
            outcome: expiredCall ? "missed" : "ringing",
          },
        ).catch(() => undefined);
      // a test notification only opens the app
      if (isEventPush(target.type) && target.serverId && target.eventId) {
        // an invitation or reminder opens on its event's card, which is that invitation read
        navigationRef.navigate("Calendar", { serverId: target.serverId, eventId: target.eventId, focus: Date.now() });
        if (target.invitationId) void api.calendar.markInvitationRead(target.invitationId).catch(() => undefined);
      } else if (target.channelId && target.type === "incoming_call" && !expiredCall) {
        navigationRef.navigate("VoiceStage", {
          channelId: target.channelId,
          join: pending.actionIdentifier === PushAction.ANSWER,
        });
      } else if (target.channelId) {
        navigationRef.navigate("Channel", {
          channelId: target.channelId,
          serverId: target.serverId,
          jumpTo: target.messageId,
        });
      }
    }
    setPending(null);
    void getPushNotifications()
      .then((notifications) => {
        notifications?.clearLastNotificationResponse();
        return (
          notifications &&
          dismissPresentedPushEvent(
            notifications,
            identifier,
            pending.notification.request.content.data,
            dismissMessageNotificationEvent,
          )
        );
      })
      .catch(() => undefined);
  }, [pending, ready, status, instanceUrl, user]);

  return null;
}
