import React, { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, describeInviteLinkError, type IInviteLinkPreview, type MessageInvite } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles } from "../contexts/ThemeContext";
import { navigationRef } from "../navigation/ref";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { MediaImage } from "./MediaImage";
import { Text } from "./Text";

/**
 * An invite link in a message, drawn as the server it leads to. Looking one up
 * tells its instance who asked, so an invite to an instance this user has no
 * server or friend on stays a link until they ask to see it, as on the web.
 */
export function InviteLinkCard({ link }: { link: MessageInvite }) {
  const styles = useStyles();
  const { user, instanceUrl } = useSession();
  const { servers, friends, refresh, selectServer } = useData();
  const { code, instance } = link;
  const [asked, setAsked] = useState(false);
  const [invite, setInvite] = useState<IInviteLinkPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);
  const pending = useRef(false);
  // moves on when the card goes away or the account changes, so a slow join opens nothing afterwards
  const visit = useRef(0);
  useEffect(
    () => () => {
      visit.current++;
    },
    [user?.id, instanceUrl],
  );
  const shown =
    asked ||
    !instance ||
    [...servers, ...friends.map(({ user }) => user)].some((entry) => entry?.instance === instance);

  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    setInvite(null);
    setError(null);
    setBannerFailed(false);
    api.server
      .getInviteLink(code, instance)
      .then((res) => {
        if (!cancelled) setInvite(res.invite);
      })
      .catch((caught) => {
        if (!cancelled) setError(describeInviteLinkError(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [shown, code, instance]);

  const join = async () => {
    if (pending.current) return;
    pending.current = true;
    const started = visit.current;
    setJoining(true);
    setError(null);
    try {
      const { serverId } = await api.server.joinWithInviteLink(code, instance);
      if (started !== visit.current) return;
      setInvite((current) => current && { ...current, isMember: true });
      // the server has to be in the list before it is opened
      await refresh();
      if (started !== visit.current) return;
      selectServer(serverId);
      if (navigationRef.isReady()) navigationRef.navigate("Main", { screen: "Server" });
    } catch (caught) {
      setError(describeInviteLinkError(caught));
    } finally {
      pending.current = false;
      setJoining(false);
    }
  };

  const failure = error ? (
    <Text accessibilityRole="alert" style={styles.error}>
      {error}
    </Text>
  ) : null;

  if (!shown || !invite) {
    return (
      <View style={[styles.card, styles.body]}>
        {shown ? (failure ?? <Text style={styles.hint}>Opening the invite…</Text>) : null}
        {shown ? null : (
          <>
            <Text selectable style={styles.hint}>
              {link.text}
            </Text>
            <Button title="Show invite" variant="ghost" onPress={() => setAsked(true)} />
          </>
        )}
      </View>
    );
  }

  const { server, inviter, isMember } = invite;
  return (
    <View style={styles.card}>
      {server.banner && !bannerFailed ? (
        // decorative: the server's name is on the card
        <MediaImage
          media={server.banner}
          contentFit="cover"
          style={styles.banner}
          onError={() => setBannerFailed(true)}
        />
      ) : null}
      <View style={styles.body}>
        {inviter && !isMember ? <Text style={styles.hint}>{inviter.username} invited you to join</Text> : null}
        <View style={styles.server}>
          <Avatar name={server.name} media={server.icon} size={40} />
          <View style={styles.about}>
            <Text style={styles.name}>{server.name}</Text>
            <Text style={styles.hint}>
              {server.memberCount} {server.memberCount === 1 ? "member" : "members"}
            </Text>
          </View>
        </View>
        {failure}
        <Button title={isMember ? "Open server" : "Join server"} loading={joining} onPress={() => void join()} />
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
  about: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600", fontSize: 15, color: colors.text },
  hint: { fontSize: 12, color: colors.muted },
  error: { fontSize: 12, color: colors.danger },
}));
