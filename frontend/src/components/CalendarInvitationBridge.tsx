import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { SocketEventType, type ICalendarInvitation, type ICalendarInvitationsUpdatedEvent } from "@refract-chat/sdk";
import { useAuth } from "../contexts/AuthContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSocket } from "../contexts/SocketContext";
import { useDisplayName } from "../hooks/useDisplayName";
import { appAudio } from "../lib/audio";
import { requestOpenCalendar } from "../lib/calendarNavigation";
import { electronAPI } from "../lib/electron";
import { isWindowFocused, showDesktopNotification, type DesktopNotification } from "../lib/notifications";
import { calendarInvitationStore } from "../lib/stores/calendarInvitationStore";

function when(invitation: ICalendarInvitation): string {
  const { event } = invitation;
  return event.allDay
    ? `${event.startsAt.slice(0, 10)} · All day`
    : new Date(event.startsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Tells someone they were invited to an event, as the app does for a message:
 * a sound and a popup, or a desktop notification while the window is in the
 * background. Phones get the same news as a push.
 *
 * The server decides whether a new invitation may alert them at all (not in
 * Do Not Disturb, their settings for the server and the event's channel allow
 * it, they have not muted whoever sent it) and says so on the socket event.
 * An invitation without that word only joins the inbox, quietly.
 */
export function CalendarInvitationBridge() {
  const { user } = useAuth();
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const getDisplayName = useDisplayName();
  const userId = user?.id ?? null;
  const latest = useRef({ preferences, status: user?.activeStatus, getDisplayName });
  latest.current = { preferences, status: user?.activeStatus, getDisplayName };

  useEffect(() => {
    if (userId === null) return;
    let active = true;
    const shown = new Map<number, DesktopNotification>();
    const forget = (invitationId: number) => {
      shown.get(invitationId)?.close();
      shown.delete(invitationId);
      toast.dismiss(`calendar-invitation-${invitationId}`);
    };

    const announce = async (invitationId: number) => {
      await calendarInvitationStore.load(true);
      const invitation = calendarInvitationStore.get().invitations.find((item) => item.id === invitationId);
      // answered or opened somewhere else while it was being read: nothing left to announce
      if (!active || !invitation || invitation.status !== "pending" || invitation.readAt) return;
      const { preferences: current, status } = latest.current;
      // the server checked this too; a status set here a moment ago may not have reached it yet
      if (status === "dnd") return;
      const { event } = invitation;
      const inviter = latest.current.getDisplayName(invitation.invitedBy, event.serverId, "A member");
      const open = () => {
        forget(invitationId);
        void calendarInvitationStore.markRead(invitationId).catch(() => undefined);
        requestOpenCalendar(event.serverId, event.id);
      };

      appAudio.play("danger", { interrupt: true });
      if (isWindowFocused()) {
        if (current.enableToastNotifications ?? true) {
          toast(`${inviter} invited you to ${event.name}`, {
            id: `calendar-invitation-${invitationId}`,
            description: `${invitation.serverName} · ${when(invitation)}`,
            action: { label: "View event", onClick: open },
          });
        }
        return;
      }
      if (current.flashOnNotification ?? true) electronAPI.flashWindow();
      if (!(current.enableDesktopNotifications ?? true)) return;
      const notification = showDesktopNotification({
        title: `${invitation.serverName} · Event invitation`,
        body: `${inviter} invited you to ${event.name} · ${when(invitation)}`,
        tag: `calendar-invitation-${invitationId}`,
        onClick: open,
      });
      if (notification) {
        shown.get(invitationId)?.close();
        shown.set(invitationId, notification);
        notification.addEventListener("close", () => {
          if (shown.get(invitationId) === notification) shown.delete(invitationId);
        });
      }
    };

    const off = socket.on(SocketEventType.CALENDAR_INVITATIONS_UPDATED, (event: ICalendarInvitationsUpdatedEvent) => {
      const invitationId = event?.invitationId;
      if (typeof invitationId !== "number") return;
      if (event.notify) void announce(invitationId).catch(() => undefined);
      // answered, opened or withdrawn, here or on another device: its notification has had its day
      else forget(invitationId);
    });
    return () => {
      active = false;
      off();
      shown.forEach((notification) => notification.close());
      shown.clear();
    };
  }, [userId, socket]);

  return null;
}
