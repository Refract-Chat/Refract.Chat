import type { MenuItemConstructorOptions } from "electron";
import type { AppUpdateStatus } from "./autoUpdate.js";
import type { BadgeCounts } from "./attention.js";

export interface TrayMenuState {
  version: string;
  counts: BadgeCounts;
  hasWindow: boolean;
  visible: boolean;
  alwaysOnTop: boolean;
  fullScreen: boolean;
  update: AppUpdateStatus;
}

export interface TrayMenuActions {
  open(): void;
  hide(): void;
  alwaysOnTop(enabled: boolean): void;
  fullScreen(enabled: boolean): void;
  resetZoom(): void;
  checkUpdates(): void;
  installUpdate(): void;
  quit(): void;
}

/** Native menus retain keyboard navigation, contrast and Linux indicator support. */
export function trayMenu(state: TrayMenuState, actions: TrayMenuActions): MenuItemConstructorOptions[] {
  const { unread, mentions } = state.counts;
  const activity =
    unread === 0 ? "All caught up" : `${unread} unread · ${mentions} ${mentions === 1 ? "mention" : "mentions"}`;
  const update = state.update;
  let updateItem: MenuItemConstructorOptions;
  switch (update.state) {
    case "ready":
      updateItem = { label: `Restart to update to ${update.version}`, click: actions.installUpdate };
      break;
    case "checking":
      updateItem = { label: "Checking for updates…", enabled: false };
      break;
    case "downloading":
      updateItem = { label: `Downloading update… ${Math.floor(update.percent)}%`, enabled: false };
      break;
    case "unsupported":
      updateItem = { label: "Automatic updates unavailable", enabled: false };
      break;
    default:
      updateItem = {
        label: update.state === "error" ? "Retry update check" : "Check for updates",
        click: actions.checkUpdates,
      };
  }
  return [
    { label: `Refract.Chat · ${state.version}`, enabled: false },
    { label: activity, enabled: false },
    { type: "separator" },
    { label: "Open Refract.Chat", click: actions.open },
    { label: "Hide to tray", enabled: state.hasWindow && state.visible, click: actions.hide },
    {
      label: "Window",
      enabled: state.hasWindow,
      submenu: [
        {
          label: "Always on top",
          type: "checkbox",
          checked: state.alwaysOnTop,
          click: (item) => actions.alwaysOnTop(item.checked),
        },
        {
          label: "Full screen",
          type: "checkbox",
          checked: state.fullScreen,
          click: (item) => actions.fullScreen(item.checked),
        },
        { type: "separator" },
        { label: "Reset zoom", click: actions.resetZoom },
      ],
    },
    { type: "separator" },
    updateItem,
    { type: "separator" },
    { label: "Quit Refract.Chat", click: actions.quit },
  ];
}
