import type { BrowserWindow, WebContents } from "electron";

// The main window's own behaviour, kept free of Electron's runtime so the tests can drive it with stand-ins.

type FocusableWindow = Pick<BrowserWindow, "isDestroyed" | "isMinimized" | "restore" | "show" | "focus"> & {
  webContents: Pick<WebContents, "focus">;
};

/** Bring the app back from a notification without changing a maximized window's size. */
export function focusWindow(window: FocusableWindow | null) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  window.webContents.focus();
}

// ---- native glass ----

export const OPAQUE_WINDOW_BACKGROUND = "#0a0e1a";

type GlassMaterial = "acrylic" | "vibrancy" | null;
type GlassWindow = Pick<BrowserWindow, "isDestroyed" | "setBackgroundColor" | "setBackgroundMaterial" | "setVibrancy">;

/** Electron's system backdrop needs Windows 11 22H2; older systems stay opaque. */
export function windowGlassMaterial(platform: string, release: string): GlassMaterial {
  if (platform === "darwin") return "vibrancy";
  if (platform !== "win32") return null;
  const [major, , build] = release.split(".").map(Number);
  return major > 10 || (major === 10 && build >= 22621) ? "acrylic" : null;
}

/**
 * The native material supplies the desktop blur. No transparent-window flag is
 * needed, preserving normal resizing, maximizing and mouse interaction.
 * The caller only clears the renderer's background when this returns true.
 */
export function setWindowGlass(window: GlassWindow | null, enabled: boolean, material: GlassMaterial): boolean {
  if (!window || window.isDestroyed()) return false;

  if (enabled && material) {
    try {
      if (material === "acrylic") window.setBackgroundMaterial("acrylic");
      else window.setVibrancy("under-window");
      window.setBackgroundColor("#00000000");
      return true;
    } catch {
      // Restore a readable solid window if the native material is unavailable.
    }
  }

  try {
    if (material === "acrylic") window.setBackgroundMaterial("none");
    else if (material === "vibrancy") window.setVibrancy(null);
  } catch {
    // A failed material call must not stop the opaque fallback being applied.
  }
  window.setBackgroundColor(OPAQUE_WINDOW_BACKGROUND);
  return false;
}
