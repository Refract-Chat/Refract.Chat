import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { ChannelType, localDateFromValue, localDateValue, type IChannel, type IUserFull } from "@refract-chat/sdk";

import { useData } from "../../contexts/DataContext";
import { makeStyles, useTheme } from "../../contexts/ThemeContext";
import { formatTimeValue, timeValue } from "../../lib/calendar";
import { radius } from "../../theme";
import { Avatar } from "../Avatar";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Sheet, SheetScrollView } from "../Sheet";
import { Text } from "../Text";
import { TextField } from "../TextField";
import { MonthBar, MonthGrid } from "./MonthGrid";

/**
 * The pickers an event form opens. They are drawn by the app rather than by
 * the phone's own date and time dialogs: those need a native module, which
 * could not reach installed apps in an over-the-air update, and would not
 * take the account's colours.
 */

const firstOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);

/** Choose a day from a month grid. `clearLabel` adds a way to choose none. */
export function DatePickerSheet({
  visible,
  title,
  value,
  clearLabel,
  onClose,
  onSelect,
}: {
  visible: boolean;
  title: string;
  /** "YYYY-MM-DD", or "" for none */
  value: string;
  clearLabel?: string;
  onClose: () => void;
  onSelect: (value: string) => void;
}) {
  const [month, setMonth] = useState(() => firstOfMonth(value ? localDateFromValue(value) : new Date()));
  // each opening starts on the chosen day's month
  useEffect(() => {
    if (visible) setMonth(firstOfMonth(value ? localDateFromValue(value) : new Date()));
  }, [visible, value]);

  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <MonthBar month={month} onChange={setMonth} />
      <MonthGrid
        month={month}
        selected={value || null}
        onSelect={(day) => {
          onSelect(day);
          onClose();
        }}
      />
      <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
        <Button
          title="Today"
          variant="secondary"
          style={{ flex: 1 }}
          onPress={() => {
            onSelect(localDateValue(new Date()));
            onClose();
          }}
        />
        {clearLabel ? (
          <Button
            title={clearLabel}
            variant="ghost"
            style={{ flex: 1 }}
            onPress={() => {
              onSelect("");
              onClose();
            }}
          />
        ) : null}
      </View>
    </Sheet>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 12 }, (_, index) => index * 5);

