# Notifications

How people are told about messages and calls: popups, desktop notifications, unread counts and ringing. Phones are pushed to through the relay ([Mobile push](../mobile-push.md)).

## What people see

- **Popups and desktop notifications** for a message somewhere you aren't looking: an in-app toast, and an OS notification while the window is in the background, one per conversation.
- **Unread counts** on channels, conversations and servers, and in the window title. Your own messages never count. A member's counts in a channel start when they could first see it (`ChannelReadService.applyAccessChange`), so a newly granted role doesn't flood them with old messages.
- **Mentions** show as an `@` beside the count.
- **Incoming calls** ring the other members of a private conversation when someone asks to join its call. The ring stops when someone answers, declines or dismisses it, when the caller leaves, or after 45 seconds. Joining a server's voice channel rings nobody.

Each person's switches are preferences: `enableToastNotifications`, `enableDesktopNotifications`, `enableUnreadBadge` and `enableCallRinging`, all on unless turned off (Settings → Notifications). On a phone, `pushRingAllDevices` lets calls ring it while a desktop is active.

## Notification settings

Each person can set a server, or one of its channels (`backend/src/services/notificationSetting.ts`):

- **Mute**, for a while or until turned off: no popups, notifications or unread badges, except for mentions. Muting a server mutes its channels.
- **Level**: all messages, mentions only, or nothing. It decides what raises a popup or notification. A channel follows its server's level unless it has its own.
- **Suppress @everyone and @role**, so those stop counting as mentions.

The server applies mutes and suppression to the counts it rolls up. The client applies levels and mutes to popups, through the SDK's `shouldNotifyForServerMessage`. Urgent messages (`/!`) are never held back by a mute.
