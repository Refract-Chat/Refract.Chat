import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, TextInput, View, type TextInputInstance } from "react-native";
import {
  api,
  entranceSoundFor,
  groupSoundboardSounds,
  parseCustomEmojiKey,
  SocketEventType,
  type ISoundboardSound,
  type ISoundboardCategory,
  type ISoundboardUpdatedEvent,
} from "@refract-chat/sdk";

import { useCall } from "../contexts/CallContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSocket } from "../contexts/SocketContext";
import { useSoundboard } from "../contexts/SoundboardContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { useCustomEmoji } from "../hooks/useCustomEmoji";
import { radius } from "../theme";
import { Button } from "./Button";
import { MediaImage } from "./MediaImage";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { Text } from "./Text";

/**
 * Part of a call: offered while in one in this server, and gone, sheet and all,
 * once it ends. The call's controls draw the button as one of their own, so
 * `children` is given what it needs to: how to open the sheet, and whether a
 * sound can be played here yet (the sheet still opens, to choose an entrance).
 */
export function SoundboardButton({
  serverId,
  children,
}: {
  serverId: number | null;
  children: (soundboard: { open: () => void; canPlay: boolean }) => React.ReactNode;
}) {
  const call = useCall();
  const { canPlay } = useSoundboard();
  const [visible, setVisible] = useState(false);
  const inCall = serverId !== null && call.channelId !== null && call.channel?.serverId === serverId;
  useEffect(() => {
    if (!inCall) setVisible(false);
  }, [inCall]);
  if (!inCall) return null;
  return (
    <>
      {children({ open: () => setVisible(true), canPlay })}
      <SoundboardSheet key={serverId} serverId={serverId} visible={visible} onClose={() => setVisible(false)} />
    </>
  );
}

/** what the web shows for a sound without an emoji of its own (SoundEmoji's fallback) */
const NO_EMOJI = "🔊";

