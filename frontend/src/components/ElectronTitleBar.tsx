import React from "react";
import { Download, Minus, Square, X } from "lucide-react";
import { toast } from "sonner";
import { electronAPI } from "../lib/electron";
import { isAppUpdateShown, useAppUpdate } from "../hooks/useAppUpdate";

const appIcon = `${import.meta.env.BASE_URL}brand/grey/icon-64.png`;

// custom title bar for electron with window controls
export default function ElectronTitleBar({
  title = "Refract.Chat",
}: {
  /** text to display on the title bar (also sent to the native window) */
  title?: string;
}): React.JSX.Element | null {
  React.useEffect(() => {
    if (electronAPI.isElectron() && electronAPI.setWindowTitle) {
      electronAPI.setWindowTitle(title);
    }
  }, [title]);

  // only render in electron
  if (!electronAPI.isElectron()) {
    return null;
  }

  const handleMinimize = () => {
    electronAPI.minimizeWindow();
  };

  const handleMaximize = () => {
    electronAPI.maximizeWindow();
  };

  const handleClose = () => {
    electronAPI.closeWindow();
  };

  return (
    <div
      className="electron-title-bar flex items-center justify-between h-8 bg-background border-b border-border select-none"
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}>
      <div className="flex items-center px-3 space-x-2">
        <img src={appIcon} alt="Refract.Chat" className="w-4 h-4" draggable={false} />
        {/* Title Bar */}
        <span className="text-xs font-medium text-foreground">{title}</span>
      </div>

      <div className="flex h-full" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
        <UpdateReadyButton />
        <button
          onClick={handleMinimize}
          className="h-full px-4 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          aria-label="Minimize">
          <Minus className="w-3 h-3" />
        </button>
        <button
          onClick={handleMaximize}
          className="h-full px-4 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          aria-label="Maximize">
          <Square className="w-3 h-3" />
        </button>
        <button
          onClick={handleClose}
          className="h-full px-4 text-muted-foreground hover:bg-red-600 hover:text-white transition-colors"
          aria-label="Close">
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}

/**
 * once an update has downloaded: says so once, unless the desktop app settings
 * are open (they offer the restart, and the toast can't be clicked under them),
 * and offers the restart that installs it
 */
function UpdateReadyButton(): React.JSX.Element | null {
  const { state, install } = useAppUpdate();
  const readyVersion = state?.status.state === "ready" ? state.status.version : null;
  const announced = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!readyVersion || announced.current === readyVersion) return;
    announced.current = readyVersion;
    if (isAppUpdateShown()) return;
    toast(`Refract.Chat ${readyVersion} is ready`, {
      description: "Restart now to update, or it installs the next time you quit.",
      action: { label: "Restart", onClick: install },
      duration: 15_000,
    });
  }, [readyVersion, install]);

  if (!readyVersion) return null;
  return (
    <button
      onClick={install}
      title={`Restart to update to ${readyVersion}`}
      className="flex items-center gap-1.5 my-1 mr-2 px-2 rounded text-xs font-medium bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 transition-opacity">
      <Download className="w-3 h-3" />
      Restart to update
    </button>
  );
}
