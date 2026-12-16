import { useState } from "react";
import { LogOut, Send, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  PUSH_IDLE_MINUTE_CHOICES,
  api,
  resolvePushPreferences,
  toApiErrorResponse,
  type IPushDevice,
  type IPushIdleMinutes,
  type IPushPreview,
  type IPushServerMessages,
} from "@refract-chat/sdk";

import { usePreferences } from "../../contexts/PreferencesContext";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { InfoHint } from "../ui/info-hint";

const SERVER_MESSAGE_LABELS: Record<IPushServerMessages, string> = {
  mentions: "Only mentions of me",
  all: "Everything my server settings allow",
  none: "Nothing",
};

const PREVIEW_LABELS: Record<IPushPreview, string> = {
  full: "Sender, place and message",
  sender: "Sender and place only",
  none: "Nothing identifying",
};

const idleLabel = (minutes: IPushIdleMinutes) =>
  minutes === 0 ? "Always, even while I'm here" : `After ${minutes} minute${minutes === 1 ? "" : "s"} away`;

const deviceName = (device: IPushDevice) =>
  device.name || (device.platform === "ios" ? "iPhone or iPad" : "Android device");

function ChoiceRow<T extends string | number>(props: {
  title: string;
  detail: string;
  value: T;
  choices: readonly T[];
  label: (value: T) => string;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <div className="flex items-center">
          <h4 className="text-foreground font-medium">{props.title}</h4>
          <InfoHint>{props.detail}</InfoHint>
        </div>
      </div>
      <Select
        disabled={props.disabled}
        value={String(props.value)}
        onValueChange={(value) => {
          const chosen = props.choices.find((choice) => String(choice) === value);
          if (chosen !== undefined) props.onChange(chosen);
        }}>
        <SelectTrigger
          className="w-64 shrink-0 bg-foreground/5 border-foreground/10 text-foreground h-10"
          aria-label={props.title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-popover/95 border-foreground/15 text-foreground">
          {props.choices.map((choice) => (
            <SelectItem
              key={String(choice)}
              value={String(choice)}
              className="focus:bg-foreground/20 focus:text-foreground">
              {props.label(choice)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function SwitchRow(props: {
  title: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <div className="flex items-center">
          <h4 className="text-foreground font-medium">{props.title}</h4>
          <InfoHint>{props.detail}</InfoHint>
        </div>
      </div>
      <Switch
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={props.onChange}
        aria-label={props.title}
      />
    </div>
  );
}

const failure = (error: unknown, fallback: string) => toast.error(toApiErrorResponse(error).message || fallback);

/** One phone: switch its notifications off, test it, or sign it out entirely. */
function DeviceRow({ device, onChanged }: { device: IPushDevice; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      failure(error, fallback);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const test = () =>
    run(async () => {
      const result = await api.notifications.testDevice(device.deviceId);
      if (result.accepted) toast.success(`Test notification sent to ${deviceName(device)}.`);
      else toast.error(`${deviceName(device)} could not be reached${result.failure ? ` (${result.failure})` : ""}.`);
    }, "The test notification could not be sent.");

  return (
    <li className="rounded-lg border border-foreground/10 bg-foreground/5 p-3 space-y-3">
      <div className="flex items-center gap-3">
        <Smartphone size={20} className="shrink-0 text-foreground/60" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-foreground font-medium">
            {deviceName(device)}
            {device.applicationId.endsWith(".dev") && (
              <span className="ml-2 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                Dev build
              </span>
            )}
          </p>
          <p className="text-xs text-foreground/50">
            {device.platform === "ios" ? "iOS" : "Android"} · last opened {new Date(device.updatedAt).toLocaleString()}
          </p>
        </div>
        <Switch
          checked={device.enabled}
          disabled={busy}
          aria-label={`Notifications on ${deviceName(device)}`}
          onCheckedChange={(enabled) =>
            run(() => api.notifications.updateDevice(device.deviceId, { enabled }), "The device could not be changed.")
          }
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !device.enabled}
          onClick={() => void test()}
          className="inline-flex items-center gap-1.5 rounded bg-foreground/10 px-2 py-1 text-xs text-foreground/80 hover:bg-foreground/20 disabled:opacity-50">
          <Send size={12} /> Send test
        </button>
        {confirmingSignOut ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.notifications.signOutDevice(device.deviceId);
                  toast.success(`${deviceName(device)} was signed out.`);
                }, "The device could not be signed out.")
              }
              className="inline-flex items-center gap-1.5 rounded bg-red-400/20 px-2 py-1 text-xs text-red-300 hover:bg-red-400/30 disabled:opacity-50">
              <LogOut size={12} /> Sign it out
            </button>
            <button
              type="button"
              onClick={() => setConfirmingSignOut(false)}
              className="rounded px-2 py-1 text-xs text-foreground/60 hover:bg-foreground/10">
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmingSignOut(true)}
            className="inline-flex items-center gap-1.5 rounded bg-red-400/10 px-2 py-1 text-xs text-red-400 hover:bg-red-400/20 disabled:opacity-50">
            <LogOut size={12} /> Sign out
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(() => api.notifications.unregisterDevice(device.deviceId), "The device could not be removed.")
          }
          className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-foreground/60 hover:bg-foreground/10 disabled:opacity-50">
          <Trash2 size={12} /> Remove
        </button>
      </div>
    </li>
  );
}

/**
 * What reaches the account's phones, and the phones themselves: Settings' Mobile tab.
 *
 * The choices are account preferences, so they apply to every phone and the
 * mobile app shows the same ones. Each phone can also be switched off, tested,
 * or signed out from here, as for one that was lost. The dialog loads the
 * phones (usePushDevices) so it can count them on the tab.
 */
export function PushNotificationSettings({
  devices,
  onChanged,
}: {
  devices: IPushDevice[] | null;
  onChanged: () => void;
}) {
  const { preferences, updatePreferences } = usePreferences();
  const push = resolvePushPreferences(preferences);

  const off = !push.enabled;

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex items-center">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider">Mobile Notifications</h3>
        <InfoHint>
          Notifications are encrypted for each phone. The push relay, Google and Apple carry them without seeing who
          they are from or what they say.
        </InfoHint>
      </div>
      <SwitchRow
        title="Send Notifications To My Phones"
        detail="Push to the Refract app on phones signed in to this account"
        checked={push.enabled}
        onChange={(checked) => updatePreferences({ pushEnabled: checked })}
      />
      <SwitchRow
        title="Direct Messages"
        detail="Messages in direct messages and group chats"
        checked={push.directMessages}
        disabled={off}
        onChange={(checked) => updatePreferences({ pushDirectMessages: checked })}
      />
      <ChoiceRow
        title="Server Messages"
        detail="Muted servers and channels stay quiet either way"
        value={push.serverMessages}
        choices={["mentions", "all", "none"] as const}
        label={(value) => SERVER_MESSAGE_LABELS[value]}
        disabled={off}
        onChange={(value) => updatePreferences({ pushServerMessages: value })}
      />
      <SwitchRow
        title="Incoming Calls"
        detail="Ring your phone when someone calls you in a direct message"
        checked={push.calls}
        disabled={off}
        onChange={(checked) => updatePreferences({ pushCalls: checked })}
      />
      <SwitchRow
        title="Events"
        detail="Invitations to events, and reminders before the ones you accepted start"
        checked={push.events}
        disabled={off}
        onChange={(checked) => updatePreferences({ pushEvents: checked })}
      />
      <ChoiceRow
        title="Desktop Idle Time"
        detail="Send new messages to your phones after this long without activity on your other devices"
        value={push.afterIdleMinutes}
        choices={PUSH_IDLE_MINUTE_CHOICES}
        label={idleLabel}
        disabled={off}
        onChange={(value) => updatePreferences({ pushAfterIdleMinutes: value })}
      />
      <SwitchRow
        title="Ring On All Devices"
        detail="Ring your phones for incoming calls even while you are active on desktop. Do Not Disturb still keeps them quiet."
        checked={push.ringAllDevices}
        disabled={off || !push.calls}
        onChange={(checked) => updatePreferences({ pushRingAllDevices: checked })}
      />
      <ChoiceRow
        title="Lock Screen Preview"
        detail="What a notification shows before the app is opened"
        value={push.preview}
        choices={["full", "sender", "none"] as const}
        label={(value) => PREVIEW_LABELS[value]}
        disabled={off}
        onChange={(value) => updatePreferences({ pushPreview: value })}
      />

      <div className="flex items-center">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider pt-4">Your Phones</h3>
        <InfoHint>
          Switching a phone off keeps it quiet even when it next opens the app. Removing one only clears it until then;
          signing it out ends its session too.
        </InfoHint>
      </div>
      {devices === null ? (
        <p className="text-sm text-foreground/50">Loading…</p>
      ) : devices.length === 0 ? (
        <p className="text-sm text-foreground/60">
          No phones yet. Sign in to the Refract app on your phone and allow notifications.
        </p>
      ) : (
        <ul className="space-y-2">
          {devices.map((device) => (
            <DeviceRow key={device.deviceId} device={device} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}
