import React from "react";
import { Pressable, type PressableProps } from "react-native";

import { useUserProfile, type UserProfileTarget } from "../contexts/UserProfileContext";

/** Share tap/hold behaviour across names, portraits and member rows; someone not known here opens nothing. */
export function UserPressable({
  target,
  children,
  ...props
}: Omit<PressableProps, "onPress" | "onLongPress"> & { target: UserProfileTarget | null }) {
  const { openProfile, openActions } = useUserProfile();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={target ? `View ${target.user.displayName || target.user.username}'s profile` : "View profile"}
      accessibilityHint={"Touch and hold for user actions"}
      {...props}
      disabled={!target || props.disabled}
      onPress={(event) => {
        event.stopPropagation();
        if (target) openProfile(target);
      }}
      onLongPress={(event) => {
        event.stopPropagation();
        if (target) openActions(target);
      }}
      delayLongPress={350}>
      {children}
    </Pressable>
  );
}
