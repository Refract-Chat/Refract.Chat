import { useEffect, useRef, useState } from "react";
import { BellRing, CalendarDays, Clock, X } from "lucide-react";
import { toast } from "sonner";
import {
  api,
  isApiErrorResponse,
  resolveCalendarReminderPreferences,
  SocketEventType,
  type ICalendarReminder,
} from "@refract-chat/sdk";
import { useAuth } from "../contexts/AuthContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSocket } from "../contexts/SocketContext";
import { useDisplayName } from "../hooks/useDisplayName";
import { appAudio } from "../lib/audio";
import { requestOpenCalendar } from "../lib/calendarNavigation";
import { electronAPI } from "../lib/electron";
import { isWindowFocused, showDesktopNotification, type DesktopNotification } from "../lib/notifications";
import { Button } from "./ui/button";

const reminderKey = (reminder: ICalendarReminder) => `${reminder.id}:${reminder.stage}:${reminder.dueAt}`;

/** Durable, private server prompts. Reconnecting reads the same state as the user's other devices. */
export function CalendarReminderBridge() {
  const { user } = useAuth();
  const { socket, isConnected } = useSocket();
  const { preferences, isLoaded } = usePreferences();
  const getDisplayName = useDisplayName();
  const [reminders, setReminders] = useState<ICalendarReminder[]>([]);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const userId = user?.id ?? null;
  const enabled = isLoaded && resolveCalendarReminderPreferences(preferences).enabled && user?.activeStatus !== "dnd";
  const latest = useRef({ preferences, enabled, userId });
  latest.current = { preferences, enabled, userId };
  const refreshRef = useRef<() => void>(() => {});
  const requestSequence = useRef(0);
  const lifecycleSequence = useRef(0);
  const mutating = useRef(false);
  const notified = useRef(new Set<string>());
  const desktop = useRef(new Map<string, DesktopNotification>());

  useEffect(() => {
    ++lifecycleSequence.current;
    setReminders([]);
    setBusy(false);
    mutating.current = false;
    notified.current.clear();
    desktop.current.forEach((notification) => notification.close());
    desktop.current.clear();
    if (!userId || !enabled) return;
    let active = true;

    const refresh = async () => {
      if (mutating.current) return;
      const sequence = ++requestSequence.current;
      try {
        const result = await api.calendar.pendingReminders();
        if (!active || sequence !== requestSequence.current || mutating.current) return;
        const pending = result.reminders.filter(
          (reminder) =>
            reminder.userId === userId &&
            !reminder.event.allDay &&
            new Date(reminder.event.startsAt).getTime() > Date.now(),
        );
        const keys = new Set(pending.map(reminderKey));
        desktop.current.forEach((notification, key) => {
          if (!keys.has(key)) {
            notification.close();
            desktop.current.delete(key);
          }
        });
        setReminders(pending);
        setNow(Date.now());
        let hasNew = false;
        for (const reminder of pending) {
          const key = reminderKey(reminder);
          if (notified.current.has(key)) continue;
          notified.current.add(key);
          hasNew = true;
          const prefs = latest.current.preferences;
          if (!isWindowFocused() && (prefs.enableDesktopNotifications ?? true)) {
            const notification = showDesktopNotification({
              title: `${reminder.serverName} · Event reminder`,
              body: `${reminder.event.name} starts ${new Date(reminder.event.startsAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}`,
              tag: `calendar-${reminder.id}`,
              onClick: () => {
                if (latest.current.userId === userId && latest.current.enabled) {
                  requestOpenCalendar(reminder.serverId, reminder.event.id);
                }
              },
            });
            if (notification) desktop.current.set(key, notification);
          }
        }
        if (hasNew) {
          appAudio.play("danger", { interrupt: true });
          if (!isWindowFocused() && (latest.current.preferences.flashOnNotification ?? true)) electronAPI.flashWindow();
        }
      } catch (error) {
        // A transient failure must not lose a prompt; reconnect, focus and the next poll retry it.
        if (active) console.debug("Could not refresh calendar reminders", error);
      }
    };
    refreshRef.current = () => void refresh();
    void refresh();
    const unsubscribe = [
      socket.on(SocketEventType.CALENDAR_REMINDER, refreshRef.current),
      socket.on(SocketEventType.CALENDAR_REMINDERS_UPDATED, refreshRef.current),
      socket.on(SocketEventType.CALENDAR_UPDATED, refreshRef.current),
      socket.on(SocketEventType.SERVER_UPDATED, refreshRef.current),
      socket.on(SocketEventType.SERVER_MEMBER_LEFT, refreshRef.current),
      socket.on(SocketEventType.SERVER_DELETED, refreshRef.current),
    ];
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      setNow(Date.now());
      setReminders((held) => held.filter((reminder) => new Date(reminder.event.startsAt).getTime() > Date.now()));
      void refresh();
    }, 15_000);
    return () => {
      active = false;
      ++lifecycleSequence.current;
      ++requestSequence.current;
      refreshRef.current = () => {};
      unsubscribe.forEach((off) => off());
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
      desktop.current.forEach((notification) => notification.close());
      desktop.current.clear();
    };
  }, [userId, enabled, socket]);

  useEffect(() => {
    if (isConnected) refreshRef.current();
  }, [isConnected, preferences.calendarReminderMinutes]);

  useEffect(() => {
    if (preferences.enableDesktopNotifications !== false) return;
    desktop.current.forEach((notification) => notification.close());
    desktop.current.clear();
  }, [preferences.enableDesktopNotifications]);

  const current = reminders.find((reminder) => new Date(reminder.event.startsAt).getTime() > now);
  const act = async (reminder: ICalendarReminder, action: "dismiss" | "snooze" | "open") => {
    if (mutating.current) return;
    const lifecycle = lifecycleSequence.current;
    const isCurrent = () => latest.current.userId === userId && lifecycle === lifecycleSequence.current;
    mutating.current = true;
    ++requestSequence.current;
    setBusy(true);
    try {
      if (action === "snooze") await api.calendar.snoozeReminder(reminder.id);
      else await api.calendar.dismissReminder(reminder.id);
      if (!isCurrent()) return;
      if (action === "open") requestOpenCalendar(reminder.serverId, reminder.event.id);
      setReminders((held) => held.filter((item) => item.id !== reminder.id));
      desktop.current.get(reminderKey(reminder))?.close();
      desktop.current.delete(reminderKey(reminder));
    } catch (error) {
      if (!isCurrent()) return;
      if (isApiErrorResponse(error) && error.code === "not_found") {
        setReminders((held) => held.filter((item) => item.id !== reminder.id));
      } else {
        toast.error(
          action === "snooze"
            ? "Could not snooze this reminder. Try again."
            : "Could not dismiss this reminder. Try again.",
        );
      }
    } finally {
      if (isCurrent()) {
        mutating.current = false;
        setBusy(false);
        refreshRef.current();
      }
    }
  };

  if (!enabled || !current || !userId) return null;
  const minutes = Math.max(1, Math.ceil((new Date(current.event.startsAt).getTime() - now) / 60_000));
  const canSnooze = current.canSnooze && new Date(current.event.startsAt).getTime() - now > 5 * 60_000;

  return (
    <aside
      aria-label="Calendar reminder"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[60] w-[min(25rem,calc(100vw-2.5rem))] rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl">
      <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
        <BellRing size={15} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{current.serverName} · System reminder</span>
        {reminders.length > 1 && <span>{reminders.length} reminders</span>}
        <button
          aria-label="Dismiss reminder"
          disabled={busy}
          onClick={() => void act(current, "dismiss")}
          className="rounded p-1 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <p className="text-sm">
        <span className="font-medium text-primary">@{getDisplayName(userId, current.serverId, user?.username)}</span>,
        your event starts in {minutes} {minutes === 1 ? "minute" : "minutes"}.
      </p>
      <p className="mt-1 break-words font-semibold">{current.event.name}</p>
      <time dateTime={current.event.startsAt} className="mt-1 block text-xs text-muted-foreground">
        {new Date(current.event.startsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
      </time>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void act(current, "open")}>
          <CalendarDays aria-hidden="true" /> View event
        </Button>
        {canSnooze && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(current, "snooze")}>
            <Clock aria-hidden="true" /> Snooze until 5 min before
          </Button>
        )}
      </div>
    </aside>
  );
}
