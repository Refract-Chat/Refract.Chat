import React, { useMemo } from "react";
import { Pressable, View } from "react-native";

import { calendarPeriod, localDateValue } from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../../contexts/ThemeContext";
import { formatMonth } from "../../lib/calendar";
import { radius } from "../../theme";
import { Icon } from "../Icon";
import { Text } from "../Text";

/** What a day holds, shown as dots under its number. */
export interface DayMark {
  count: number;
  /** one of them has not been opened yet */
  unread: boolean;
}

/** The month a calendar is on, with a step either way. */
export function MonthBar({
  month,
  onChange,
  children,
}: {
  month: Date;
  onChange: (month: Date) => void;
  /** beside the month's name, such as a way back to today */
  children?: React.ReactNode;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const step = (direction: number) => onChange(new Date(month.getFullYear(), month.getMonth() + direction, 1));
  return (
    <View style={styles.bar}>
      <Pressable
        onPress={() => step(-1)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Previous month"
        style={({ pressed }) => [styles.step, pressed && styles.pressed]}>
        <Icon name="chevron-left" size={20} color={colors.text} />
      </Pressable>
      <Text style={styles.month} accessibilityRole="header" numberOfLines={1}>
        {formatMonth(month)}
      </Text>
      {children}
      <Pressable
        onPress={() => step(1)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Next month"
        style={({ pressed }) => [styles.step, pressed && styles.pressed]}>
        <Icon name="chevron-right" size={20} color={colors.text} />
      </Pressable>
    </View>
  );
}

/**
 * One month as six weeks of days, Monday first, as the web calendar lays it
 * out. Days are "YYYY-MM-DD" values; the days of the months either side fill
 * the first and last weeks, fainter, and can be chosen too.
 */
export function MonthGrid({
  month,
  selected,
  onSelect,
  marks,
}: {
  month: Date;
  selected: string | null;
  onSelect: (day: string) => void;
  marks?: Record<string, DayMark>;
}) {
  const styles = useStyles();
  const days = useMemo(() => calendarPeriod(month, "month").days, [month]);
  const today = localDateValue(new Date());
  const weeks = useMemo(() => Array.from({ length: 6 }, (_, week) => days.slice(week * 7, week * 7 + 7)), [days]);

  return (
    <View>
      <View style={styles.week}>
        {days.slice(0, 7).map((day) => (
          <Text key={day.getDay()} style={styles.weekday}>
            {day.toLocaleDateString([], { weekday: "short" })}
          </Text>
        ))}
      </View>
      {weeks.map((week) => (
        <View key={localDateValue(week[0])} style={styles.week}>
          {week.map((day) => {
            const value = localDateValue(day);
            const mark = marks?.[value];
            const isSelected = value === selected;
            const outside = day.getMonth() !== month.getMonth();
            return (
              <Pressable
                key={value}
                onPress={() => onSelect(value)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`${day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: "numeric" })}${
                  mark?.count ? `, ${mark.count} ${mark.count === 1 ? "event" : "events"}` : ""
                }${mark?.unread ? ", new" : ""}`}
                style={({ pressed }) => [styles.day, pressed && styles.pressed]}>
                <View style={[styles.number, value === today && styles.today, isSelected && styles.selected]}>
                  <Text
                    style={[
                      styles.numberText,
                      outside && styles.outside,
                      value === today && styles.todayText,
                      isSelected && styles.selectedText,
                    ]}>
                    {day.getDate()}
                  </Text>
                </View>
                <View style={styles.dots}>
                  {Array.from({ length: Math.min(3, mark?.count ?? 0) }, (_, index) => (
                    <View key={index} style={[styles.dot, mark?.unread && index === 0 && styles.dotNew]} />
                  ))}
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  step: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.lg,
  },
  month: {
    ...type.heading,
    flex: 1,
    textAlign: "center",
  },
  week: {
    flexDirection: "row",
  },
  weekday: {
    ...type.tiny,
    flex: 1,
    textAlign: "center",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    paddingBottom: 6,
  },
  day: {
    flex: 1,
    alignItems: "center",
    minHeight: 46,
    paddingTop: 3,
    borderRadius: radius.lg,
  },
  pressed: {
    backgroundColor: colors.surfaceHover,
  },
  number: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "transparent",
  },
  today: {
    borderColor: colors.accent,
  },
  selected: {
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  numberText: {
    color: colors.text,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
  },
  outside: {
    color: colors.faint,
  },
  todayText: {
    color: colors.accent,
    fontWeight: "600",
  },
  selectedText: {
    color: colors.onAccent,
    fontWeight: "600",
  },
  dots: {
    flexDirection: "row",
    gap: 3,
    height: 6,
    marginTop: 3,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.accent,
  },
  dotNew: {
    backgroundColor: colors.badge,
  },
}));
