import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { toApiErrorResponse, UserActiveStatusLabels, type IUserFull, type IUserSimple } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { userDisplayName } from "../lib/format";
import { alpha, radius } from "../theme";
import { Avatar } from "./Avatar";
import { Button } from "./Button";
import { DeliveryMark } from "./DeliveryMark";
import { Icon } from "./Icon";
import { Sheet, SheetScrollView } from "./Sheet";
import { Text } from "./Text";
import { TextField } from "./TextField";

export type PeopleMode = "add" | "chat" | "friends";

export function PeopleSheet({
  mode,
  onClose,
  onDismiss,
  onOpenChannel,
}: {
  mode: PeopleMode | null;
  onClose: () => void;
  onDismiss: () => void;
  onOpenChannel: (channelId: number) => void;
}) {
  return (
    <Sheet
      visible={mode !== null}
      onClose={onClose}
      onDismiss={onDismiss}
      title={mode === "add" ? "Add friends" : mode === "chat" ? "New chat" : "Friends & requests"}>
      {mode ? <PeopleContent key={mode} mode={mode} onOpenChannel={onOpenChannel} /> : null}
    </Sheet>
  );
}

function PeopleContent({ mode, onOpenChannel }: { mode: PeopleMode; onOpenChannel: (channelId: number) => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const {
    friends,
    incomingRequests,
    outgoingRequests,
    friendsLoaded,
    friendsError,
    loadFriends,
    searchUsers,
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    createPrivateChannel,
  } = useData();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IUserSimple[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void loadFriends();
    return () => {
      alive.current = false;
    };
  }, [loadFriends]);

  useEffect(() => {
    let active = true;
    setResults([]);
    setSearchError(null);
    const term = query.trim();
    if (mode !== "add" || !term) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(() => {
      searchUsers(term)
        .then((users) => {
          if (active) setResults(users);
        })
        .catch((caught) => {
          if (active) setSearchError(toApiErrorResponse(caught).message || "Couldn't search. Try again.");
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, query, searchUsers]);

  const perform = async (action: () => Promise<unknown>, success?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (alive.current && success) setNotice(success);
    } catch (caught) {
      if (alive.current) setError(toApiErrorResponse(caught).message || "Couldn't complete this action. Try again.");
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const openChat = (guids: string[]) =>
    perform(async () => {
      const channelId = await createPrivateChannel(guids);
      if (alive.current) onOpenChannel(channelId);
    });
  const toggle = (id: number) =>
    setSelected((before) => (before.includes(id) ? before.filter((entry) => entry !== id) : [...before, id]));
  const matches = (person: IUserSimple) =>
    `${person.username} ${person.displayName ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

  // A friendship can be removed on another device while the picker is open.
  const selectedFriends = selected.filter((id) => friends.some((entry) => entry.user.id === id));

  return (
    <View style={styles.content}>
      <Text style={styles.description}>
        {mode === "add"
          ? "Find someone by username or user ID, then send a friend request."
          : mode === "chat"
            ? "Choose a friend for a direct message, or several for a group chat."
            : "Accept requests and start conversations with your friends."}
      </Text>
      {mode !== "friends" ? (
        <TextField
          accessibilityLabel={mode === "add" ? "Find someone to add" : "Search friends"}
          placeholder={mode === "add" ? "Username or user ID" : "Search friends"}
          value={query}
          onChangeText={setQuery}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={100}
        />
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {notice}
        </Text>
      ) : null}
      {friendsError ? (
        <View style={styles.feedback}>
          <Text style={styles.error}>{friendsError}</Text>
          <Button title="Retry loading friends" variant="ghost" onPress={() => void loadFriends()} />
        </View>
      ) : null}
      <SheetScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}>
        {mode === "add" ? (
          <>
            {searching ? <ActivityIndicator color={colors.accent} accessibilityLabel="Searching users" /> : null}
            {searchError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {searchError}
              </Text>
            ) : null}
            {!searching && !searchError && results.length === 0 ? (
              <Text style={styles.description}>
                {!query.trim() ? "Enter a username or user ID to search." : "No people found."}
              </Text>
            ) : null}
            {results.map((person) => {
              const friend = friends.some((entry) => entry.user.id === person.id);
              const outgoing = outgoingRequests.some((entry) => entry.user.id === person.id);
              const incoming = incomingRequests.find((entry) => entry.user.id === person.id);
              return (
                <Person key={person.id} person={person}>
                  <Button
                    title={friend ? "Friends" : outgoing ? "Request sent" : incoming ? "Accept" : "Add"}
                    variant="secondary"
                    disabled={busy || friend || outgoing || !friendsLoaded || !!friendsError}
                    onPress={() =>
                      void perform(
                        () => (incoming ? acceptFriendRequest(incoming.id) : sendFriendRequest(person.guid)),
                        incoming ? "Friend request accepted." : `Friend request sent to ${userDisplayName(person)}.`,
                      )
                    }
                  />
                </Person>
              );
            })}
          </>
        ) : (
          <>
            {!friendsLoaded ? <ActivityIndicator color={colors.accent} /> : null}
            {mode === "friends" && incomingRequests.length > 0 ? (
              <>
                <Text style={styles.label}>Incoming requests · {incomingRequests.length}</Text>
                {incomingRequests.map((request) => (
                  <View key={request.id} style={styles.request}>
                    <Person person={request.user} />
                    <View style={styles.actions}>
                      <Button
                        title="Accept"
                        icon="check"
                        disabled={busy}
                        onPress={() => void perform(() => acceptFriendRequest(request.id))}
                      />
                      <Button
                        title="Decline"
                        icon="x"
                        variant="secondary"
                        disabled={busy}
                        onPress={() => void perform(() => rejectFriendRequest(request.id))}
                      />
                    </View>
                  </View>
                ))}
              </>
            ) : null}
            <Text style={styles.label}>Friends · {friends.length}</Text>
            {friendsLoaded && friends.length === 0 && !friendsError ? (
              <Text style={styles.description}>Add a friend to start a conversation.</Text>
            ) : null}
            {friends.length > 0 && !friends.some((entry) => matches(entry.user)) ? (
              <Text style={styles.description}>No friends match your search.</Text>
            ) : null}
            {friends
              .filter((entry) => matches(entry.user))
              .map(({ user: person }) => (
                <Pressable
                  key={person.id}
                  accessibilityRole={mode === "chat" ? "checkbox" : "button"}
                  accessibilityLabel={
                    mode === "chat" ? `Select ${userDisplayName(person)}` : `Message ${userDisplayName(person)}`
                  }
                  accessibilityState={{
                    checked: mode === "chat" ? selectedFriends.includes(person.id) : undefined,
                    disabled: busy,
                  }}
                  disabled={busy}
                  onPress={() => (mode === "chat" ? toggle(person.id) : void openChat([person.guid]))}
                  style={({ pressed }) => [
                    styles.selectable,
                    pressed && styles.pressed,
                    selectedFriends.includes(person.id) && styles.selected,
                  ]}>
                  <Person person={person}>
                    <Icon
                      name={
                        mode === "chat" ? (selectedFriends.includes(person.id) ? "check" : "plus") : "message-circle"
                      }
                      size={20}
                      color={colors.accent}
                    />
                  </Person>
                </Pressable>
              ))}
            {mode === "friends" && outgoingRequests.length > 0 ? (
              <>
                <Text style={styles.label}>Sent requests · {outgoingRequests.length}</Text>
                {outgoingRequests.map((request) => (
                  <Person key={request.id} person={request.user}>
                    {/* a request to someone on another instance: whether theirs has taken it */}
                    <DeliveryMark kind="friendship" id={request.id} loaded={request.delivery} size={16} />
                    <Button
                      title="Cancel"
                      variant="ghost"
                      disabled={busy}
                      onPress={() => void perform(() => cancelFriendRequest(request.id))}
                    />
                  </Person>
                ))}
              </>
            ) : null}
            {mode === "friends" && friendsLoaded && incomingRequests.length === 0 && outgoingRequests.length === 0 ? (
              <Text style={styles.description}>No pending friend requests.</Text>
            ) : null}
          </>
        )}
      </SheetScrollView>
      {mode === "chat" ? (
        <Button
          title={selectedFriends.length > 1 ? `Start group chat (${selectedFriends.length})` : "Start chat"}
          icon="message-circle"
          disabled={selectedFriends.length === 0 || !!friendsError}
          loading={busy}
          onPress={() =>
            void openChat(friends.filter((entry) => selectedFriends.includes(entry.user.id)).map((e) => e.user.guid))
          }
        />
      ) : null}
    </View>
  );
}

function Person({ person, children }: { person: IUserSimple | IUserFull; children?: React.ReactNode }) {
  const styles = useStyles();
  const presence = "activeStatus" in person ? person : null;
  return (
    <View style={styles.person}>
      <Avatar
        name={userDisplayName(person)}
        media={person.icon}
        shape={person.avatarShape}
        turbo={person.turbo}
        status={presence?.activeStatus}
        mobilePlatform={presence?.mobilePlatform}
        size={38}
      />
      <View style={styles.personText}>
        <Text style={styles.name} numberOfLines={1}>
          {userDisplayName(person)}
        </Text>
        <Text style={styles.username} numberOfLines={1}>
          @{person.username}
        </Text>
        {presence?.activeStatus ? (
          <Text style={styles.username} numberOfLines={1}>
            {presence.activeStatus === "online" && presence.mobilePlatform
              ? "Online - Mobile"
              : UserActiveStatusLabels[presence.activeStatus]}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  content: { flexShrink: 1, minHeight: 0, gap: 12, paddingHorizontal: 6, paddingBottom: 8 },
  description: { ...type.small, color: colors.muted },
  label: { ...type.label, marginTop: 8 },
  list: { gap: 8, paddingBottom: 8 },
  feedback: { gap: 4 },
  error: { ...type.small, color: colors.danger },
  notice: { ...type.small, color: colors.accent },
  request: { gap: 4, paddingBottom: 10 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 8 },
  person: { flexDirection: "row", alignItems: "center", gap: 10, padding: 8 },
  personText: { flex: 1, minWidth: 0, gap: 2 },
  name: { ...type.small, color: colors.text, fontWeight: "600" },
  username: { ...type.tiny, color: colors.faint },
  selectable: { borderRadius: radius.lg, borderWidth: 1, borderColor: "transparent" },
  pressed: { backgroundColor: colors.surfaceHover },
  selected: { borderColor: colors.accent, backgroundColor: alpha(colors.accent, 0.1) },
}));
