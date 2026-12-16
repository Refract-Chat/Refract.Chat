import { useEffect } from "react";
import { getServerCalendarsEnabled } from "@refract-chat/sdk";
import { CalendarDays } from "lucide-react";
import type { ServerRecord } from "../../lib/stores/serverStore";
import { calendarStore } from "../../lib/stores/calendarStore";
import { useStoreValue } from "../../hooks/useStoreValue";
import { useShell } from "../shell/ShellContext";
import { UnreadBadge } from "../UnreadBadge";

export function CalendarSidebarEntry({ server }: { server: ServerRecord }) {
  const shell = useShell();
  const state = useStoreValue(calendarStore, server.id)!;
  // a server on another instance too: its owner keeps the events, and says whether it has a calendar
  const enabled = getServerCalendarsEnabled(server.config);
  useEffect(() => {
    if (enabled) void calendarStore.loadUnread(server.id);
  }, [enabled, server.id]);
  if (!enabled) return null;
  return (
    <button
      type="button"
      className="fusion-server-events"
      onClick={() => shell.openCalendar?.(server.id)}
      aria-current={shell.calendarServerId === server.id ? "page" : undefined}
      aria-label="Open server events">
      <span className="fusion-server-events-icon" aria-hidden="true">
        <CalendarDays size={18} />
      </span>
      <span className="flex-1 font-medium">Events</span>
      <UnreadBadge count={state.count} label={`${state.count} new events`} />
    </button>
  );
}
