import type { BrowserWindow, BrowserWindowConstructorOptions, MenuItemConstructorOptions } from "electron";

/**
 * Pop-out windows: a call's camera, screen share or activity in a small
 * window of its own, outside the app's, which can be kept above every other
 * window. The page opens it blank and draws into it itself (it is the page's
 * own document, as a browser's popup is), so nothing but a window is made here.
 *
 * Only a window the page asked for is let open: just before opening it, the
 * page tells the main process the name it will give it, a random one, over its
 * own IPC, which only the app's page may use. An activity's frame may open
 * popups too, and those still go to the browser. The same name is how the page
 * asks for its window to be minimized or maximized, from the title bar it draws.
 *
 * Kept free of Electron's runtime so the tests can drive it with stand-ins.
 */

/** "refract-popout-" and a random part the page chose: lowercase letters and digits */
const POP_OUT_NAME = /^refract-popout-[a-z0-9]{16,32}$/;

export const isPopOutName = (name: unknown): name is string => typeof name === "string" && POP_OUT_NAME.test(name);

/** how long a name the page asked for waits for its window */
export const POP_OUT_ALLOWANCE_MS = 5_000;
/** names waiting at once; the page opens one window per click */
const MAX_WAITING = 8;

/** The names the page has said it is about to open a pop-out under, each good for one window, briefly. */
export class PopOutAllowance {
  private waiting = new Map<string, number>();

  /** whether the name was taken: well formed, and not one too many waiting */
  allow(name: unknown, now = Date.now()): boolean {
    if (!isPopOutName(name)) return false;
    for (const [waiting, until] of this.waiting) if (until < now) this.waiting.delete(waiting);
    if (!this.waiting.has(name) && this.waiting.size >= MAX_WAITING) return false;
    this.waiting.set(name, now + POP_OUT_ALLOWANCE_MS);
    return true;
  }

  /** whether a window of this name was asked for just now; asking again needs another allowance */
  take(name: string, now = Date.now()): boolean {
    const until = this.waiting.get(name);
    this.waiting.delete(name);
    return until !== undefined && until >= now;
  }
}

/** whether a window.open from the page is a pop-out it asked for: blank, under a name it was allowed */
export function isAllowedPopOut(
  request: { url: string; frameName: string },
  allowance: PopOutAllowance,
  now = Date.now(),
): boolean {
  // the allowance is used up by any window of that name, even one refused for its address
  const allowed = isPopOutName(request.frameName) && allowance.take(request.frameName, now);
  return allowed && request.url === "about:blank";
}

/**
 * The window a pop-out gets, over what the page asked for (its size and place).
 * Its own window on the taskbar, not a child of the app's, so it stays up when
 * the app's is minimized or hidden in the tray.
 *
 * Without the system's frame, as the app's own window is: the page draws the
 * title bar into it (PopOutHost), so it looks the same on every system.
 */
export function popOutWindowOptions(icon: string, devTools: boolean): BrowserWindowConstructorOptions {
  return {
    frame: false,
    titleBarStyle: "hidden",
    // the size asked for is the window's: the title bar the page draws, and the picture under it
    useContentSize: true,
    minWidth: 200,
    minHeight: 120,
    autoHideMenuBar: true,
    backgroundColor: "#000000",
    icon,
    webPreferences: { devTools },
  };
}

/** what the title bar the page draws in a pop-out may ask of its window; closing it is the page's own to do */
const POP_OUT_ACTIONS = ["minimize", "maximize"] as const;
export type PopOutAction = (typeof POP_OUT_ACTIONS)[number];

export const isPopOutAction = (action: unknown): action is PopOutAction =>
  POP_OUT_ACTIONS.includes(action as PopOutAction);

type ControlledWindow = Pick<BrowserWindow, "isDestroyed" | "minimize" | "isMaximized" | "maximize" | "unmaximize">;

/** Minimize a pop-out, or maximize it and put it back, as its title bar's buttons ask. */
export function controlPopOut(window: ControlledWindow, action: PopOutAction) {
  if (window.isDestroyed()) return;
  if (action === "minimize") window.minimize();
  else if (window.isMaximized()) window.unmaximize();
  else window.maximize();
}

type TopWindow = Pick<BrowserWindow, "isDestroyed" | "setAlwaysOnTop" | "setVisibleOnAllWorkspaces">;

/**
 * Keep the window above every other, or let it go back among them. The
 * screen-saver level is above a full-screen app's window on macOS, where a
 * full-screen app also has a Space of its own that the window has to be
 * visible in; elsewhere any level is simply topmost.
 */
export function setStayOnTop(window: TopWindow, on: boolean, platform: string = process.platform) {
  if (window.isDestroyed()) return;
  window.setAlwaysOnTop(on, "screen-saver");
  if (platform === "darwin") window.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: true });
}

interface EditFlags {
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
}

/**
 * A pop-out's right-click menu: keeping it on top, and closing it, which puts
 * what it shows back in the app. A text field in it (an activity's) gets the
 * usual editing too.
 */
export function popOutMenu({
  onTop,
  setOnTop,
  close,
  edit = null,
}: {
  onTop: boolean;
  setOnTop: (on: boolean) => void;
  close: () => void;
  edit?: EditFlags | null;
}): MenuItemConstructorOptions[] {
  const editing: MenuItemConstructorOptions[] = edit
    ? [
        { role: "cut", enabled: edit.canCut },
        { role: "copy", enabled: edit.canCopy },
        { role: "paste", enabled: edit.canPaste },
        { role: "selectAll", enabled: edit.canSelectAll },
        { type: "separator" },
      ]
    : [];
  return [
    ...editing,
    { label: "Stay on Top", type: "checkbox", checked: onTop, click: () => setOnTop(!onTop) },
    { type: "separator" },
    { label: "Close", click: close },
  ];
}

/** whether a frame in a pop-out may go to an address: the window itself stays blank, its frames go where the app's do */
export function popOutMayNavigate(isMainFrame: boolean, url: string, frameMayLoad: (url: string) => boolean): boolean {
  return isMainFrame ? url === "about:blank" : frameMayLoad(url);
}
