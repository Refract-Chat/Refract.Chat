/**
 * Pop-out windows (desktop app): a call's camera, screen share or activity in
 * a small window of its own, outside the app's, that can be kept above every
 * other window from its right-click menu (electron/src/main/popOut.ts).
 *
 * The page opens the window blank, copies its styles in, and React draws into
 * it with a portal, so what it shows is what the app already has: a stream is
 * the same track, received once, and the app's own controls still apply to it.
 * Closing the window puts it back in the app.
 *
 * The window comes without the system's title bar, as the app's own does, and
 * the page draws one across its top (PopOutHost), so it looks the same on
 * Windows, macOS and Linux.
 *
 * Held outside React, as the stage that pops something out unmounts while the
 * window stays. The methods are bound, for useSyncExternalStore.
 */

export type PopOutTarget =
  | { kind: "screen"; channelId: number; identity: string; trackSid: string }
  | { kind: "camera"; channelId: number; identity: string }
  | { kind: "activity"; channelId: number; sessionId: string };

/** one window per stream, camera or activity: popping it out again brings that window forward */
export function popOutKey(target: PopOutTarget): string {
  switch (target.kind) {
    case "screen":
      return `screen:${target.channelId}:${target.trackSid}`;
    case "camera":
      return `camera:${target.channelId}:${target.identity}`;
    case "activity":
      return `activity:${target.channelId}:${target.sessionId}`;
  }
}

export interface PopOut {
  key: string;
  target: PopOutTarget;
  window: Window;
  /** the name it was opened under, which is what the desktop app knows its window by */
  name: string;
  title: string;
  /** where its content is drawn, in the window's own document */
  root: HTMLElement;
  /** where its title bar is drawn; null in a window that has the system's */
  titleBar: HTMLElement | null;
}

export interface PopOutSize {
  width: number;
  height: number;
}

/** the size a pop-out of a stream or camera opens at: small, 16:9 */
export const VIDEO_POP_OUT_SIZE: PopOutSize = { width: 480, height: 270 };
/** an activity's page needs more room to be usable */
export const ACTIVITY_POP_OUT_SIZE: PopOutSize = { width: 640, height: 400 };

/** more than this many windows at once is more than anyone watches */
export const MAX_POP_OUTS = 4;

interface ScreenArea {
  availLeft?: number;
  availTop?: number;
  availWidth: number;
  availHeight: number;
}

/** how tall the title bar drawn in a pop-out is: the app's own (ElectronTitleBar) */
export const POP_OUT_TITLE_BAR = 32;

const EDGE = 24;
// roughly a title bar, which the picture's size leaves out
const TITLE_BAR = 32;
const STAGGER = 32;

/**
 * The window.open features for a pop-out: its size (the picture's, and
 * `titleBar` more in height where the page draws the title bar inside the
 * window) and a place in the screen's bottom right corner, each further one a
 * step up and left so none hides another.
 */
export function popOutFeatures(size: PopOutSize, index: number, screen: ScreenArea, titleBar = 0): string {
  const left0 = screen.availLeft ?? 0;
  const top0 = screen.availTop ?? 0;
  const width = Math.round(Math.max(200, Math.min(size.width, screen.availWidth * 0.8)));
  const height = Math.round(Math.max(120, Math.min(size.height, screen.availHeight * 0.8)));
  const step = STAGGER * index;
  const left = Math.max(left0, left0 + screen.availWidth - width - EDGE - step);
  const top = Math.max(top0, top0 + screen.availHeight - height - TITLE_BAR - EDGE - step);
  return `popup,width=${width},height=${height + titleBar},left=${Math.round(left)},top=${Math.round(top)}`;
}

/** what opening a pop-out came to */
export type PopOutResult = "opened" | "focused" | "limit" | "failed";

