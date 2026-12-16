import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, ScrollView, Share, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  api,
  describeServerInviteError,
  displayInstanceDomain,
  toApiErrorResponse,
  type IServerInviteLink,
} from "@refract-chat/sdk";

import { Avatar } from "../components/Avatar";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Screen } from "../components/Screen";
import { ScreenHeader } from "../components/ScreenHeader";
import { Card, Hint, SectionLabel } from "../components/SettingsRows";
import { Text } from "../components/Text";
import { TextField } from "../components/TextField";
import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { userDisplayName } from "../lib/format";
import type { RootStackParamList } from "../navigation/types";

type Props = NativeStackScreenProps<RootStackParamList, "InvitePeople">;
type Sent = { status: "sending" } | { status: "sent" } | { status: "failed"; reason: string };

/** How long a link made here lasts, as the web's invite dialog starts at. */
const LINK_SECONDS = 7 * 24 * 60 * 60;

/**
 * Invite people to a server, as the web's Invite people dialog does: friends
 * get a card in a direct message to accept or decline, and anyone else joins
 * with a link. A link to a server held on another instance opens there.
 */
export function InvitePeopleScreen({ navigation, route }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { instanceUrl } = useSession();
  const { servers, friends, friendsLoaded, friendsError, loadFriends } = useData();
  const server = servers.find((entry) => entry.id === route.params.serverId);
  const remote = !!server?.instance;
  const [filter, setFilter] = useState("");
  const [sent, setSent] = useState<Record<number, Sent>>({});
  const [link, setLink] = useState<IServerInviteLink | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void loadFriends();
    return () => {
      alive.current = false;
    };
  }, [loadFriends]);

  const back = () => navigation.goBack();
  if (!server) {
    return (
      <Screen>
        <ScreenHeader label="Invite people" title="Server" onBack={back} right={null} />
        <Text style={styles.empty}>You're no longer in this server.</Text>
      </Screen>
    );
  }

  const memberIds = new Set((server.members ?? []).map((member) => member.userId));
  const query = filter.trim().toLowerCase();
  // the people who aren't in it yet first, as the web lists them
  const people = friends
    .map((friendship) => friendship.user)
    .filter(
      (person) =>
        !!person && (!query || `${person.username} ${person.displayName ?? ""}`.toLowerCase().includes(query)),
    )
    .sort((a, b) => Number(memberIds.has(a.id)) - Number(memberIds.has(b.id)) || a.username.localeCompare(b.username));
  // a link to a server another instance owns opens there, where its code is known
  const linkBase = server.instance
    ? `${/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(server.instance) ? "http" : "https"}://${server.instance}`
    : instanceUrl;
  const linkUrl = link && linkBase ? `${linkBase.replace(/\/+$/, "")}/invite/${encodeURIComponent(link.code)}` : null;

  const invite = async ({ id: userId, guid }: { id: number; guid: string }, name: string) => {
    setSent((current) => ({ ...current, [userId]: { status: "sending" } }));
    try {
      await api.server.sendInvite(server.id, guid);
      if (alive.current) setSent((current) => ({ ...current, [userId]: { status: "sent" } }));
    } catch (error) {
      const reason = describeServerInviteError(error, name, server.name);
      if (alive.current) setSent((current) => ({ ...current, [userId]: { status: "failed", reason } }));
    }
  };

  const makeLink = async () => {
    setLinkBusy(true);
    setLinkError(null);
    try {
      const res = await api.server.createInviteLink(server.id, { expiresInSeconds: LINK_SECONDS, maxUses: null });
      if (alive.current) setLink(res.link);
    } catch (error) {
      if (alive.current) setLinkError(toApiErrorResponse(error).message || "Couldn't make an invite link.");
    } finally {
      if (alive.current) setLinkBusy(false);
    }
  };

  return (
    <Screen>
      <ScreenHeader label="Invite people" title={server.name} onBack={back} right={null} />
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 24 }]}>
          <SectionLabel>Friends</SectionLabel>
          <TextField
            accessibilityLabel="Search friends"
            placeholder="Search friends"
            value={filter}
            onChangeText={setFilter}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={100}
          />
          <Card>
            {!friendsLoaded ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}
            {friendsError ? (
              <View style={styles.feedback}>
                <Text style={styles.error}>{friendsError}</Text>
                <Button title="Retry loading friends" variant="ghost" onPress={() => void loadFriends()} />
              </View>
            ) : null}
            {friendsLoaded && !friendsError && people.length === 0 ? (
              <Text style={styles.empty}>
                {friends.length ? "No friends match your search." : "No friends to invite yet."}
              </Text>
            ) : null}
            {people.map((person, index) => {
              const name = userDisplayName(person);
              const state = sent[person.id];
              return (
                <View key={person.id} style={[styles.person, index < people.length - 1 && styles.divider]}>
                  <Avatar name={name} media={person.icon} shape={person.avatarShape} turbo={person.turbo} size={36} />
                  <View style={styles.personText}>
                    <Text style={styles.name} numberOfLines={1}>
                      {name}
                    </Text>
                    <Text style={styles.username} numberOfLines={1}>
                      @{person.username}
                    </Text>
                    {state?.status === "failed" ? (
                      <Text accessibilityRole="alert" style={styles.error}>
                        {state.reason}
                      </Text>
                    ) : null}
                  </View>
                  {memberIds.has(person.id) ? (
                    <Text style={styles.username}>Already a member</Text>
                  ) : state?.status === "sent" ? (
                    <View style={styles.sent} accessible accessibilityLabel={`Invited ${name}`}>
                      <Icon name="check" size={15} color={colors.accent} />
                      <Text style={styles.sentText}>Invited</Text>
                    </View>
                  ) : (
                    <Button
                      title="Invite"
                      variant="secondary"
                      loading={state?.status === "sending"}
                      onPress={() => void invite(person, name)}
                    />
                  )}
                </View>
              );
            })}
          </Card>
          <Hint>Friends get an invite in your messages that they can accept or decline.</Hint>

          {remote ? (
            <Hint>{`${server.name} is on ${displayInstanceDomain(server.instance ?? "")}: a link to it opens there.`}</Hint>
          ) : null}

          <SectionLabel>Invite link</SectionLabel>
          {linkUrl ? (
            <Card>
              <Text selectable style={styles.link}>
                {linkUrl}
              </Text>
              <View style={styles.linkActions}>
                <Button
                  title="Copy"
                  icon="copy"
                  variant="secondary"
                  onPress={() => void Clipboard.setStringAsync(linkUrl)}
                />
                <Button
                  title="Share"
                  icon="share"
                  variant="secondary"
                  onPress={() => void Share.share({ message: linkUrl }).catch(() => {})}
                />
              </View>
            </Card>
          ) : (
            <Button
              title="Make an invite link"
              icon="send"
              variant="secondary"
              loading={linkBusy}
              onPress={() => void makeLink()}
            />
          )}
          {linkError ? <Text style={styles.error}>{linkError}</Text> : null}
          <Hint>Anyone signed in can join with it for 7 days. Manage links in the web app.</Hint>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const useStyles = makeStyles((colors, type) => ({
  fill: { flex: 1 },
  content: { paddingHorizontal: 16, gap: 12 },
  loading: { marginVertical: 16 },
  feedback: { gap: 4, padding: 12 },
  empty: { ...type.small, color: colors.muted, padding: 14 },
  person: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  divider: { borderBottomWidth: 1, borderBottomColor: colors.line },
  personText: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...type.small, color: colors.text, fontWeight: "600" },
  username: { ...type.tiny, color: colors.faint },
  sent: { flexDirection: "row", alignItems: "center", gap: 4 },
  sentText: { ...type.small, color: colors.accent },
  error: { ...type.small, color: colors.danger },
  link: { ...type.small, color: colors.text, padding: 12 },
  linkActions: { flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingBottom: 12 },
}));
