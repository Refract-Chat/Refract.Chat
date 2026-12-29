import React, { type ReactNode } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { radius } from "../theme";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";

/**
 * The pieces settings pages are built from, in Fusion's card style: a spaced
 * label over a card of rows, each an icon, a label and a value or control.
 */

export function SectionLabel({ children }: { children: string }) {
  const styles = useStyles();
  return <Text style={styles.sectionLabel}>{children}</Text>;
}

export function Card({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  return <View style={styles.card}>{children}</View>;
}

/** A line of explanation under a card. */
export function Hint({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  return <Text style={styles.hint}>{children}</Text>;
}

interface RowProps {
  icon: IconName;
  label: ReactNode;
  value?: string;
  valueColor?: string;
  /** a row that opens something shows a chevron */
  onPress?: () => void;
  last?: boolean;
  /** shown in place of the value, such as a coloured dot */
  accessory?: React.ReactNode;
}

export function Row({ icon, label, value, valueColor, onPress, last, accessory }: RowProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const content = (
    <>
      <Icon name={icon} size={17} color={colors.muted} />
      <Text style={styles.rowLabel}>{label}</Text>
      {accessory}
      {value ? (
        <Text style={[styles.rowValue, valueColor ? { color: valueColor } : null]} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {onPress ? <Icon name="chevron-right" size={17} color={colors.faint} /> : null}
    </>
  );
  if (!onPress) return <View style={[styles.row, !last && styles.rowDivider]}>{content}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, !last && styles.rowDivider, pressed && styles.rowPressed]}>
      {content}
    </Pressable>
  );
}

export function SwitchRow({
  icon,
  label,
  detail,
  value,
  onChange,
  last,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  last?: boolean;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={[styles.row, !last && styles.rowDivider]}>
      <Icon name={icon} size={17} color={colors.muted} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {detail ? <Text style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={label}
        trackColor={{ false: colors.surface, true: colors.accent }}
        thumbColor={value ? colors.onAccent : colors.muted}
        ios_backgroundColor={colors.surface}
      />
    </View>
  );
}

/** A number changed a step at a time, such as a volume: the phone has no slider of its own. */
export function StepperRow({
  icon,
  label,
  value,
  onDecrease,
  onIncrease,
  last,
}: {
  icon: IconName;
  label: string;
  /** as shown, such as "80%" */
  value: string;
  /** absent at the lowest value */
  onDecrease?: () => void;
  /** absent at the highest value */
  onIncrease?: () => void;
  last?: boolean;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const step = (title: string, sign: string, onPress?: () => void) => (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`${title} ${label.toLowerCase()}`}
      accessibilityState={{ disabled: !onPress }}
      style={({ pressed }) => [styles.step, pressed && styles.rowPressed, !onPress && styles.stepDisabled]}>
      <Text style={styles.stepText}>{sign}</Text>
    </Pressable>
  );
  return (
    <View style={[styles.row, !last && styles.rowDivider]}>
      <Icon name={icon} size={17} color={colors.muted} />
      <Text style={styles.rowLabel}>{label}</Text>
      {step("Lower", "−", onDecrease)}
      <Text style={styles.stepValue} accessibilityLabel={`${label}, ${value}`} accessibilityLiveRegion="polite">
        {value}
      </Text>
      {step("Raise", "+", onIncrease)}
    </View>
  );
}

/** A setting with a few named choices, side by side. */
export function ChoiceRow<T extends string>({
  icon,
  label,
  choices,
  value,
  onChange,
  last,
}: {
  icon: IconName;
  label: string;
  choices: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  last?: boolean;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <View style={[styles.choiceRow, !last && styles.rowDivider]}>
      <View style={styles.choiceHeading}>
        <Icon name={icon} size={17} color={colors.muted} />
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
      <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {choices.map((choice) => {
          const selected = choice.value === value;
          return (
            <Pressable
              key={choice.value}
              onPress={() => onChange(choice.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              style={({ pressed }) => [styles.choice, selected && styles.choiceSelected, pressed && styles.rowPressed]}>
              <Text style={[styles.choiceText, selected && styles.choiceTextSelected]}>{choice.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors, type) => ({
  sectionLabel: {
    ...type.label,
    marginTop: 14,
    marginLeft: 4,
  },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
    overflow: "hidden",
  },
  hint: {
    ...type.small,
    color: colors.faint,
    marginHorizontal: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowPressed: {
    backgroundColor: colors.surfaceHover,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowLabel: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
  },
  rowDetail: {
    ...type.small,
    color: colors.faint,
  },
  rowValue: {
    flexShrink: 1,
    color: colors.muted,
    fontSize: 14,
  },
  step: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.input,
  },
  stepDisabled: {
    opacity: 0.4,
  },
  stepText: {
    color: colors.text,
    fontSize: 18,
    fontWeight: "600",
  },
  stepValue: {
    minWidth: 46,
    textAlign: "center",
    color: colors.muted,
    fontSize: 14,
    fontVariant: ["tabular-nums"],
  },
  choiceRow: {
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  choiceHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  choices: {
    flexDirection: "row",
    gap: 6,
    padding: 3,
    borderRadius: radius.md,
    backgroundColor: colors.input,
  },
  choice: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: radius.sm,
  },
  choiceSelected: {
    backgroundColor: colors.accentBg,
  },
  choiceText: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  choiceTextSelected: {
    color: colors.accent,
  },
}));