/** Choose a time: an hour, then minutes in fives, with single-minute steps for an exact one. */
export function TimePickerSheet({
  visible,
  title,
  value,
  onClose,
  onSelect,
}: {
  visible: boolean;
  title: string;
  /** "HH:MM", or "" for none yet */
  value: string;
  onClose: () => void;
  onSelect: (value: string) => void;
}) {
  const styles = useStyles();
  const [hour, setHour] = useState(12);
  const [minute, setMinute] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const [hours, minutes] = value ? value.split(":").map(Number) : [new Date().getHours() + 1, 0];
    setHour(((hours % 24) + 24) % 24);
    setMinute(minutes);
  }, [visible, value]);
  // hours as this phone writes them: "6 pm" or "18"
  const hourLabels = useMemo(
    () => HOURS.map((hours) => new Date(2000, 0, 1, hours).toLocaleTimeString([], { hour: "numeric" })),
    [],
  );
  const nudge = (by: number) => {
    const total = (((hour * 60 + minute + by) % 1440) + 1440) % 1440;
    setHour(Math.floor(total / 60));
    setMinute(total % 60);
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <SheetScrollView>
        <Text style={styles.readout} accessibilityLiveRegion="polite">
          {formatTimeValue(timeValue(hour, minute))}
        </Text>
        <Text style={styles.heading}>Hour</Text>
        <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel="Hour">
          {HOURS.map((hours) => (
            <Pressable
              key={hours}
              onPress={() => setHour(hours)}
              accessibilityRole="radio"
              accessibilityState={{ selected: hours === hour }}
              accessibilityLabel={hourLabels[hours]}
              style={({ pressed }) => [styles.cell, hours === hour && styles.cellSelected, pressed && styles.pressed]}>
              <Text style={[styles.cellText, hours === hour && styles.cellTextSelected]} numberOfLines={1}>
                {hourLabels[hours]}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.heading}>Minute</Text>
        <View style={styles.grid} accessibilityRole="radiogroup" accessibilityLabel="Minute">
          {MINUTES.map((minutes) => (
            <Pressable
              key={minutes}
              onPress={() => setMinute(minutes)}
              accessibilityRole="radio"
              accessibilityState={{ selected: minutes === minute }}
              accessibilityLabel={`${minutes} minutes`}
              style={({ pressed }) => [
                styles.cell,
                minutes === minute && styles.cellSelected,
                pressed && styles.pressed,
              ]}>
              <Text style={[styles.cellText, minutes === minute && styles.cellTextSelected]}>
                {String(minutes).padStart(2, "0")}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.actions}>
          <Button title="− 1 min" variant="ghost" style={styles.action} onPress={() => nudge(-1)} />
          <Button title="+ 1 min" variant="ghost" style={styles.action} onPress={() => nudge(1)} />
        </View>
        <Button
          title={`Set ${formatTimeValue(timeValue(hour, minute))}`}
          icon="check"
          onPress={() => {
            onSelect(timeValue(hour, minute));
            onClose();
          }}
        />
      </SheetScrollView>
    </Sheet>
  );
}

/** Choose the channel an event belongs to, or none. */
export function ChannelPickerSheet({
  visible,
  channels,
  value,
  onClose,
  onSelect,
}: {
  visible: boolean;
  channels: IChannel[];
  value: number | null;
  onClose: () => void;
  onSelect: (channelId: number | null) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const row = (id: number | null, label: string, voice = false) => (
    <Pressable
      key={id ?? "none"}
      onPress={() => {
        onSelect(id);
        onClose();
      }}
      accessibilityRole="radio"
      accessibilityState={{ selected: value === id }}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <Icon name={id === null ? "x" : voice ? "headphones" : "hash"} size={17} color={colors.muted} />
      <Text style={styles.rowLabel} numberOfLines={1}>
        {label}
      </Text>
      {value === id ? <Icon name="check" size={18} color={colors.accent} /> : null}
    </Pressable>
  );
  return (
    <Sheet visible={visible} onClose={onClose} title="Channel">
      <SheetScrollView accessibilityRole="radiogroup">
        {row(null, "No channel")}
        {channels.map((channel) =>
          row(channel.id, channel.name ?? "channel", channel.type === ChannelType.SERVER_VOICE),
        )}
      </SheetScrollView>
    </Sheet>
  );
}

/** Choose who is tagged on an event, from the people who can see its channel. */
export function AttendeePickerSheet({
  visible,
  serverId,
  members,
  selected,
  loading,
  error,
  onRetry,
  onClose,
  onChange,
}: {
  visible: boolean;
  serverId: number;
  members: IUserFull[];
  selected: number[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  onChange: (userIds: number[]) => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { displayName } = useData();
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!visible) setQuery("");
  }, [visible]);
  const people = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    return members
      .map((member) => ({ member, name: displayName(member.id, serverId, member) }))
      .filter(({ member, name }) => !wanted || `${name} ${member.username}`.toLowerCase().includes(wanted))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [members, query, displayName, serverId]);
  const toggle = (userId: number) =>
    onChange(selected.includes(userId) ? selected.filter((id) => id !== userId) : [...selected, userId]);

  return (
    <Sheet visible={visible} onClose={onClose} title="Attendees">
      <TextField
        value={query}
        onChangeText={setQuery}
        placeholder="Search people in this channel"
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel="Search people in this channel"
      />
      {loading ? (
        <ActivityIndicator color={colors.accent} style={styles.loading} />
      ) : error ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>{error}</Text>
          <Button title="Try again" variant="secondary" onPress={onRetry} />
        </View>
      ) : (
        <SheetScrollView keyboardShouldPersistTaps="handled" style={styles.people}>
          {people.map(({ member, name }) => {
            const chosen = selected.includes(member.id);
            return (
              <Pressable
                key={member.id}
                onPress={() => toggle(member.id)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: chosen }}
                accessibilityLabel={name}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <Avatar name={name} media={member.icon} shape={member.avatarShape} size={30} />
                <Text style={styles.rowLabel} numberOfLines={1}>
                  {name}
                </Text>
                <View style={[styles.check, chosen && styles.checkChosen]}>
                  {chosen ? <Icon name="check" size={14} color={colors.onAccent} /> : null}
                </View>
              </Pressable>
            );
          })}
          {people.length === 0 ? (
            <Text style={styles.noticeText}>
              {members.length === 0 ? "Nobody else can see this channel." : "Nobody matches that search."}
            </Text>
          ) : null}
        </SheetScrollView>
      )}
      <Button
        title={selected.length === 0 ? "Done" : `Done · ${selected.length} tagged`}
        onPress={onClose}
        style={styles.done}
      />
    </Sheet>
  );
}

const useStyles = makeStyles((colors, type) => ({
  readout: {
    ...type.title,
    textAlign: "center",
    fontVariant: ["tabular-nums"],
    paddingBottom: 4,
  },
  heading: {
    ...type.label,
    marginTop: 10,
    marginBottom: 6,
    marginLeft: 2,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  cell: {
    // six to a row, whatever the sheet's width
    flexBasis: "14%",
    flexGrow: 1,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
  },
  cellSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  cellText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  cellTextSelected: {
    color: colors.onAccent,
    fontWeight: "600",
  },
  pressed: {
    backgroundColor: colors.surfaceHover,
  },
  actions: {
    flexDirection: "row",
    gap: 8,
    marginVertical: 8,
  },
  action: {
    flex: 1,
    minHeight: 40,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 46,
    paddingHorizontal: 10,
    borderRadius: radius.lg,
  },
  rowLabel: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
  },
  check: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.border,
  },
  checkChosen: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  people: {
    marginTop: 8,
  },
  loading: {
    marginVertical: 28,
  },
  notice: {
    gap: 12,
    paddingVertical: 16,
  },
  noticeText: {
    ...type.small,
    color: colors.faint,
    textAlign: "center",
    paddingVertical: 12,
  },
  done: {
    marginTop: 10,
  },
}));