/** What the store needs from the page, kept apart so the tests can stand in for it. */
export interface PopOutEnvironment {
  /** tell the desktop app the window's name, resolving whether it may open */
  allow(name: string): Promise<boolean>;
  open(name: string, features: string): Window | null;
  /** whether the window comes without the system's title bar, for the page to draw one in */
  drawsTitleBar(): boolean;
  /**
   * make the blank window ready to draw in, returning where to draw (and where its title bar goes,
   * when the page draws it) and how to stop keeping it in step
   */
  prepare(
    child: Window,
    title: string,
    titleBar: boolean,
  ): { root: HTMLElement; titleBar?: HTMLElement | null; stop: () => void };
  /** call back once when the window closes; returns how to stop listening */
  watchClosed(child: Window, onClosed: () => void): () => void;
  screen(): ScreenArea;
  randomName(): string;
}

interface Entry extends PopOut {
  stop: () => void;
}

export class PopOutStore {
  private entries: readonly Entry[] = [];
  private listeners = new Set<() => void>();
  private opening = new Set<string>();

  private readonly environment: PopOutEnvironment;

  constructor(environment: PopOutEnvironment) {
    this.environment = environment;
  }

  list = (): readonly PopOut[] => this.entries;

  find = (key: string): PopOut | null => this.entries.find((entry) => entry.key === key) ?? null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Open a window for it, from a click; one already open comes forward instead. */
  open = async (target: PopOutTarget, options: PopOutSize & { title: string }): Promise<PopOutResult> => {
    const key = popOutKey(target);
    const existing = this.find(key);
    if (existing) {
      existing.window.focus();
      return "focused";
    }
    if (this.opening.has(key)) return "focused";
    if (this.entries.length + this.opening.size >= MAX_POP_OUTS) return "limit";
    this.opening.add(key);
    try {
      const name = `refract-popout-${this.environment.randomName()}`;
      if (!(await this.environment.allow(name))) return "failed";
      const titleBar = this.environment.drawsTitleBar();
      const child = this.environment.open(
        name,
        popOutFeatures(options, this.entries.length, this.environment.screen(), titleBar ? POP_OUT_TITLE_BAR : 0),
      );
      if (!child) return "failed";
      let prepared: ReturnType<PopOutEnvironment["prepare"]>;
      try {
        prepared = this.environment.prepare(child, options.title, titleBar);
      } catch {
        child.close();
        return "failed";
      }
      const entry: Entry = {
        key,
        target,
        window: child,
        name,
        title: options.title,
        root: prepared.root,
        titleBar: prepared.titleBar ?? null,
        stop: prepared.stop,
      };
      const stopWatching = this.environment.watchClosed(child, () => this.forget(entry));
      entry.stop = () => {
        stopWatching();
        prepared.stop();
      };
      this.entries = [...this.entries, entry];
      this.emit();
      return "opened";
    } finally {
      this.opening.delete(key);
    }
  };

  /** close its window, which puts what it showed back in the app */
  close = (key: string) => {
    const entry = this.entries.find((each) => each.key === key);
    if (!entry) return;
    this.forget(entry);
    if (!entry.window.closed) entry.window.close();
  };

  closeWhere = (predicate: (target: PopOutTarget) => boolean) => {
    for (const entry of this.entries) if (predicate(entry.target)) this.close(entry.key);
  };

