import { createContext, useContext } from "react";
import type { IChannel } from "@refract-chat/sdk";
import type { ShellPage } from "../../lib/shell";

export interface ShellContextValue {
  /** the page on screen: a conversation with nothing in it shows the friends home, so is "friends" */
  page: ShellPage;
  /** The main pane's selection; omitted by standalone stages outside the shell. */
  primaryChannelId?: number | null;
  /** False in the retained right pane; media requests belong to the left pane. */
  isPrimaryPane?: boolean;
  /** Home is the server directory */
  goHome: () => void;
  goFriends: () => void;
  /** Returns false when there is no previous view. */
  goBack: () => boolean;
  goInbox: () => void;
  openServer: (id: number) => void;
  /** Open the server's sole calendar in the pane most recently used. */
  openCalendar?: (serverId: number, eventId?: number) => void;
  /** The server whose calendar is on screen in either pane. */
  calendarServerId?: number | null;
  openChannel: (id: number, serverId?: number | null) => void;
  openMessage: (channelId: number, messageId: number, serverId: number | null) => void;
  /** `known` is the channel as loaded, for one of a server that is not open */
  openSplit: (channelId: number, known?: IChannel) => void;
  openSettings: () => void;
  openInstanceManage: () => void;
  createServer: () => void;
  joinServer: () => void;
  voiceServerId: number | null;
}

export const ShellContext = createContext<ShellContextValue | null>(null);
export function useShell() {
  const context = useContext(ShellContext);
  if (!context) throw new Error("useShell must be used inside the Fusion shell");
  return context;
}
