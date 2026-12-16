import { useEffect, useId, useState } from "react";
import { Download, Loader2, RefreshCcw } from "lucide-react";
import { toast } from "sonner";

import { useAppUpdate } from "../../hooks/useAppUpdate";
import { electronAPI, type AppUpdateState, type AppUpdateStatus, type UpdateChannelState } from "../../lib/electron";
import { Label } from "../ui/label";
import { Progress } from "../ui/progress";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group";
import { Switch } from "../ui/switch";
import { InfoHint } from "../ui/info-hint";

/** the channel tagged releases are on (electron/src/main/autoUpdate.ts) */
const STABLE_CHANNEL = "latest";

function describe(status: AppUpdateStatus): string {
  switch (status.state) {
    case "unsupported":
      return "This build doesn't update itself. Install a newer version by hand.";
    case "idle":
      return status.checkedAt
        ? `You're up to date. Last checked ${new Date(status.checkedAt).toLocaleString()}.`
        : "Updates are checked for automatically.";
    case "checking":
      return "Checking for updates…";
    case "downloading":
      return `Downloading ${status.version}…`;
    case "ready":
      return `${status.version} is ready. Restart to install it, or it installs the next time you quit.`;
    case "error":
      return status.version
        ? `Couldn't download or install ${status.version}.`
        : "Couldn't check for updates. Check your connection and try again.";
  }
}

/** the window's close-to-tray switch; the desktop app keeps it, not the account */
function WindowSection() {
  // null until the desktop app has answered, so the switch never shows a guess
  const [closeToTray, setCloseToTray] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void electronAPI.getCloseToTray().then((enabled) => {
      if (active) setCloseToTray(enabled);
    });
    return () => {
      active = false;
    };
  }, []);

  const trayName = electronAPI.getPlatform() === "darwin" ? "menu bar" : "system tray";

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Window</h3>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Close To {trayName === "menu bar" ? "Menu Bar" : "Tray"}</h4>
            <InfoHint>
              Closing the window keeps Refract.Chat running in the {trayName}, so messages and calls still reach you.
              Quit from the {trayName} icon&apos;s menu.
            </InfoHint>
          </div>
        </div>
        <Switch
          checked={closeToTray ?? false}
          disabled={closeToTray === null}
          aria-label="Close to tray"
          onCheckedChange={(checked) => {
            setCloseToTray(checked);
            electronAPI.setCloseToTray(checked);
          }}
        />
      </div>
    </div>
  );
}

/**
 * Stream Deck Control: whether programs on this computer may run the call through the desktop
 * app's local control (electron/src/main/localControl.ts). The desktop app keeps it, not the account,
 * and starts or stops listening at once, so the switch shows what it answers.
 */
function LocalControlSection() {
  // null until the desktop app has answered, so the switch never shows a guess
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void electronAPI.getLocalControl().then((value) => {
      if (active) setEnabled(value);
    });
    // switched from elsewhere, or stopped by the desktop app itself
    const stop = electronAPI.onLocalControl((value) => setEnabled(value));
    return () => {
      active = false;
      stop();
    };
  }, []);

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Other Programs</h3>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Stream Deck Control</h4>
            <InfoHint>
              Lets other programs on this computer, such as a Stream Deck, control your call, play soundboard sounds,
              and see which voice channels and sounds you have, how many notifications are unread, and who is in your
              call, with their profile pictures, and who is talking. Refract.Chat only listens on this computer, never
              on your network.
            </InfoHint>
          </div>
        </div>
        <Switch
          checked={enabled ?? false}
          disabled={enabled === null || saving}
          aria-label="Stream Deck control"
          onCheckedChange={(checked) => {
            setEnabled(checked);
            setSaving(true);
            void electronAPI
              .setLocalControl(checked)
              .then((now) => {
                setEnabled(now);
                if (checked && !now) toast.error("Stream Deck Control couldn't be switched on.");
              })
              .finally(() => setSaving(false));
          }}
        />
      </div>
    </div>
  );
}

/**
 * Linux only: drawing without the GPU compositor, for drivers that paint video
 * as black (NVIDIA under KDE). The app reads it before it starts, so it applies
 * from the next start; the switch shows what is saved, not what is running.
 */
