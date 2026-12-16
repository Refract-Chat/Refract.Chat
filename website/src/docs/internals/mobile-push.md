# Mobile push notifications

The backend pushes direct messages, server mentions, incoming calls, event invitations and event reminders to the Refract mobile app through the [push relay](https://github.com/Refract-Chat/Refract-Relay), which sends them through FCM (Android) and APNs (iOS). Every push is **encrypted for the device**: the relay, Google and Apple carry a device token and ciphertext, never who it is for, who sent it or what it says. Only the backend and the phone can read a push; the backend builds the plaintext and seals it with the key the phone registered.

## How a push travels

1. **Registration.** After sign-in the app gets its native FCM or APNs token (not an Expo push token) and makes a 32-byte secret for this sign-in. It registers both with its instance (`POST /api/v1/notifications/devices`). The secret is kept in the phone's keystore; on iOS it sits in a keychain group shared with the notification service extension, readable after the phone's first unlock.
2. **Deciding.** When a message is sent, a call starts, someone is invited to an event or an event's reminder falls due, the backend queues a job (`services/pushQueue.ts`, bee-queue in Redis, processed by the API server). `services/push.ts` works out who should hear of it, starting from accounts with a phone switched on (rules below).
3. **Sealing.** For each of their devices it builds the notification (title, text, routing data) and encrypts it with that device's secret: AES-256-GCM, `base64url(nonce ‖ ciphertext ‖ tag)`, AAD `refract-push-v1` (`sdk/src/pushCrypto.ts`).
4. **Relaying.** Up to 50 sealed pushes go to the relay in one signed request (`PushRelayService.push`): the relay-issued JWT plus a signature from the instance's identity key. The relay checks both, stamps the authenticated instance on each push, and hands them to FCM (data-only message) or APNs (alert with `mutable-content`).
5. **Opening.** On Android, expo-notifications hands the data-only message to the app's background task (`mobile/src/lib/pushBackground.ts`), which decrypts it, checks it is for the account and instance signed in, and posts the notification. On iOS, the notification service extension (`mobile/ios-extensions/NotificationService`) decrypts it before the system shows it, replacing the placeholder "New notification".

A push that can't be opened (sealed for an earlier sign-in, or altered) is dropped on Android. On iOS the placeholder shows, since dropping needs an entitlement Apple grants on request.

## Who is pushed to

A push needs all of:

- the account's **Send notifications to my phones** preference on, and the device itself switched on;
- the person **away**: no client of theirs has reported input within their chosen time (5 minutes by default). Web and desktop clients send `client:active` every 30 s while they are used. The desktop app counts input in any app. The mobile app counts while it is open. "Always" pushes even while they are active;
- not in **Do Not Disturb**, unless they allowed it;
- not from someone they muted or blocked, and not already read on another device. Hidden and deleted messages are never pushed.

Then by kind:

| Kind               | Pushed when                                                                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct messages    | "Direct messages" is on. A message that mentions people only reaches them, as for unread counts                                                                                           |
| Server mentions    | The server's and channel's own settings let the mention through (`shouldNotifyForServerMessage`, including mutes and @everyone/@role suppression), and "Server messages" is not "Nothing" |
| Other server posts | "Server messages" is "Everything my server settings allow", and those settings let it through                                                                                             |
| Incoming calls     | "Incoming calls" is on, and the call is still ringing (nobody but the caller has joined). Calls ring only in direct messages and group chats                                              |
| Event invitations  | "Events" is on, the invitation is still unanswered and unopened, and the event may alert the person at all (below)                                                                        |
| Event reminders    | "Events" is on, and the reminder itself was sent: the person created the event or accepted its invitation, has reminders on, and the event may alert them (below)                         |

An event alerts someone only where their own settings let it, checked once on the server for the open clients' prompt, the desktop notification and the push alike (`calendarAlertsAllowed`): not in Do Not Disturb, not from a server or linked channel they muted or set to "Nothing", and not about an event created by, or an invitation from, someone they muted or blocked. See [server calendars and events](features/calendar-events.md#reminders-and-alerts).

"Lock screen preview" chooses what a notification shows: sender, place and message (default), sender and place only, or nothing identifying. All of these are account preferences (`IClientPreferences.push*`, defaults in `sdk/src/pushPreferences.ts`), shown in the web's Settings → Notifications and the app's Settings → Notifications.

## On the phone

| Kind          | Android channel    | Sound        | Buttons                                                                                  | Tap                                   |
| ------------- | ------------------ | ------------ | ---------------------------------------------------------------------------------------- | ------------------------------------- |
| Message       | `refract.messages` | `danger.wav` | **Reply** (sends without opening; needs unlock), Open                                    | Opens the conversation                |
| Mention       | `refract.mentions` | `danger.wav` | **Reply** (as a reply to the message), View                                              | Opens the conversation at the message |
| Incoming call | `refract.calls`    | `call.wav`   | **Answer** (opens and joins), **Decline** (dismisses)                                    | Opens the call stage                  |
| Invitation    | `refract.events`   | `danger.wav` | **Accept**, **Tentative**, **Decline** (answer without opening; need unlock)             | Opens the event's card                |
| Reminder      | `refract.events`   | `danger.wav` | **View event**, **Snooze until 5 min before** (while there is time for one), **Dismiss** | Opens the event's card                |
| Test          | `refract.messages` | `danger.wav` |                                                                                          | Opens the app                         |

An invitation's push carries when the event starts as a moment, and the phone writes it in its own timezone and language, since the instance knows neither; a preview setting that hides details leaves it out. A reminder that returns after being snoozed replaces the one it was snoozed from. An invitation answered, or a reminder snoozed or dismissed, on another device is taken off the phone when the app is next open. While the app is open it shows these itself (a banner for an invitation, a card for a reminder) and a push for the same one stays silent.

On Android the buttons and channels are set up by the app's JavaScript (`mobile/src/lib/pushCategories.ts`); on iOS the notification service extension picks each kind's buttons, so a change there needs a native build.

A call that arrives more than 60 seconds after it started shows as "Missed call" instead of ringing. Opening a conversation clears its notifications, and returning to the app clears call notifications from calls long over. The two sounds are bundled through the `expo-notifications` plugin in `app.json` (`yarn --cwd mobile sync:sounds` after changing the frontend's audio).

### Sender pictures and conversation grouping

Message and mention pushes carry the sender's name, public profile-picture URL (a video's still poster) and the conversation's label inside the encrypted payload. The phone downloads the picture without credentials and falls back to a plain notification without it. "Nothing identifying" leaves all three out, and the picture is dropped first when a push nears the provider's size limit.

- **iOS:** the notification service extension uses Apple's communication notifications, threaded by instance, account and conversation. Both the app and the extension declare the Communication Notifications capability, which is turned on by hand in the Apple Developer portal ([Mobile releases](../develop/mobile-releases.md#ios)).
- **Android:** a `MessagingStyle` card per conversation holds its recent messages, with conversations bundled under a quiet summary (`modules/message-notifications`). Opening or dismissing a conversation clears its history.

Signing out clears delivered conversation notifications. Both are native changes: an over-the-air update can't add them.

## Devices and sign-ins

Each device belongs to the **sign-in** that registered it. The mobile app's sign-in lasts until it is signed out, revoked or the account deleted (see [session security](sessions.md)), and ending it removes the device:

- **Sign out** in the app ends the sign-in on the server (`POST /api/v1/auth/logout`), which removes the device. Without a connection it is queued and sent when the app next can; the app deletes its secret straight away.
- **Switch off** a device (web or app) keeps its notifications off even when the app opens again.
- **Remove** a device clears its registration; a phone still signed in registers again when it is next opened.
- **Sign out** a device from the list ends its sign-in remotely, as for a lost phone.
- **Send test** pushes a test notification to one device, past every preference.

Changing a password and the other credential recoveries revoke every sign-in, and with them every device. Tokens FCM or APNs report as dead are removed when a push to them fails.

## Registration API

The device routes are under `/api/v1/notifications/devices` ([REST endpoints](../extend/rest-api.md)). Registering needs a session that belongs to a sign-in, which the app's login makes:

```json
{
  "deviceId": "f6fb4b3371b947fc95848c1015c95428",
  "platform": "ios",
  "applicationId": "chat.refract.app",
  "token": "<native APNs token, hex>",
  "encryptionKey": "<32 random bytes, base64url>",
  "name": "iPhone",
  "apnsEnvironment": "production"
}
```

Lists never include tokens or keys. The installation id survives sign-out; the secret does not.

## Set it up

1. Register the instance with a relay and have it approved ([registration](https://github.com/Refract-Chat/Refract-Relay/blob/main/docs/registration.md)). `BASE_URL` must be the address the app signs in with: a decrypted push is only shown when its instance matches.
2. Build a development or release app. The extension, `expo-crypto` and the keychain group are native, so an OTA update can't add them.
   - Android reads `GOOGLE_SERVICES_JSON` (or `mobile/google-services.json`), whose client must match the package: `chat.refract.app`, or `chat.refract.app.dev` for development.
   - iOS: set `APPLE_TEAM_ID` for local builds. EAS provisions the extension (`<bundle id>.NotificationService`) from `extra.eas.build.experimental.ios.appExtensions` in `app.config.js`; the APNs environment of each build is registered with its device.
3. On the phone: sign in, allow notifications, then **Settings → Notifications → Send a test notification**, or **Send test** beside the phone in the web's settings.

The relay operator's `yarn test:push` sends an opaque payload no device can open: it proves provider credentials (iOS shows the placeholder; Android shows nothing). With `--key` set to a device's secret it sends a readable test.

## Tests

`yarn --cwd sdk test` (encryption, preferences, previews), `yarn --cwd backend test` (`push device`, `push delivery`, `push rules`, `sign-ins`), `yarn --cwd mobile test:notifications` (opening and presenting pushes, buttons, and that the iOS extension's constants match the app and SDK). The extension itself only builds on macOS or EAS. The relay's tests live with it in [Refract-Relay](https://github.com/Refract-Chat/Refract-Relay).