  private forget(entry: Entry) {
    if (!this.entries.includes(entry)) return;
    entry.stop();
    this.entries = this.entries.filter((each) => each !== entry);
    this.emit();
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

const isStyle = (node: Node): node is HTMLStyleElement | HTMLLinkElement =>
  node.nodeName === "STYLE" ||
  (node.nodeName === "LINK" && /(^|\s)stylesheet(\s|$)/i.test((node as HTMLLinkElement).rel ?? ""));

/**
 * Give a blank window the app's look: its stylesheets, kept in step as parts of
 * the app load theirs (and as development reloads them), and the attributes of
 * its root element, where the colour theme is set. Its body is a black stage
 * for one thing to fill, under the title bar when the page draws that too.
 */
export function preparePopOutDocument(
  child: Window,
  title: string,
  titleBar = false,
): { root: HTMLElement; titleBar: HTMLElement | null; stop: () => void } {
  const doc = child.document;
  doc.title = title;

  const copies = new Map<Node, Node>();
  const copy = (node: Node) => {
    if (copies.has(node) || !isStyle(node)) return;
    const clone = doc.importNode(node, true);
    copies.set(node, clone);
    doc.head.appendChild(clone);
  };
  document.head.querySelectorAll("style, link[rel~='stylesheet']").forEach(copy);
  const styles = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach(copy);
      record.removedNodes.forEach((node) => {
        const clone = copies.get(node);
        clone?.parentNode?.removeChild(clone);
        copies.delete(node);
      });
      // a style rewritten in place
      const changed = record.target.nodeType === Node.TEXT_NODE ? record.target.parentNode : record.target;
      const clone = changed ? copies.get(changed) : undefined;
      if (changed && clone && changed.nodeName === "STYLE") clone.textContent = changed.textContent;
    }
  });
  styles.observe(document.head, { childList: true, subtree: true, characterData: true });

  const source = document.documentElement;
  const target = doc.documentElement;
  const syncRoot = () => {
    for (const { name } of Array.from(target.attributes)) if (!source.hasAttribute(name)) target.removeAttribute(name);
    for (const { name, value } of Array.from(source.attributes)) target.setAttribute(name, value);
  };
  syncRoot();
  const rootObserver = new MutationObserver(syncRoot);
  rootObserver.observe(source, { attributes: true });

  doc.body.style.cssText = "margin:0;height:100vh;overflow:hidden;background:#000;color:#fff";
  // the title bar goes across the top, and the stage takes what is left under it
  let bar: HTMLElement | null = null;
  if (titleBar) {
    bar = doc.createElement("div");
    bar.setAttribute("data-pop-out-title-bar", "");
    // the app's background under it, as the app's own title bar has: the stage behind is black
    bar.style.cssText = `position:fixed;inset:0 0 auto 0;height:${POP_OUT_TITLE_BAR}px;overflow:hidden;background:var(--background,#000)`;
    doc.body.appendChild(bar);
  }
  const root = doc.createElement("div");
  root.setAttribute("data-pop-out", "");
  root.style.cssText = `position:fixed;inset:${titleBar ? POP_OUT_TITLE_BAR : 0}px 0 0 0;overflow:hidden`;
  doc.body.appendChild(root);

  return {
    root,
    titleBar: bar,
    stop: () => {
      styles.disconnect();
      rootObserver.disconnect();
    },
  };
}

/** a closed window says so on its way out; polled too, in case it went without a word */
function watchClosed(child: Window, onClosed: () => void): () => void {
  let done = false;
  const closed = () => {
    if (done) return;
    done = true;
    stop();
    onClosed();
  };
  const poll = window.setInterval(() => child.closed && closed(), 1000);
  child.addEventListener("pagehide", closed);
  const stop = () => {
    window.clearInterval(poll);
    try {
      child.removeEventListener("pagehide", closed);
    } catch {
      // the window is gone
    }
  };
  return stop;
}

const pageEnvironment: PopOutEnvironment = {
  allow: async (name) => (await window.electronAPI?.allowPopOut?.(name).catch(() => false)) === true,
  open: (name, features) => window.open("about:blank", name, features),
  // the desktop builds whose pop-outs have no frame are the ones that take the title bar's requests
  drawsTitleBar: () => typeof window.electronAPI?.controlPopOut === "function",
  prepare: preparePopOutDocument,
  watchClosed,
  screen: () => window.screen as ScreenArea,
  randomName: () =>
    Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
};

export const popOuts = new PopOutStore(pageEnvironment);

// the app's page going (a reload, signing out of the desktop app) leaves nothing to show in them
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", () => popOuts.closeWhere(() => true));
}

/** whether this app can pop things out: the desktop app, from a build that allows it */
export const canPopOut = () => typeof window !== "undefined" && typeof window.electronAPI?.allowPopOut === "function";
