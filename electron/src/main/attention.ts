/**
 * Badges and flashing for the taskbar, dock and tray: what the page may ask
 * for, and the pictures drawn for it.
 *
 * The page sends only two numbers; every picture is drawn here, so no image
 * data crosses from the page. Pixels are premultiplied BGRA, the layout
 * nativeImage.createFromBitmap and toBitmap use. Electron's own objects are
 * passed in (AttentionHost), so the tests can load this file.
 */
import type { App, BrowserWindow, NativeImage, Screen, Tray } from "electron";

export type BadgeCounts = { unread: number; mentions: number };

export const NO_BADGE: BadgeCounts = { unread: 0, mentions: 0 };

// far past anything shown ("9+"), and small enough that nothing overflows
const MAX_COUNT = 1_000_000;

const count = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? Math.min(value, MAX_COUNT) : null;

/** the counts the page sent, or null for anything else */
export function parseBadgeCounts(value: unknown): BadgeCounts | null {
  if (!value || typeof value !== "object") return null;
  const unread = count((value as Record<string, unknown>).unread);
  const mentions = count((value as Record<string, unknown>).mentions);
  if (unread === null || mentions === null) return null;
  // a mention is an unread message, whatever order the page's totals settled in
  return { unread: Math.max(unread, mentions), mentions };
}

/**
 * What the badge says: the number of mentions, "" for a plain dot when there
 * are only unread messages, or null for no badge. Mentions are what need the
 * user, so only they are counted; busy channels would keep any other count
 * permanently high.
 */
export function badgeLabel(counts: BadgeCounts): string | null {
  if (counts.mentions > 0) return counts.mentions > 9 ? "9+" : String(counts.mentions);
  return counts.unread > 0 ? "" : null;
}

/** read out by screen readers for the taskbar overlay, and shown as the tray's tooltip */
export function badgeDescription(counts: BadgeCounts): string {
  const parts = [
    counts.mentions > 0 ? `${counts.mentions} ${counts.mentions === 1 ? "mention" : "mentions"}` : "",
    counts.unread > 0 ? `${counts.unread} unread` : "",
  ].filter(Boolean);
  return parts.length > 0 ? `Refract.Chat - ${parts.join(", ")}` : "Refract.Chat";
}

// ---- drawing ----

// the attention red, drawn opaque; white figures on it clear 4.5:1
const RED = { r: 0xd0, g: 0x3b, b: 0x3b };

type Point = [number, number];
type Glyph = { advance: number; strokes: Point[][] };

/** points along an ellipse, from one angle to another in degrees (0 is right, 90 is down) */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number, steps = 14): Point[] {
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = ((from + ((to - from) * index) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)] as Point;
  });
}

/**
 * The figures as strokes in a box 1 high, so they stay smooth at every size a
 * taskbar asks for. Only what a badge can say: 1 to 9, and "9+".
 */
const DIGIT = 0.56;
const SIX: Point[][] = [arc(0.28, 0.66, 0.24, 0.26, 0, 360, 20), arc(0.3, 0.55, 0.26, 0.47, 300, 170)];
const GLYPHS: Record<string, Glyph> = {
  "0": { advance: DIGIT, strokes: [arc(0.28, 0.5, 0.24, 0.42, 0, 360, 24)] },
  "1": {
    advance: DIGIT,
    strokes: [
      [
        [0.12, 0.24],
        [0.32, 0.08],
        [0.32, 0.92],
      ],
    ],
  },
  "2": { advance: DIGIT, strokes: [[...arc(0.28, 0.3, 0.23, 0.22, 190, 400), [0.05, 0.92], [0.53, 0.92]]] },
  "3": { advance: DIGIT, strokes: [arc(0.27, 0.28, 0.22, 0.2, 200, 450), arc(0.27, 0.7, 0.24, 0.22, 270, 520)] },
  "4": {
    advance: DIGIT,
    strokes: [
      [
        [0.4, 0.92],
        [0.4, 0.08],
        [0.04, 0.66],
        [0.54, 0.66],
      ],
    ],
  },
  "5": {
    advance: DIGIT,
    strokes: [[[0.5, 0.08], [0.13, 0.08], [0.1, 0.47], ...arc(0.27, 0.66, 0.25, 0.26, 235, 515)]],
  },
  "6": { advance: DIGIT, strokes: SIX },
  "7": {
    advance: DIGIT,
    strokes: [
      [
        [0.04, 0.08],
        [0.53, 0.08],
        [0.2, 0.92],
      ],
    ],
  },
  "8": { advance: DIGIT, strokes: [arc(0.28, 0.28, 0.2, 0.2, 0, 360, 20), arc(0.28, 0.7, 0.24, 0.22, 0, 360, 20)] },
  // a six turned upside down
  "9": { advance: DIGIT, strokes: SIX.map((stroke) => stroke.map(([x, y]) => [DIGIT - x, 1 - y] as Point)) },
  "+": {
    advance: 0.46,
    strokes: [
      [
        [0.05, 0.5],
        [0.41, 0.5],
      ],
      [
        [0.23, 0.32],
        [0.23, 0.68],
      ],
    ],
  },
};
const LETTER_GAP = 0.1;

