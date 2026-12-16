import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import path from "path";
import type { App } from "electron";

/** passed to the app when the system starts it at sign-in, so it can start in the background */
export const AUTOSTART_ARG = "--autostart";

type LoginItemApp = Pick<App, "getLoginItemSettings" | "setLoginItemSettings">;

export type LaunchAtLoginOptions = {
  platform: NodeJS.Platform;
  /** a development run would register the bare Electron binary, so it is never offered there */
  packaged: boolean;
  app: LoginItemApp;
  /** what the system should start: see launchAtLoginExecutable */
  executable: string;
  /** Linux only: the XDG autostart entry, see linuxAutostartFile */
  autostartFile: string;
};

/**
 * The file the system should start at sign-in. A portable Windows build and an
 * AppImage run from a temporary copy unpacked on each start, so the system is
 * pointed at the file the user actually has instead.
 */
export function launchAtLoginExecutable(execPath: string, env: NodeJS.ProcessEnv): string {
  return env.PORTABLE_EXECUTABLE_FILE || env.APPIMAGE || execPath;
}

export function linuxAutostartFile(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "autostart", "refract-chat.desktop");
}

/**
 * One argument of a desktop entry's Exec line: quoted as the Desktop Entry spec
 * asks, then escaped once more as any value of the file is, with % doubled so it
 * is not read as a field code. null for a path no Exec line can hold.
 */
export function desktopExecArgument(arg: string): string | null {
  if (/[\r\n\0]/.test(arg)) return null;
  const quoted = '"' + arg.replace(/[`"$\\]/g, (char) => "\\" + char) + '"';
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

export function linuxAutostartEntry(executable: string): string | null {
  const exec = desktopExecArgument(executable);
  if (!exec) return null;
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Refract.Chat",
    "Comment=Start Refract.Chat when you sign in",
    `Exec=${exec} ${AUTOSTART_ARG}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

/** an entry left in place but switched off (by a desktop's startup settings) does not start the app */
export function linuxAutostartEnabled(text: string | null): boolean {
  if (text === null) return false;
  return !/^Hidden\s*=\s*true\s*$/im.test(text) && !/^X-GNOME-Autostart-enabled\s*=\s*false\s*$/im.test(text);
}

/**
 * Starting the app when the user signs in. The system keeps this, not the
 * desktop settings file: Windows and macOS through their login items (so
 * turning it off in Task Manager or System Settings shows here too), Linux
 * through an XDG autostart entry, which Electron does not manage.
 */
export class LaunchAtLogin {
  constructor(private readonly options: LaunchAtLoginOptions) {}

  get supported(): boolean {
    const { platform, packaged } = this.options;
    return packaged && (platform === "win32" || platform === "darwin" || platform === "linux");
  }

  /** null where it cannot be offered */
  get enabled(): boolean | null {
    if (!this.supported) return null;
    const { platform, app, executable, autostartFile } = this.options;
    try {
      if (platform === "linux") return linuxAutostartEnabled(readText(autostartFile));
      if (platform === "win32") {
        // the same path and arguments it was registered with, or Windows reports another entry
        const settings = app.getLoginItemSettings({ path: executable, args: [AUTOSTART_ARG] });
        // false once it is switched off in Task Manager's startup apps
        return settings.executableWillLaunchAtLogin;
      }
      return app.getLoginItemSettings().openAtLogin;
    } catch (error) {
      console.warn("[startup] could not read whether the app starts at sign-in", error);
      return false;
    }
  }

  /** answers the setting as it now stands, which is unchanged if the system refused */
  setEnabled(enabled: boolean): boolean | null {
    if (!this.supported) return null;
    const { platform, app, executable, autostartFile } = this.options;
    try {
      if (platform === "linux") {
        const entry = enabled ? linuxAutostartEntry(executable) : null;
        // a path no entry can hold leaves things as they are rather than removing one
        if (!enabled || entry) writeLinuxAutostart(autostartFile, entry);
      } else if (platform === "win32") {
        // enabled also switches it back on where Task Manager had switched it off
        app.setLoginItemSettings({ openAtLogin: enabled, enabled, path: executable, args: [AUTOSTART_ARG] });
      } else app.setLoginItemSettings({ openAtLogin: enabled });
    } catch (error) {
      console.warn("[startup] could not change whether the app starts at sign-in", error);
    }
    return this.enabled;
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** null removes the entry */
function writeLinuxAutostart(file: string, entry: string | null) {
  if (entry === null) {
    try {
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  // written whole then renamed over the old one, so the desktop never reads half an entry
  writeFileSync(`${file}.tmp`, entry);
  renameSync(`${file}.tmp`, file);
}

// ---- the launcher install-linux.sh made ----

// scripts/install-linux.sh points the launcher at icon.png beside the AppImage. The auto-updater only
// replaces the AppImage, so on each start the running build copies its own icon over that file: an
// update that changes the icon then reaches the launcher too. Copies run from anywhere else (no
// icon.png beside them) are left alone.
export function refreshLauncherIcon(appImage: string | undefined, bundledIcon: string) {
  if (process.platform !== "linux" || !appImage) return;
  const launcherIcon = path.join(path.dirname(appImage), "icon.png");
  try {
    if (!existsSync(launcherIcon)) return;
    const icon = readFileSync(bundledIcon);
    if (icon.equals(readFileSync(launcherIcon))) return;
    // write beside it and rename, so the launcher never reads a half-written file
    writeFileSync(`${launcherIcon}.part`, icon);
    renameSync(`${launcherIcon}.part`, launcherIcon);
  } catch (error) {
    console.warn("Could not refresh the launcher icon:", error);
  }
}
