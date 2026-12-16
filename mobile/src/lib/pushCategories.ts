import type * as Notifications from "expo-notifications";
import { CALENDAR_RESPONSE_ACTIONS, PushAction, PushCategory, PushChannel, PushSound } from "@refract-chat/sdk";

/**
 * The buttons on each kind of notification. Replying, declining a call,
 * answering an invitation and snoozing or dismissing a reminder happen without
 * opening the app. A reply or an answer to an invitation needs the phone
 * unlocked first, so nobody can speak for you from your lock screen.
 */
export function pushCategoryActions(): [string, Notifications.NotificationAction[]][] {
  const reply: Notifications.NotificationAction = {
    identifier: PushAction.REPLY,
    buttonTitle: "Reply",
    textInput: { submitButtonTitle: "Send", placeholder: "Message" },
    options: { opensAppToForeground: false, isAuthenticationRequired: true },
  };
  const open = (buttonTitle: string): Notifications.NotificationAction => ({
    identifier: PushAction.OPEN,
    buttonTitle,
    options: { opensAppToForeground: true },
  });
  const answer = (
    identifier: string,
    buttonTitle: string,
    isDestructive = false,
  ): Notifications.NotificationAction => ({
    identifier,
    buttonTitle,
    options: {
      opensAppToForeground: false,
      isAuthenticationRequired: true,
      ...(isDestructive ? { isDestructive } : {}),
    },
  });
  const dismiss: Notifications.NotificationAction = {
    identifier: PushAction.REMINDER_DISMISS,
    buttonTitle: "Dismiss",
    options: { opensAppToForeground: false },
  };
  return [
    [PushCategory.MESSAGE, [reply, open("Open chat")]],
    [PushCategory.MENTION, [reply, open("View message")]],
    [
      PushCategory.INCOMING_CALL,
      [
        { identifier: PushAction.ANSWER, buttonTitle: "Answer", options: { opensAppToForeground: true } },
        {
          identifier: PushAction.DECLINE,
          buttonTitle: "Decline",
          options: { opensAppToForeground: false, isDestructive: true },
        },
      ],
    ],
    [
      PushCategory.EVENT_INVITATION,
      [
        answer(PushAction.EVENT_ACCEPT, CALENDAR_RESPONSE_ACTIONS.accepted),
        answer(PushAction.EVENT_TENTATIVE, CALENDAR_RESPONSE_ACTIONS.tentative),
        answer(PushAction.EVENT_DECLINE, CALENDAR_RESPONSE_ACTIONS.declined, true),
      ],
    ],
    [
      PushCategory.EVENT_REMINDER,
      [
        open("View event"),
        {
          identifier: PushAction.REMINDER_SNOOZE,
          buttonTitle: "Snooze until 5 min before",
          options: { opensAppToForeground: false },
        },
        dismiss,
      ],
    ],
    [PushCategory.EVENT_REMINDER_FINAL, [open("View event"), dismiss]],
  ];
}

/** Kept independent of native imports so the channel and sound contract can be checked in Node. */
export async function configurePushCategories(notifications: typeof Notifications, platform: string): Promise<void> {
  if (platform === "android") {
    for (const [id, name, importance, sound] of [
      [PushChannel.MESSAGES, "Messages", notifications.AndroidImportance.HIGH, PushSound.MESSAGE],
      [PushChannel.MENTIONS, "Mentions", notifications.AndroidImportance.HIGH, PushSound.MENTION],
      [PushChannel.CALLS, "Incoming calls", notifications.AndroidImportance.MAX, PushSound.INCOMING_CALL],
      [PushChannel.EVENTS, "Events", notifications.AndroidImportance.HIGH, PushSound.EVENT],
    ] as const) {
      await notifications.setNotificationChannelAsync(id, { name, importance, sound });
    }
  }
  for (const [id, actions] of pushCategoryActions()) {
    await notifications.setNotificationCategoryAsync(id, actions);
  }
}