function distanceToSegment(px: number, py: number, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** coverage of a pixel by an edge `distance` inside it: 1 well inside, 0 well outside, smooth across */
const edge = (inside: number) => clamp01(inside + 0.5);

/** lay a colour over one premultiplied BGRA pixel at the given coverage */
function paint(pixels: Buffer, index: number, color: { r: number; g: number; b: number }, alpha: number) {
  if (alpha <= 0) return;
  const keep = 1 - alpha;
  pixels[index] = Math.round(color.b * alpha + pixels[index] * keep);
  pixels[index + 1] = Math.round(color.g * alpha + pixels[index + 1] * keep);
  pixels[index + 2] = Math.round(color.r * alpha + pixels[index + 2] * keep);
  pixels[index + 3] = Math.round(255 * alpha + pixels[index + 3] * keep);
}

/** strokes of the label, placed in pixels, and how thick they are drawn */
function layoutLabel(label: string, size: number, centerX: number, centerY: number) {
  const glyphs = [...label].map((character) => GLYPHS[character]).filter(Boolean);
  const width = glyphs.reduce((total, glyph) => total + glyph.advance, 0) + LETTER_GAP * (glyphs.length - 1);
  // figures a little over half the circle, narrowed to fit when there are two
  const scale = Math.min(size * 0.56, (size * 0.66) / Math.max(width, DIGIT));
  const halfStroke = Math.max(0.7, scale * 0.09);

  let x = centerX - (width * scale) / 2;
  const top = centerY - scale / 2;
  const segments: [Point, Point][] = [];
  for (const glyph of glyphs) {
    for (const stroke of glyph.strokes) {
      const points = stroke.map(([gx, gy]) => [x + gx * scale, top + gy * scale] as Point);
      for (let index = 1; index < points.length; index++) segments.push([points[index - 1], points[index]]);
    }
    x += (glyph.advance + LETTER_GAP) * scale;
  }
  return { segments, halfStroke };
}

/**
 * The taskbar overlay, `size` pixels square: a red circle with white figures,
 * or with no label a smaller dot. Windows puts it over the icon's corner.
 */
export function drawBadge(label: string, size: number): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const center = size / 2;
  const radius = label === "" ? size * 0.3 : size / 2;
  const { segments, halfStroke } = layoutLabel(label, size, center, center);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const index = (y * size + x) * 4;
      paint(pixels, index, RED, edge(radius - Math.hypot(px - center, py - center)));
      if (segments.length === 0) continue;
      const distance = Math.min(...segments.map(([a, b]) => distanceToSegment(px, py, a, b)));
      paint(pixels, index, { r: 255, g: 255, b: 255 }, edge(halfStroke - distance));
    }
  }
  return pixels;
}

/**
 * The tray icon with a dot in its lower right corner: larger for mentions,
 * smaller for other unread messages. A tray is too small for figures, so its
 * tooltip gives the counts. The icon is cleared in a ring around the dot, so
 * the dot stands apart from whatever the icon has there.
 */
export function drawTrayBadge(icon: Buffer, size: number, counts: BadgeCounts): Buffer {
  const pixels = Buffer.from(icon);
  const label = badgeLabel(counts);
  if (label === null) return pixels;

  const radius = size * (counts.mentions > 0 ? 0.24 : 0.18);
  const gap = Math.max(1, size * 0.07);
  const center = size - radius - size * 0.02;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x + 0.5 - center, y + 0.5 - center);
      const index = (y * size + x) * 4;
      // premultiplied, so fading every channel together fades the pixel
      const cleared = edge(radius + gap - distance);
      for (let channel = 0; channel < 4; channel++) pixels[index + channel] *= 1 - cleared;
      paint(pixels, index, RED, edge(radius - distance));
    }
  }
  return pixels;
}

// ---- flashing the tray ----

// Windows flashes a taskbar button a set number of times, then leaves it lit
// until the window is looked at; the tray does the same
export const TRAY_BLINKS = 7;
const TRAY_BLINK_MS = 500;

type Timers = {
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: any) => void;
};

/**
 * Hides and shows the tray icon a few times, ending shown. Starting again
 * while blinking starts the count over rather than stacking another.
 */
export class TrayBlinker {
  private handle: unknown = null;
  private remaining = 0;

  constructor(
    private readonly show: (visible: boolean) => void,
    private readonly timers: Timers = globalThis,
  ) {}

  get blinking() {
    return this.handle !== null;
  }

  start(blinks = TRAY_BLINKS) {
    this.stopTimer();
    // each blink is a hide and a show
    this.remaining = blinks * 2;
    this.handle = this.timers.setInterval(() => {
      this.remaining -= 1;
      this.show(this.remaining % 2 === 0);
      if (this.remaining <= 0) this.stopTimer();
    }, TRAY_BLINK_MS);
  }

  /** stop now, leaving the icon shown */
  stop() {
    const wasBlinking = this.blinking;
    this.stopTimer();
    if (wasBlinking) this.show(true);
  }

