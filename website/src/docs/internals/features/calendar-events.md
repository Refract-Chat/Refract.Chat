# Server calendars and events

Each server has one calendar: events belong directly to the server. Calendars start off; **Calendar and events** in Server Settings → Overview shows **Events** above the channel list. Turning it off keeps the events but hides the calendar and pauses reminders. A member on another instance uses the calendar from their own, which asks the server's instance for the events (see "Managing a server elsewhere" in [Federation protocol](../federation-protocol.md#how-the-main-flows-work)); invitations and private reminders aren't offered to them yet.

Every member can read an enabled calendar. Changing events needs the **Calendar events: create, update, delete** permissions, for every event in the server; authors don't bypass them.

## Events

- **The calendar** opens in the active pane with day, week and month views. In day and week views, click or drag across slots to create an event, drag one to move it, or drag its lower edge to change its length; drags snap to half hours (`CalendarTimeGrid.tsx`), and the form takes exact times.
- **A timed event** needs a name, date, start and end. **An all-day event** needs dates and sends no reminders. Banner, description, an OpenStreetMap pin, attendees and a linked channel are optional.
- **Times:** timed events are absolute, shown in the viewer's timezone. All-day events are UTC date boundaries with an exclusive end, shown as dates without conversion.
- **Attendees** can be chosen once a channel is linked, from the people who can see it; the server checks again on save. Changing the channel drops those who can't see the new one, and clearing it, or deleting the channel, drops everyone chosen. The creator always attends, accepted and uninvited (unless a bot), and can take themselves off.
- **Banners** use the profile banner framing dialog, and an upload isn't served until an event uses it.
- **Editing ends when the event starts** (`calendarEventCanBeEdited` in `sdk/src/calendar.ts`); after that it can only be deleted, and the API answers a change with 409. An all-day event is locked on each client from local midnight, and on the server once the date has begun everywhere (12 hours after its UTC midnight), so the server never refuses an edit a client offered.
- **New events** show a red count beside Events, which each member clears by opening an event's details; read state follows them across devices. Events from before someone joined don't count. A linked private channel is left out for members who can't see it.

## Invitations

Adding an attendee sends them a private invitation in their Inbox; editing an event invites only the people newly added. They answer **Accept**, **Tentative** or **Decline**, from the Inbox card or the event's details, and can change their answer at any time. Attendee pills are outlined grey (no answer), green, amber or red. An invitation stays unread until it is opened, answered or marked read.

Leaving, being kicked or being banned removes the member's attendance, invitations, reminders and read receipts with their membership, and rejoining doesn't restore them.

## Reminders and alerts

**Only people coming are reminded:** the creator, when attending, and invitees who accepted (`calendarRemindersApply`). A reminder is a private card in every open client, a desktop notification while the window is in the background, and a push. It comes 15 minutes before the start by default; Settings → Notifications turns reminders off or sets 1 to 10,080 minutes. **Snooze** reminds again five minutes before the start, while there is time. Dismissing and snoozing follow the person across devices.

A new invitation is announced the same three ways, with **Accept**, **Tentative** and **Decline** on the push.

Each alert first asks the server whether the event may alert that person (`calendarAlertsAllowed` in `backend/src/services/calendarAlerts.ts`):

- **Do Not Disturb** holds everything back.
- **Server notification settings:** nothing from a server, or about an event whose linked channel, they muted or set to **Nothing**. **Only mentions** lets it through, since the alert is addressed to them.
- **Muted and blocked people:** nothing about an event such a person created or invited them to.

Nothing held back is lost: a reminder is delivered once the hold ends, if the event hasn't started, and an invitation still reaches the Inbox, quietly. Pushes also follow the phone settings in [mobile push notifications](../mobile-push.md).

A linked text channel also gets one system message 15 minutes before a timed event, naming the creator and those who accepted, which raises no notification of its own. Reminders run in the API process every 15 seconds.

## Mobile app

A server with its calendar on shows **Events** above its channels, with the same count. It opens on cards, one event each, starting with the next one coming up: swipe left for later events and right for earlier ones, up to 180 days either side (`CALENDAR_CARD_REACH_DAYS`). A card on screen counts as opening the event. The header's calendar button swaps the cards for a month grid. Members with the event permissions create, edit and delete events there, with pickers drawn by the app rather than the phone, and the banner uploaded unframed.

Invitees answer on the card, or from **Event invitations** on the Server tab, which lists every invitation to an event still to come. While the app is open a new invitation shows as a banner and a reminder as a card over the screen; closed, both arrive as pushes whose buttons answer, snooze or dismiss.

The screens are `mobile/src/screens/CalendarScreen.tsx` and `CalendarEventFormScreen.tsx`, with parts in `mobile/src/components/calendar/`, data in `mobile/src/hooks/useServerCalendar.ts` and `mobile/src/lib/calendarInbox.ts`, and prompts in `mobile/src/components/CalendarAlertsBridge.tsx`. Date rules and card order are shared with the web through `sdk/src/calendar.ts`.

## API and storage

The SDK's `api.calendar` covers the [calendar routes](../../extend/rest-api.md#calendar) under `/api/v1/calendar`, and the `calendar:*` and `server:calendar:updated` [socket events](../../extend/socket-events.md) carry changes. Every route checks current membership and that the calendar is on; writes check the event permission.

The tables are `CalendarEvents`, `CalendarReminders` (one per event and attendee), `CalendarReads` (one per event and member) and `CalendarInvitations` (one per event and invitee). Channel reminder messages are sent under a transaction and a server lock so they go out once, and calendar writes share the member-removal lock, so an edit in flight can't restore a removed attendee.
