import React, { useEffect, useRef } from "react";
import { Alert } from "react-native";
import { useNavigation } from "@react-navigation/native";

import type { IServer } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { useTheme } from "../contexts/ThemeContext";
import { canInviteToServer, canOpenServerSettings } from "../lib/serverSettings";
import type { RootNavigation } from "../navigation/types";
import { Icon } from "./Icon";
import { Sheet, SheetItem, SheetScrollView } from "./Sheet";

interface ServerMenuSheetProps {
  server: IServer | null;
  onClose: () => void;
  /** opens the switcher; left out where there is nothing to switch to */
  onSwitch?: () => void;
}

/** What you can do with a server: the menu the web opens from the server's name. */
export function ServerMenuSheet({ server, onClose, onSwitch }: ServerMenuSheetProps) {
  const navigation = useNavigation<RootNavigation>();
  const { colors } = useTheme();
  const { user } = useSession();
  const { unread, markServerRead } = useData();
  const pending = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (server) pending.current = null;
  }, [server]);

  // runs once the sheet has gone, so nothing opens over it
  const run = (action: () => void) => () => {
    if (pending.current) return;
    pending.current = action;
    onClose();
  };

  return (
    <Sheet
      visible={server !== null}
      onClose={onClose}
      onDismiss={() => {
        const action = pending.current;
        pending.current = null;
        action?.();
      }}
      title={server?.name}>
      {server ? (
        <SheetScrollView>
          <SheetItem
            icon={<Icon name="check-check" color={colors.muted} />}
            label="Mark all as read"
            disabled={!unread.servers[server.id] && !unread.mentions.servers[server.id]}
            onPress={run(
              () =>
                void markServerRead(server.id).catch(() =>
                  Alert.alert("Couldn't mark the server as read", "Try again."),
                ),
            )}
          />
          {canInviteToServer(server, user) ? (
            <SheetItem
              icon={<Icon name="user-plus" color={colors.muted} />}
              label="Invite people"
              onPress={run(() => navigation.navigate("InvitePeople", { serverId: server.id }))}
            />
          ) : null}
          {canOpenServerSettings(server, user) ? (
            <SheetItem
              icon={<Icon name="settings" color={colors.muted} />}
              label="Server settings"
              onPress={run(() => navigation.navigate("ServerSettings", { serverId: server.id }))}
            />
          ) : null}
          {onSwitch ? (
            <SheetItem
              icon={<Icon name="layout-grid" color={colors.muted} />}
              label="Switch server"
              onPress={run(onSwitch)}
            />
          ) : null}
        </SheetScrollView>
      ) : null}
    </Sheet>
  );
}
