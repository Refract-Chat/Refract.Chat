import { Bell, BellOff, BellRing } from "lucide-react";
import { toast } from "sonner";
import { isApiErrorResponse, NotificationLevel } from "@refract-chat/sdk";

import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./ui/context-menu";

export const MUTE_DURATIONS: readonly { label: string; seconds: number | null }[] = [
  { label: "For 15 minutes", seconds: 15 * 60 },
  { label: "For 1 hour", seconds: 60 * 60 },
  { label: "For 8 hours", seconds: 8 * 60 * 60 },
  { label: "For 24 hours", seconds: 24 * 60 * 60 },
  { label: "Until I turn it back on", seconds: null },
];

export const LEVEL_LABELS: Record<NotificationLevel, string> = {
  all: "All messages",
  mentions: "Only @mentions",
  nothing: "Nothing",
};

/** "Muted until 4:30 PM", "Muted until Fri 9:00 AM", or just "Muted" */
export function describeMute(mutedUntil: string | null): string {
  if (!mutedUntil) return "Muted";
  const until = new Date(mutedUntil);
  const sameDay = until.toDateString() === new Date().toDateString();
  const time = until.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return sameDay
    ? `Muted until ${time}`
    : `Muted until ${until.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

/** run a settings change, and say so if it fails; the menu has already closed */
export const saveSetting = (change: Promise<void>, fallback = "Couldn't change the notification settings.") =>
  change.catch((error) => toast.error(isApiErrorResponse(error) && error.message ? error.message : fallback));

interface MuteMenuItemsProps {
  /** "server" or "channel", as in "Mute server" */
  noun: string;
  muted: boolean;
  mutedUntil: string | null;
  onMute: (seconds: number | null) => void;
  onUnmute: () => void;
  /** muted through something else - a channel in a muted server - so unmuting it here would do nothing */
  mutedBy?: string;
}

/** "Mute ▸ for how long", or "Unmute" with when the mute would have ended */
export function MuteMenuItems({ noun, muted, mutedUntil, onMute, onUnmute, mutedBy }: MuteMenuItemsProps) {
  if (muted) {
    return (
      <ContextMenuItem onClick={onUnmute} className="cursor-pointer">
        <Bell size={16} />
        <span className="flex min-w-0 flex-col">
          <span>Unmute {noun}</span>
          <span className="text-[11px] text-muted-foreground">{mutedBy ?? describeMute(mutedUntil)}</span>
        </span>
      </ContextMenuItem>
    );
  }

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <BellOff size={16} />
        <span className="flex min-w-0 flex-col">
          <span>Mute {noun}</span>
          {mutedBy ? <span className="text-[11px] text-muted-foreground">{mutedBy}</span> : null}
        </span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-52">
        {MUTE_DURATIONS.map((option) => (
          <ContextMenuItem key={option.label} onClick={() => onMute(option.seconds)} className="cursor-pointer">
            {option.label}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

interface LevelSubmenuProps {
  /** null is "use the server's", offered when `serverLevel` is given */
  value: NotificationLevel | null;
  onChange: (level: NotificationLevel | null) => void;
  /** a channel's menu: the server's level, which null follows */
  serverLevel?: NotificationLevel;
  /** a server's menu: which mentions count */
  suppression?: {
    suppressEveryone: boolean;
    suppressRoles: boolean;
    onChange: (changes: { suppressEveryone?: boolean; suppressRoles?: boolean }) => void;
  };
}

const INHERIT = "inherit";

/** what notifies: every message, mentions, or nothing - and for a server, which mentions count */
export function NotificationLevelSubmenu({ value, onChange, serverLevel, suppression }: LevelSubmenuProps) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="cursor-pointer">
        <BellRing size={16} />
        Notification settings
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-64">
        <ContextMenuLabel className="text-xs text-muted-foreground">Notify me about</ContextMenuLabel>
        {serverLevel && (
          <ContextMenuLabel className="text-xs text-muted-foreground whitespace-normal">
            Server mute and notification restrictions always take precedence.
          </ContextMenuLabel>
        )}
        <ContextMenuRadioGroup
          value={value ?? INHERIT}
          onValueChange={(next) => onChange(next === INHERIT ? null : (next as NotificationLevel))}>
          {serverLevel ? (
            <ContextMenuRadioItem value={INHERIT} className="cursor-pointer">
              <span className="flex min-w-0 flex-col">
                <span>Use server default</span>
                <span className="text-[11px] text-muted-foreground">{LEVEL_LABELS[serverLevel]}</span>
              </span>
            </ContextMenuRadioItem>
          ) : null}
          {(Object.keys(LEVEL_LABELS) as NotificationLevel[]).map((level) => (
            <ContextMenuRadioItem key={level} value={level} className="cursor-pointer">
              {LEVEL_LABELS[level]}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>

        {suppression ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuCheckboxItem
              checked={suppression.suppressEveryone}
              onCheckedChange={(checked) => suppression.onChange({ suppressEveryone: checked === true })}
              className="cursor-pointer">
              Mute @everyone and @channel
            </ContextMenuCheckboxItem>
            <ContextMenuCheckboxItem
              checked={suppression.suppressRoles}
              onCheckedChange={(checked) => suppression.onChange({ suppressRoles: checked === true })}
              className="cursor-pointer">
              Mute all role @mentions
            </ContextMenuCheckboxItem>
          </>
        ) : null}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}
