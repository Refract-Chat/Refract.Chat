import React, { useState } from "react";
import { Pressable, View } from "react-native";

import {
  api,
  MAX_STATUS_MESSAGE_LENGTH,
  replaceEmojiTokens,
  toApiErrorResponse,
  type IUserStatus,
} from "@refract-chat/sdk";

import { useSession } from "../contexts/SessionContext";
import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius } from "../theme";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Sheet, SheetScrollView } from "./Sheet";
import { StatusEmoji } from "./StatusEmoji";
import { Text } from "./Text";
import { TextField } from "./TextField";

export const PRESENCES: { value: IUserStatus; label: string }[] = [
  { value: "online", label: "Online" },
  { value: "idle", label: "Away" },
  { value: "busy", label: "Busy" },
  { value: "dnd", label: "Do not disturb" },
  { value: "offline", label: "Invisible" },
];

export interface StatusDraft {
  emoji: string | null;
  message: string;
}

/**
 * Your presence, and a custom status of an emoji and a few words. A presence
 * applies as soon as it's picked; the custom status when saved. The draft is
 * kept by whoever opens this, so it survives the emoji picker taking over.
 */
export function StatusSheet({
  visible,
  onClose,
  draft,
  onDraftChange,
  onPickEmoji,
}: {
  visible: boolean;
  onClose: () => void;
  draft: StatusDraft;
  onDraftChange: (draft: StatusDraft) => void;
  onPickEmoji: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { user, updateUser } = useSession();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dots: Record<IUserStatus, string> = {
    online: colors.online,
    idle: colors.idle,
    busy: colors.busy,
    dnd: colors.dnd,
    offline: colors.offline,
  };

  const update = async (changes: Parameters<typeof api.user.updateStatus>[0]) => {
    setError(null);
    const response = await api.user.updateStatus(changes);
    updateUser({
      activeStatus: response.activeStatus,
      mobilePlatform: response.mobilePlatform ?? null,
      statusMessage: response.statusMessage,
      statusEmoji: response.statusEmoji,
    });
  };

  const choosePresence = async (activeStatus: IUserStatus) => {
    if (saving) return;
    setSaving(true);
    try {
      await update({ activeStatus });
    } catch (caught) {
      setError(toApiErrorResponse(caught).message || "Couldn't change your status. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const save = async (clear = false) => {
    setSaving(true);
    try {
      const message = clear ? "" : draft.message.trim();
      await update({ statusMessage: message || null, statusEmoji: clear ? null : draft.emoji });
      if (clear) onDraftChange({ emoji: null, message: "" });
      onClose();
    } catch (caught) {
      setError(toApiErrorResponse(caught).message || "Couldn't save your status. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const hasCustom = !!(user?.statusMessage || user?.statusEmoji);

  return (
    <Sheet visible={visible} onClose={onClose} title="Status">
      <SheetScrollView keyboardShouldPersistTaps="handled">
        <View style={styles.presences} accessibilityRole="radiogroup">
          {PRESENCES.map((presence) => {
            const selected = user?.activeStatus === presence.value;
            return (
              <Pressable
                key={presence.value}
                onPress={() => choosePresence(presence.value)}
                disabled={saving}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                style={({ pressed }) => [styles.presence, selected && styles.selected, pressed && styles.pressed]}>
                <View style={[styles.dot, { backgroundColor: dots[presence.value] }]} />
                <View style={styles.presenceText}>
                  <Text style={styles.presenceLabel}>{presence.label}</Text>
                </View>
                {selected ? <Icon name="check" size={17} color={colors.accent} /> : null}
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.label}>Custom status</Text>
        <View style={styles.custom}>
          <Pressable
            onPress={onPickEmoji}
            accessibilityLabel={draft.emoji ? `Emoji ${replaceEmojiTokens(draft.emoji)}, change` : "Choose an emoji"}
            style={({ pressed }) => [styles.emojiButton, pressed && styles.pressed]}>
            {draft.emoji ? (
              <Text style={styles.emoji}>
                <StatusEmoji emoji={draft.emoji} size={26} />
              </Text>
            ) : (
              <Icon name="smile" size={20} color={colors.faint} />
            )}
          </Pressable>
          <View style={styles.messageField}>
            <TextField
              value={draft.message}
              onChangeText={(message) => onDraftChange({ ...draft, message })}
              placeholder="What's happening?"
              maxLength={MAX_STATUS_MESSAGE_LENGTH}
              returnKeyType="done"
              onSubmitEditing={() => void save()}
            />
          </View>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <View style={styles.actions}>
          {hasCustom ? (
            <Button
              title="Clear"
              variant="ghost"
              onPress={() => void save(true)}
              disabled={saving}
              style={styles.action}
            />
          ) : null}
          <Button title="Save" onPress={() => void save()} loading={saving} style={styles.action} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

const useStyles = makeStyles((colors, type) => ({
  presences: {
    gap: 2,
  },
  presence: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: radius.md,
  },
  selected: {
    backgroundColor: colors.accentBg,
  },
  pressed: {
    backgroundColor: colors.surfaceHover,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  presenceText: {
    flex: 1,
  },
  presenceLabel: {
    color: colors.text,
    fontSize: 15,
  },
  label: {
    ...type.label,
    marginTop: 18,
    marginBottom: 8,
    marginLeft: 4,
  },
  custom: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  emojiButton: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  emoji: {
    fontSize: 22,
  },
  messageField: {
    flex: 1,
  },
  error: {
    color: colors.danger,
    fontSize: 13,
    marginTop: 10,
    marginHorizontal: 4,
  },
  actions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 16,
  },
  action: {
    flex: 1,
  },
}));