  private stopTimer() {
    if (this.handle !== null) this.timers.clearInterval(this.handle);
    this.handle = null;
    this.remaining = 0;
  }
}

// ---- the badges and flashing themselves ----

// the size Windows draws a taskbar overlay and a tray icon at 100% scaling
const SMALL_ICON = 16;

/**
 * Keeps the taskbar or dock badge and the tray icon in step with the unread
 * counts the page sends, and draws attention to the app when the page asks.
 *
 * Windows shows a badge over the taskbar button and flashes it; macOS badges
 * and bounces the dock icon; Linux counts in launchers that support it (Unity)
 * and marks the window urgent. Every platform gets the tray dot and blinking.
 */
type AttentionElectron = {
  app: Pick<App, "dock" | "setBadgeCount">;
  nativeImage: Pick<typeof Electron.nativeImage, "createFromBitmap" | "createFromPath">;
  screen: Pick<Screen, "getDisplayMatching" | "getPrimaryDisplay">;
};

export class AttentionHost {
  private counts: BadgeCounts = NO_BADGE;
  private baseIcon: NativeImage | null | undefined;
  private readonly iconBitmaps = new Map<number, Buffer>();
  private readonly blinker = new TrayBlinker((visible) => this.renderTray(visible));

  constructor(
    private readonly electron: AttentionElectron,
    private readonly getWindow: () => BrowserWindow | null,
    private readonly getTray: () => Tray | null,
    private readonly iconPath: string | undefined,
  ) {}

  /** new counts from the page; anything malformed is ignored */
  setCounts(value: unknown) {
    const counts = parseBadgeCounts(value);
    if (!counts || (counts.unread === this.counts.unread && counts.mentions === this.counts.mentions)) return;
    this.counts = counts;
    this.render();
  }

  /** forget the counts, as when the page reloads and has yet to send its own */
  clear() {
    this.blinker.stop();
    this.setCounts(NO_BADGE);
  }

  /**
   * Flash the taskbar button (dock icon on macOS) and blink the tray icon,
   * unless the window is already in front of the user. Windows keeps the
   * button lit until the window is focused.
   */
  flash() {
    const window = this.getWindow();
    if (!window || window.isDestroyed() || window.isFocused()) return;
    window.flashFrame(true);
    if (this.getTray()) this.blinker.start();
  }

  /** the window was looked at: nothing left to flash for */
  focused() {
    const window = this.getWindow();
    if (window && !window.isDestroyed()) window.flashFrame(false);
    this.blinker.stop();
  }

  /** draw everything again, as after the tray is made or the display changes */
  render() {
    this.renderWindow();
    this.renderDock();
    this.renderTray(true);
  }

  private renderWindow() {
    const window = this.getWindow();
    if (process.platform !== "win32" || !window || window.isDestroyed()) return;

    const label = badgeLabel(this.counts);
    if (label === null) {
      window.setOverlayIcon(null, "");
      return;
    }
    // drawn at the display's own pixel size, so it is sharp at any scaling
    const size = Math.round(SMALL_ICON * this.electron.screen.getDisplayMatching(window.getBounds()).scaleFactor);
    const overlay = this.electron.nativeImage.createFromBitmap(drawBadge(label, size), { width: size, height: size });
    window.setOverlayIcon(overlay, badgeDescription(this.counts));
  }

  private renderDock() {
    const label = badgeLabel(this.counts);
    if (process.platform === "darwin") {
      // the dock draws its own badge; a dot says there is something unread
      this.electron.app.dock?.setBadge(label === null ? "" : label || "•");
    } else if (process.platform === "linux") {
      this.electron.app.setBadgeCount(this.counts.mentions);
    }
  }

  private renderTray(visible: boolean) {
    const tray = this.getTray();
    if (!tray || tray.isDestroyed()) return;
    tray.setToolTip(badgeDescription(this.counts));

    const size = Math.round(SMALL_ICON * this.electron.screen.getPrimaryDisplay().scaleFactor);
    const icon = this.iconBitmap(size);
    if (!icon) return;
    const pixels = visible ? drawTrayBadge(icon, size, this.counts) : Buffer.alloc(icon.length);
    tray.setImage(this.electron.nativeImage.createFromBitmap(pixels, { width: size, height: size }));
  }

  /** the app icon at a tray size, as premultiplied pixels; kept, since blinking redraws often */
  private iconBitmap(size: number): Buffer | null {
    if (this.baseIcon === undefined) {
      const image = this.iconPath ? this.electron.nativeImage.createFromPath(this.iconPath) : null;
      this.baseIcon = image && !image.isEmpty() ? image : null;
    }
    if (!this.baseIcon) return null;

    let bitmap = this.iconBitmaps.get(size);
    if (!bitmap) {
      bitmap = this.baseIcon.resize({ width: size, height: size, quality: "best" }).toBitmap();
      if (bitmap.length !== size * size * 4) return null;
      this.iconBitmaps.set(size, bitmap);
    }
    return bitmap;
  }
}
