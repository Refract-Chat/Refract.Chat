import { useSyncExternalStore } from "react";

import { calendarInbox, type CalendarInboxState } from "../lib/calendarInbox";

/** The account's event invitations: see `lib/calendarInbox`. */
export function useCalendarInbox(): CalendarInboxState {
  return useSyncExternalStore(calendarInbox.subscribe, calendarInbox.get);
}
