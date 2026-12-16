import { useState } from "react";
import { Check, HelpCircle, X } from "lucide-react";
import {
  CALENDAR_ATTENDANCE_LABELS,
  CALENDAR_RESPONSE_ACTIONS,
  toApiErrorResponse,
  type CalendarAttendanceStatus,
  type ICalendarInvitation,
} from "@refract-chat/sdk";
import { calendarInvitationStore } from "../../lib/stores/calendarInvitationStore";
import { Button } from "../ui/button";

type Answer = Exclude<CalendarAttendanceStatus, "pending">;

const ANSWERS = [
  { status: "accepted", icon: Check },
  { status: "tentative", icon: HelpCircle },
  { status: "declined", icon: X },
] as const;

/**
 * The three answers to an invitation, with the one given filled in. It can be
 * changed for as long as the invitation stands, from the Inbox or the event's
 * own details. Only someone who accepts is reminded before the event starts.
 */
export function CalendarInvitationResponse({
  invitation,
  disabled = false,
}: {
  invitation: ICalendarInvitation;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const event = invitation.event;
  const respond = async (status: Answer) => {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    try {
      await calendarInvitationStore.respond(invitation.id, status);
    } catch (cause) {
      setError(toApiErrorResponse(cause).message || "Your response could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex flex-wrap gap-2" role="group" aria-label={`Respond to ${event.name}`}>
        {ANSWERS.map(({ status, icon: Icon }) => (
          <Button
            key={status}
            size="sm"
            variant={invitation.status !== status ? "outline" : status === "declined" ? "destructive" : "default"}
            aria-pressed={invitation.status === status}
            disabled={busy || disabled}
            onClick={() => void respond(status)}>
            <Icon size={14} />
            {CALENDAR_RESPONSE_ACTIONS[status]}
          </Button>
        ))}
      </div>
      {invitation.status !== "pending" && (
        <p className="text-xs text-muted-foreground" role="status">
          Your response: {CALENDAR_ATTENDANCE_LABELS[invitation.status]}
        </p>
      )}
      {/* only people who accept are reminded, so say so before they choose */}
      {invitation.status !== "accepted" && invitation.status !== "declined" && !event.allDay && (
        <p className="text-xs text-muted-foreground">You'll be reminded before it starts only if you accept.</p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