function SoundboardSheet({ serverId, visible, onClose }: { serverId: number; visible: boolean; onClose: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { socket } = useSocket();
  const call = useCall();
  const soundboard = useSoundboard();
  const { preferences, updatePreferences } = usePreferences();
  const { byId: customEmojiById } = useCustomEmoji();
  const [sounds, setSounds] = useState<ISoundboardSound[] | null>(null);
  const [categories, setCategories] = useState<ISoundboardCategory[]>([]);
  const [uncategorizedPosition, setUncategorizedPosition] = useState<number | undefined>();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<number | null>>(() => new Set());
  const searchRef = useRef<TextInputInstance>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const entrance = entranceSoundFor(preferences.entranceSounds, serverId);
  const here = call.channel?.serverId === serverId;
  const canPlay = here && soundboard.canPlay;
  const playingSoundId = here ? soundboard.playingSoundId : null;
  const groups = groupSoundboardSounds(sounds ?? [], categories, {
    query,
    uncategorizedPosition,
    sort: preferences.soundboardSort,
  });
  const searching = query.trim().length > 0;

  useEffect(() => {
    if (visible) setQuery("");
  }, [visible, serverId]);
  useEffect(() => setCollapsed(new Set()), [serverId]);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    let updated = false;
    setSounds(null);
    setCategories([]);
    setError(null);
    void api.soundboard.list(serverId).then(
      (response) => {
        if (current && !updated) {
          setSounds(response.sounds);
          setCategories(response.categories ?? []);
          setUncategorizedPosition(response.uncategorizedPosition);
        }
      },
      () => {
        if (current && !updated) setError("Sounds couldn't be loaded.");
      },
    );
    const off = socket.on(SocketEventType.SOUNDBOARD_UPDATED, (event: ISoundboardUpdatedEvent) => {
      if (current && event.serverId === serverId) {
        updated = true;
        setSounds(event.sounds);
        setCategories(event.categories ?? []);
        setUncategorizedPosition(event.uncategorizedPosition);
        setError(null);
      }
    });
    return () => {
      current = false;
      off();
    };
  }, [visible, serverId, socket, loadAttempt]);

  const selectEntrance = (soundId: number | null) => {
    const next = { ...preferences.entranceSounds };
    if (soundId === null) delete next[String(serverId)];
    else next[String(serverId)] = soundId;
    updatePreferences({ entranceSounds: next }, { immediate: true });
  };
  // Holding a sound asks; a tap only ever plays or stops it.
  const chooseEntrance = (sound: ISoundboardSound) => {
    const chosen = entrance === sound.id;
    Alert.alert(sound.name, undefined, [
      chosen
        ? { text: "Remove as entrance sound", style: "destructive", onPress: () => selectEntrance(null) }
        : { text: "Set as entrance sound", onPress: () => selectEntrance(sound.id) },
      { text: "Cancel", style: "cancel" },
    ]);
  };
  const report = (caught: unknown) =>
    setError(caught instanceof Error ? caught.message : "This sound couldn't be played.");

  return (
    <Sheet visible={visible} onClose={onClose} title="Soundboard">
      <View style={styles.search}>
        <Icon name="search" size={18} color={colors.faint} />
        {/* never focused on opening: the keyboard would cover the sounds the sheet was opened for */}
        <TextInput
          ref={searchRef}
          value={query}
          onChangeText={setQuery}
          placeholder="Search sounds"
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          keyboardAppearance={colors.light ? "light" : "dark"}
          accessibilityLabel="Search sounds"
          autoCorrect={false}
          autoCapitalize="none"
          maxLength={100}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear sound search"
            onPress={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
            style={styles.clearSearch}>
            <Icon name="x" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.hint}>
          {canPlay ? "Tap a sound to play it." : "You can't play sounds in this channel."} Hold one to set your entrance
          sound.
        </Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {error && !sounds ? (
          <Button
            title="Retry loading sounds"
            variant="ghost"
            onPress={() => setLoadAttempt((attempt) => attempt + 1)}
          />
        ) : null}
        {!sounds && !error ? <ActivityIndicator color={colors.accent} /> : null}
        {sounds?.length === 0 ? <Text style={styles.hint}>This server hasn't added any sounds yet.</Text> : null}
        {sounds && sounds.length > 0 && groups.length === 0 ? (
          <Text style={styles.hint} accessibilityLiveRegion="polite">
            No sounds match your search.
          </Text>
        ) : null}
        {groups.map((group) => {
          const expanded = searching || !collapsed.has(group.id);
          return (
            <View key={group.id ?? "uncategorized"} style={styles.category}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${group.name} category`}
                accessibilityState={{ expanded, disabled: searching }}
                disabled={searching}
                onPress={() =>
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(group.id)) next.delete(group.id);
                    else next.add(group.id);
                    return next;
                  })
                }
                style={styles.categoryHeading}>
                <Icon name={expanded ? "chevron-down" : "chevron-right"} size={18} color={colors.muted} />
                <Text style={styles.categoryName}>{group.name}</Text>
                <Text style={styles.hint}>{group.sounds.length}</Text>
              </Pressable>
              {expanded &&
                group.sounds.map((sound) => {
                  const customEmojiId = parseCustomEmojiKey(sound.emoji ?? "");
                  const customEmoji = customEmojiId === null ? undefined : customEmojiById.get(customEmojiId);
                  const playing = playingSoundId === sound.id;
                  const isEntrance = entrance === sound.id;
                  const entranceAction = isEntrance ? "Remove as entrance sound" : "Set as entrance sound";
                  return (
                    // Not `disabled` when it can't play: a hold still has to reach it to choose an entrance.
                    <Pressable
                      key={sound.id}
                      accessibilityRole="button"
                      accessibilityLabel={playing ? `Stop ${sound.name}` : `Play ${sound.name}`}
                      accessibilityHint={`Hold to ${entranceAction.toLowerCase()}`}
                      accessibilityState={{ disabled: !canPlay && !playing }}
                      accessibilityActions={[{ name: "longpress", label: entranceAction }]}
                      onAccessibilityAction={(event) => {
                        if (event.nativeEvent.actionName === "longpress") chooseEntrance(sound);
                      }}
                      onPress={() => {
                        if (!playing && !canPlay) return;
                        setError(null);
                        void (playing ? soundboard.stop() : soundboard.play(sound)).catch(report);
                      }}
                      onLongPress={() => chooseEntrance(sound)}
                      style={[styles.play, playing && styles.playing, !canPlay && !playing && styles.unavailable]}>
                      {customEmoji?.media ? (
                        <MediaImage media={customEmoji.media} size={24} label={`:${customEmoji.name}:`} />
                      ) : (
                        <Text style={styles.emoji}>{(customEmojiId === null && sound.emoji) || NO_EMOJI}</Text>
                      )}
                      <Text style={styles.name} numberOfLines={1}>
                        {sound.name}
                      </Text>
                      {isEntrance ? (
                        <View accessible accessibilityLabel="Your entrance sound" style={styles.entrance}>
                          <Icon name="door-open" size={15} color={colors.accent} />
                        </View>
                      ) : null}
                      {/* the web's play and stop (its soundboard manager's), neutral until it plays, as its tiles are */}
                      {playing ? (
                        <Icon name="square" size={18} color={colors.accent} fill={colors.accent} />
                      ) : (
                        <Icon name="play" size={18} color={colors.muted} />
                      )}
                    </Pressable>
                  );
                })}
            </View>
          );
        })}
      </ScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((colors, type) => ({
  search: {
    margin: 16,
    marginBottom: 0,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
  },
  searchInput: { ...type.small, flex: 1, paddingVertical: 12, color: colors.text },
  clearSearch: { padding: 8 },
  category: { gap: 8 },
  categoryHeading: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 },
  categoryName: { ...type.small, flex: 1, color: colors.muted, fontWeight: "600" },
  content: { padding: 16, gap: 12 },
  hint: { ...type.small, color: colors.muted },
  error: { ...type.small, color: colors.dangerSoft },
  play: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "transparent",
    backgroundColor: colors.raised,
  },
  playing: { borderColor: colors.accent, backgroundColor: colors.accentBg },
  unavailable: { opacity: 0.5 },
  emoji: { fontSize: 22 },
  name: { ...type.small, flex: 1 },
  entrance: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.accentBg,
  },
}));
