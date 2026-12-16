import { useEffect, useState } from "react";
import {
  MAX_SOUND_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
  VOLUME_STEP_PERCENT,
  MIN_CALENDAR_REMINDER_MINUTES,
  MAX_CALENDAR_REMINDER_MINUTES,
  resolveCalendarReminderPreferences,
} from "@refract-chat/sdk";
import { Slider } from "../ui/slider";
import { Switch } from "../ui/switch";
import { usePreferences } from "../../contexts/PreferencesContext";
import { appAudio } from "../../lib/audio";
import { notificationVolumePercent, soundboardVolumePercent } from "../../lib/soundVolume";
import {
  ensureNotificationPermission,
  getNotificationPermission,
  type NotificationPermissionState,
} from "../../lib/notifications";
import { electronAPI } from "../../lib/electron";
import { InfoHint } from "../ui/info-hint";

export function NotificationsSettings() {
  const { preferences, updatePreferences } = usePreferences();

  const [permission, setPermission] = useState<NotificationPermissionState>(() => getNotificationPermission());

  const desktopEnabled = preferences.enableDesktopNotifications ?? true;
  const toastsEnabled = preferences.enableToastNotifications ?? true;
  const badgesEnabled = preferences.enableUnreadBadge ?? true;
  const ringingEnabled = preferences.enableCallRinging ?? true;
  const flashEnabled = preferences.flashOnNotification ?? true;
  const isDesktopApp = electronAPI.hasAttention();
  const savedVolume = notificationVolumePercent(preferences.notificationVolume);
  const savedSoundboardVolume = soundboardVolumePercent(preferences.soundboardVolume);
  const calendarReminders = resolveCalendarReminderPreferences(preferences);
  const [reminderMinutesDraft, setReminderMinutesDraft] = useState(String(calendarReminders.minutes));
  useEffect(() => setReminderMinutesDraft(String(calendarReminders.minutes)), [calendarReminders.minutes]);

  // turning desktop notifications on is the natural moment to ask the browser,
  // rather than prompting on load for something the user may not want
  const handleDesktopToggle = async (enabled: boolean) => {
    updatePreferences({ enableDesktopNotifications: enabled });

    if (!enabled) return;

    setPermission(await ensureNotificationPermission());
  };

  const permissionNotice =
    desktopEnabled && permission === "denied"
      ? "Blocked by the browser. Allow notifications for this site to receive them."
      : desktopEnabled && permission === "unsupported"
        ? "This browser does not support desktop notifications."
        : null;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">General Notifications</h3>
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Enable Desktop Notifications</h4>
              <InfoHint>Notify me through the operating system when the window is in the background</InfoHint>
            </div>
            {permissionNotice && <p className="text-amber-400/80 text-sm mt-1">{permissionNotice}</p>}
          </div>
          <Switch checked={desktopEnabled} onCheckedChange={(checked) => void handleDesktopToggle(checked)} />
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Enable In-App Popups</h4>
              <InfoHint>Show a popup for messages arriving in other channels</InfoHint>
            </div>
          </div>
          <Switch
            checked={toastsEnabled}
            onCheckedChange={(checked) => updatePreferences({ enableToastNotifications: checked })}
          />
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Enable Unread Message Badge</h4>
              <InfoHint>
                {isDesktopApp
                  ? "Show unread counts beside channels and servers, in the window title, and on the taskbar and tray icons"
                  : "Show unread counts beside channels and servers, and in the window title"}
              </InfoHint>
            </div>
          </div>
          <Switch
            checked={badgesEnabled}
            onCheckedChange={(checked) => updatePreferences({ enableUnreadBadge: checked })}
          />
        </div>

        {isDesktopApp && (
          <div className="flex items-center justify-between">
            <div>
              <div className="flex items-center">
                <h4 className="text-foreground font-medium">Flash For Notifications</h4>
                <InfoHint>
                  Flash the taskbar button and tray icon when a message or call arrives while the app is in the
                  background
                </InfoHint>
              </div>
            </div>
            <Switch
              checked={flashEnabled}
              onCheckedChange={(checked) => updatePreferences({ flashOnNotification: checked })}
            />
          </div>
        )}

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Ring On Incoming Calls</h4>
              <InfoHint>Play a ringtone when someone calls you in a direct message</InfoHint>
            </div>
          </div>
          <Switch
            checked={ringingEnabled}
            onCheckedChange={(checked) => updatePreferences({ enableCallRinging: checked })}
          />
        </div>

        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="flex items-center">
                <label htmlFor="calendar-reminders-enabled" className="text-foreground font-medium">
                  Calendar reminders
                </label>
                <InfoHint>Remind me before timed events I created or accepted an invitation to.</InfoHint>
              </div>
            </div>
            <Switch
              id="calendar-reminders-enabled"
              checked={calendarReminders.enabled}
              onCheckedChange={(checked) =>
                updatePreferences({ calendarRemindersEnabled: checked }, { immediate: true })
              }
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="calendar-reminder-minutes" className="text-sm text-foreground/70">
              Remind me
            </label>
            <input
              id="calendar-reminder-minutes"
              type="number"
              min={MIN_CALENDAR_REMINDER_MINUTES}
              max={MAX_CALENDAR_REMINDER_MINUTES}
              step={1}
              value={reminderMinutesDraft}
              disabled={!calendarReminders.enabled}
              onChange={(event) => {
                setReminderMinutesDraft(event.target.value);
                const minutes = Number(event.target.value);
                if (
                  Number.isInteger(minutes) &&
                  minutes >= MIN_CALENDAR_REMINDER_MINUTES &&
                  minutes <= MAX_CALENDAR_REMINDER_MINUTES
                ) {
                  updatePreferences({ calendarReminderMinutes: minutes });
                }
              }}
              onBlur={() => setReminderMinutesDraft(String(calendarReminders.minutes))}
              aria-describedby="calendar-reminder-help"
              className="w-24 rounded-md border border-border bg-background px-3 py-2 text-sm disabled:opacity-50"
            />
            <span className="text-sm text-foreground/70">minutes before the event (up to one week)</span>
            <InfoHint id="calendar-reminder-help" label="About reminder timing" className="ml-0">
              The default is 15 minutes. Snooze reminds you again 5 minutes before the start. All-day events do not send
              reminders. Reminders and invitations stay quiet in Do Not Disturb, for servers and channels you have muted
              or set to Nothing, and for events from people you have muted.
            </InfoHint>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-baseline justify-between">
            <div className="flex items-center">
              <label className="text-foreground font-medium">Notification Volume</label>
              <InfoHint>
                How loud message, call, and voice channel sounds play. Call audio has its own volume under Audio and
                Video.
              </InfoHint>
            </div>
            <output className="text-xs tabular-nums text-foreground/50">{savedVolume}%</output>
          </div>
          <Slider
            value={[savedVolume]}
            onValueChange={([next]) => updatePreferences({ notificationVolume: notificationVolumePercent(next) })}
            showValueTooltip={false}
            formatValue={(value) => `${value}%`}
            onValueCommit={([next]) => {
              // heard at the new level straight away, before the bridge applies it
              appAudio.setVolume(notificationVolumePercent(next) / 100);
              appAudio.play("danger", { interrupt: true });
            }}
            min={MIN_VOLUME_PERCENT}
            max={MAX_SOUND_VOLUME_PERCENT}
            step={VOLUME_STEP_PERCENT}
            aria-label="Notification volume"
            className="w-full"
          />
        </div>

        <div className="space-y-3">
          <div className="flex items-baseline justify-between">
            <div className="flex items-center">
              <label className="text-foreground font-medium">Soundboard Volume</label>
              <InfoHint>How loud soundboard sounds play in voice calls, other people&apos;s and your own.</InfoHint>
            </div>
            <output className="text-xs tabular-nums text-foreground/50">{savedSoundboardVolume}%</output>
          </div>
          <Slider
            value={[savedSoundboardVolume]}
            onValueChange={([next]) => updatePreferences({ soundboardVolume: soundboardVolumePercent(next) })}
            showValueTooltip={false}
            formatValue={(value) => `${value}%`}
            min={MIN_VOLUME_PERCENT}
            max={MAX_SOUND_VOLUME_PERCENT}
            step={VOLUME_STEP_PERCENT}
            aria-label="Soundboard volume"
            className="w-full"
          />
        </div>
      </div>
    </div>
  );
}