function GraphicsSection() {
  // null until the desktop app has answered, so the switch never shows a guess
  const [disabled, setDisabled] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void electronAPI.getDisableGpuCompositing().then((value) => {
      if (active) setDisabled(value);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Graphics</h3>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Turn Off GPU Compositing</h4>
            <InfoHint>
              Fixes video in calls and screen shares that stays black on some Linux graphics drivers, such as NVIDIA
              under KDE. The window is drawn by the processor, which uses more of it. Restart Refract.Chat for a change
              to take effect.
            </InfoHint>
          </div>
        </div>
        <Switch
          checked={disabled ?? false}
          disabled={disabled === null}
          aria-label="Turn off GPU compositing"
          onCheckedChange={(checked) => {
            setDisabled(checked);
            electronAPI.setDisableGpuCompositing(checked);
          }}
        />
      </div>
    </div>
  );
}

/** starting the app at sign-in; the system keeps it, so it is read back rather than assumed */
function StartupSection() {
  // undefined until the desktop app has answered; null where this build cannot offer it
  const [enabled, setEnabled] = useState<boolean | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void electronAPI.getLaunchAtLogin().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);

  if (enabled === null) return null;

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Startup</h3>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Open On Startup</h4>
            <InfoHint>Start Refract.Chat in the background when you sign in to this computer.</InfoHint>
          </div>
        </div>
        <Switch
          checked={enabled ?? false}
          disabled={enabled === undefined || saving}
          aria-label="Open on startup"
          onCheckedChange={(checked) => {
            setEnabled(checked);
            setSaving(true);
            void electronAPI.setLaunchAtLogin(checked).then((now) => {
              setSaving(false);
              // the system may refuse; show what it actually kept
              if (now === null) setEnabled(!checked);
              else {
                setEnabled(now);
                if (now !== checked) toast.error("Couldn't change whether Refract.Chat opens on startup.");
              }
            });
          }}
        />
      </div>
    </div>
  );
}

/**
 * Build selection: which channel of builds this computer installs. Off, it
 * follows stable releases; on, it lists what the update bucket offers (a build of
 * main, develop or any other branch too), and choosing one checks that channel
 * straight away, so the update above downloads and offers a restart as usual.
 */
function BuildChannels({ update }: { update: AppUpdateState }) {
  // undefined until the desktop app has answered; null where this install can't switch
  const [choice, setChoice] = useState<UpdateChannelState | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const choiceId = useId();

  const load = () => {
    let active = true;
    void electronAPI.getUpdateChannels().then((value) => {
      if (active) setChoice(value);
    });
    return () => {
      active = false;
    };
  };
  useEffect(load, []);

  if (!choice) return null;

  // never chosen: on while the app follows a branch build's own channel
  const enabled = choice.buildSelection ?? choice.channel !== STABLE_CHANNEL;
  const busy = saving || update.status.state === "checking" || update.status.state === "downloading";

  const choose = (buildSelection: boolean, channel: string) => {
    setSaving(true);
    void electronAPI.setUpdateChannel(buildSelection, channel).then((next) => {
      setSaving(false);
      if (next) setChoice(next);
      const wanted = buildSelection ? channel : STABLE_CHANNEL;
      if (!next || next.channel !== wanted) toast.error("Couldn't switch builds. Try again once the update finishes.");
    });
  };

  return (
    <div className="border-t border-foreground/10 pt-3 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="flex items-center">
            <h4 className="text-foreground font-medium">Enable Build Selection</h4>
            <InfoHint>
              Install a build of a branch (main, develop or another in progress) instead of the stable release. Branch
              builds aren&apos;t tested and may break. Turning this off goes back to the stable release.
            </InfoHint>
          </div>
        </div>
        <Switch
          checked={enabled}
          disabled={busy}
          aria-label="Enable build selection"
          onCheckedChange={(checked) => choose(checked, checked ? choice.channel : STABLE_CHANNEL)}
        />
      </div>
      {enabled &&
        (choice.channels ? (
          <RadioGroup
            value={choice.channel}
            disabled={busy}
            aria-label="Build channel"
            onValueChange={(channel) => choose(true, channel)}
            className="gap-2">
            {choice.channels.map((channel) => (
              <Label
                key={channel.id}
                htmlFor={`${choiceId}-${channel.id}`}
                className="flex cursor-pointer items-center gap-3 rounded-md border border-foreground/10 p-3 font-normal has-[[data-state=checked]]:border-[var(--primary)] has-[:disabled]:cursor-not-allowed">
                <RadioGroupItem id={`${choiceId}-${channel.id}`} value={channel.id} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-foreground">
                    {channel.name}
                    {channel.version === update.appVersion && (
                      <span className="ml-2 text-xs font-normal text-foreground/50">installed</span>
                    )}
                  </span>
                  {channel.version && (
                    <span className="block text-xs text-foreground/60 break-words">
                      {channel.version}
                      {channel.publishedAt && ` · ${new Date(channel.publishedAt).toLocaleString()}`}
                    </span>
                  )}
                </span>
              </Label>
            ))}
          </RadioGroup>
        ) : (
          <div className="flex items-center justify-between gap-4">
            <p className="text-foreground/50 text-sm">Couldn&apos;t list the available builds.</p>
            <button
              onClick={() => {
                setChoice(undefined);
                load();
              }}
              className="shrink-0 text-foreground/80 hover:text-foreground bg-foreground/10 hover:bg-foreground/15 px-3 py-2 rounded-md font-medium text-sm transition-colors">
              Try again
            </button>
          </div>
        ))}
    </div>
  );
}

