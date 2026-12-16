import { useSyncExternalStore } from "react";
import { calendarInvitationStore } from "../lib/stores/calendarInvitationStore";

export function useCalendarInvitations() {
  return useSyncExternalStore(calendarInvitationStore.subscribe, calendarInvitationStore.get);
}
