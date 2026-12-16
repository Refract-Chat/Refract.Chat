import React, { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { api, toApiErrorResponse, type IMessage, type IMessageServerInvite } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles } from "../contexts/ThemeContext";
import { mediaSource } from "../lib/media";
import { navigationRef } from "../navigation/ref";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { MediaImage } from "./MediaImage";
import { Text } from "./Text";

/** Directed invites stay actionable on phones, including local copies of federated invites. */
export function ServerInviteCard({ message, invite }: { message: IMessage; invite: IMessageServerInvite }) {
  const styles = useStyles();
  const { user, instanceUrl, token } = useSession();
  const { servers, refresh, selectServer, displayName } = useData();
  const [shown, setShown] = useState(invite);
  const [answering, setAnswering] = useState<"accept" | "decline" | null>(null);
  const [failedBanner, setFailedBanner] = useState<string | null>(null);
  const pending = useRef(false);
  const owner = useRef({ userId: user?.id, instanceUrl });
  owner.current = { userId: user?.id, instanceUrl };
  useEffect(() => setShown(invite), [invite]);

  const isRecipient = user?.id === shown.inviteeId;
  const isInviter = user?.id === shown.inviterId;
  const name = shown.serverName ?? "a server that no longer exists";
  const sender = displayName(shown.inviterId, null, message.author);
  const canOpen = servers.some((server) => server.id === shown.serverId);
  const banner = instanceUrl ? mediaSource(instanceUrl, token, shown.serverBanner) : null;
  const answer = async (choice: "accept" | "decline") => {
    if (!isRecipient || shown.id === null || shown.status !== "pending" || pending.current) return;
    const account = owner.current;
    const current = () => account.userId === owner.current.userId && account.instanceUrl === owner.current.instanceUrl;
    pending.current = true;
    setAnswering(choice);
    try {
      const result =
        choice === "accept" ? await api.server.acceptInvite(shown.id) : await api.server.declineInvite(shown.id);
      if (!current()) return;
      if (result.invite) setShown(result.invite);
      if (choice === "accept") {
        try {
          await refresh();
        } catch {
          if (current())
            Alert.alert("Invite accepted", "Couldn't refresh your servers. Pull to refresh to open the server.");
        }
      }
    } catch (error) {
      if (current()) Alert.alert("Couldn't answer invite", toApiErrorResponse(error).message ?? "Please try again.");
    } finally {
      pending.current = false;
      if (current()) setAnswering(null);
    }
  };

  return (
    <View style={styles.card}>
      {banner?.uri && banner.uri !== failedBanner ? (
        // decorative: the server's name is on the card
        <MediaImage
          media={shown.serverBanner}
          contentFit="cover"
          style={styles.banner}
          onError={() => setFailedBanner(banner.uri ?? null)}
        />
      ) : null}
      <View style={styles.body}>
        <Text style={styles.hint}>
          {isInviter ? "You sent an invitation to join" : `${sender} invited you to join`}
        </Text>
        <View style={styles.server}>
          <Avatar name={name} media={shown.serverIcon} size={40} />
          <Text style={styles.name}>{name}</Text>
        </View>
        {shown.status === "pending" && isRecipient && shown.id !== null ? (
          <View style={styles.actions}>
            <Button
              title="Decline"
              variant="ghost"
              disabled={answering !== null}
              loading={answering === "decline"}
              onPress={() => void answer("decline")}
            />
            <Button
              title="Accept"
              disabled={answering !== null}
              loading={answering === "accept"}
              onPress={() => void answer("accept")}
            />
          </View>
        ) : shown.status === "pending" ? (
          <Text style={styles.hint}>Waiting for a reply</Text>
        ) : (
          <View style={styles.actions}>
            <Text style={styles.hint}>
              {
                { accepted: "Accepted", declined: "Declined", cancelled: "This invite is no longer valid" }[
                  shown.status
                ]
              }
            </Text>
            {shown.status === "accepted" && isRecipient && canOpen ? (
              <Button
                title="Open server"
                variant="ghost"
                onPress={() => {
                  selectServer(shown.serverId);
                  if (navigationRef.isReady()) navigationRef.navigate("Main", { screen: "Server" });
                }}
              />
            ) : null}
          </View>
        )}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  card: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    overflow: "hidden",
    backgroundColor: colors.panel,
  },
  banner: { width: "100%", aspectRatio: 3, backgroundColor: colors.raised },
  body: { padding: 12, gap: 12 },
  server: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { flex: 1, fontWeight: "600", fontSize: 15, color: colors.text },
  hint: { fontSize: 12, color: colors.muted },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },
}));
