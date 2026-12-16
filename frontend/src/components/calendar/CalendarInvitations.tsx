import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { toApiErrorResponse, type ICalendarInvitation } from "@refract-chat/sdk";
import { useCalendarInvitations } from "../../hooks/useCalendarInvitations";
import { useDisplayName } from "../../hooks/useDisplayName";
import { calendarInvitationStore } from "../../lib/stores/calendarInvitationStore";
import { requestOpenCalendar } from "../../lib/calendarNavigation";
import { Button } from "../ui/button";
import { CalendarInvitationResponse } from "./CalendarInvitationResponse";
import "./calendar.css";

export function CalendarInvitations({ unreadOnly = false }: { unreadOnly?: boolean }) {
  const state = useCalendarInvitations();
  const invitations = state.invitations.filter((invitation) => !unreadOnly || !invitation.readAt);
  if (!invitations.length && !state.error && !state.loading) return null;
  return (
    <section className="calendar-invitations" aria-label="Event invitations">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <CalendarDays size={17} />
        Event invitations
      </h2>
      {state.error && (
        <div role="alert" className="text-sm">
          <p>{state.error}</p>
          <Button variant="ghost" size="sm" onClick={() => void calendarInvitationStore.load(true)}>
            Retry invitations
          </Button>
        </div>
      )}
      {state.loading && !state.loaded && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading event invitations…
        </p>
      )}
      {invitations.map((invitation) => (
        <InvitationCard key={invitation.id} invitation={invitation} />
      ))}
    </section>
  );
}

function InvitationCard({ invitation }: { invitation: ICalendarInvitation }) {
  const displayName = useDisplayName();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const event = invitation.event;
  const open = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!invitation.readAt) await calendarInvitationStore.markRead(invitation.id);
      requestOpenCalendar(event.serverId, event.id);
    } catch (cause) {
      setError(toApiErrorResponse(cause).message || "Could not open this invitation. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="calendar-invitation-card" aria-label={`Invitation to ${event.name}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <button
            type="button"
            className="text-left text-base font-semibold hover:underline break-words"
            onClick={() => void open()}
            disabled={busy}>
            {event.name}
          </button>
          <p className="text-xs text-muted-foreground">
            {displayName(invitation.invitedBy, event.serverId, "A member")} invited you · {invitation.serverName}
          </p>
        </div>
        {!invitation.readAt && (
          <span className="calendar-invitation-new" aria-label="Unread invitation">
            New
          </span>
        )}
      </div>
      <p className="text-sm">
        {event.allDay
          ? `${event.startsAt.slice(0, 10)} · All day`
          : new Date(event.startsAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
      </p>
      {event.description && <p className="line-clamp-2 text-sm text-muted-foreground">{event.description}</p>}
      <CalendarInvitationResponse invitation={invitation} disabled={busy} />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </article>
  );
}
