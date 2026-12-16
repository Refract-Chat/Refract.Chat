import React, { forwardRef, useState } from "react";
import { TextInput, View, type TextInputInstance, type TextInputProps } from "react-native";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { alpha, fonts, radius } from "../theme";
import { Text } from "./Text";

interface TextFieldProps extends TextInputProps {
  label?: string;
}

export const TextField = forwardRef<TextInputInstance, TextFieldProps>(function TextField(
  { label, style, onFocus, onBlur, ...props },
  ref,
) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);

  return (
    <View style={styles.field}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        ref={ref}
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        keyboardAppearance={colors.light ? "light" : "dark"}
        {...props}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        style={[styles.input, focused && styles.focused, style]}
      />
    </View>
  );
});

const useStyles = makeStyles((colors, type) => ({
  field: {
    gap: 8,
  },
  label: {
    ...type.label,
  },
  input: {
    minHeight: 48,
    paddingHorizontal: 15,
    paddingVertical: 12,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.input,
    color: colors.text,
    fontFamily: fonts.regular,
    fontSize: 16,
  },
  focused: {
    // the web's focus ring: the edge in primary at half strength
    borderColor: alpha(colors.accent, 0.5),
  },
}));