/** the desktop app's version and its update */
function UpdatesSection() {
  const { state, check, install } = useAppUpdate();
  if (!state) return null;
  const { status } = state;
  const busy = status.state === "checking" || status.state === "downloading";

  return (
    <div className="space-y-4">
      <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Updates</h3>
      <div className="bg-foreground/5 p-4 rounded-lg border border-foreground/5 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex-1 min-w-0">
            <h4 className="text-foreground font-medium">
              Version {state.appVersion}
              {state.channel && state.channel !== STABLE_CHANNEL && (
                <span className="capitalize text-foreground/60"> · {state.channel}</span>
              )}
            </h4>
            <p className="text-foreground/50 text-sm">{describe(status)}</p>
            {status.state === "error" && (
              <p className="text-foreground/40 text-xs mt-1 break-words">{status.message}</p>
            )}
          </div>
          {status.state === "ready" ? (
            <button
              onClick={install}
              className="flex items-center gap-2 bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 px-4 py-2 rounded-md font-medium text-sm transition-opacity">
              <Download size={16} />
              Restart to update
            </button>
          ) : (
            status.state !== "unsupported" && (
              <button
                onClick={check}
                disabled={busy}
                className="flex items-center gap-2 text-foreground/80 hover:text-foreground bg-foreground/10 hover:bg-foreground/15 disabled:opacity-50 px-4 py-2 rounded-md font-medium text-sm transition-colors">
                {busy ? <Loader2 size={16} className="animate-spin" /> : <RefreshCcw size={16} />}
                Check for updates
              </button>
            )
          )}
        </div>
        {status.state === "downloading" && <Progress value={status.percent} aria-label="Update download" />}
        {status.state !== "unsupported" && electronAPI.hasUpdateChannels() && <BuildChannels update={state} />}
      </div>
    </div>
  );
}

/**
 * Settings of this computer's desktop app: its window behaviour, and its own
 * version, update and channel of builds. The desktop app keeps them itself, not the account, so
 * they never follow the user to a browser or another computer; the tab is only
 * offered in the desktop app (SettingsDialog). Each section shows only when
 * this desktop build supports it.
 */
export function DesktopAppSettings() {
  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {electronAPI.hasCloseToTray() && <WindowSection />}
      {electronAPI.hasDisableGpuCompositing() && <GraphicsSection />}
      {electronAPI.hasLaunchAtLogin() && <StartupSection />}
      {electronAPI.hasLocalControl() && <LocalControlSection />}
      <UpdatesSection />
    </div>
  );
}
