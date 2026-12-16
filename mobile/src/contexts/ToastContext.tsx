import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, PanResponder, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon, type IconName } from "../components/Icon";
import { Text } from "../components/Text";
import { shouldDismissToast } from "../lib/toastGesture";
import { useSession } from "./SessionContext";
import { usePreferences } from "./PreferencesContext";
import { makeStyles, useTheme } from "./ThemeContext";

interface ToastNotice {
  id: string;
  title: string;
  description: string;
  icon?: IconName;
  actionLabel?: string;
  onPress?: () => void;
}

const ToastContext = createContext<{ show: (notice: ToastNotice) => void; dismiss: (id: string) => void } | null>(null);

/** One foreground banner on both phones; background notifications remain owned by the operating system. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { user, instanceUrl } = useSession();
  const { preferences } = usePreferences();
  const insets = useSafeAreaInsets();
  const [notice, setNotice] = useState<ToastNotice | null>(null);
  const show = useCallback((next: ToastNotice) => setNotice(next), []);
  const dismiss = useCallback((id: string) => setNotice((current) => (current?.id === id ? null : current)), []);
  const value = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  useEffect(() => setNotice(null), [user?.id, instanceUrl, user?.activeStatus]);
  useEffect(() => {
    if (preferences.enableToastNotifications === false) setNotice(null);
  }, [preferences.enableToastNotifications]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state !== "active") setNotice(null);
    });
    return () => listener.remove();
  }, []);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {notice && user ? (
        <View
          pointerEvents="box-none"
          style={{ position: "absolute", top: insets.top + 8, left: 12, right: 12, zIndex: 1000 }}>
          <ToastCard key={notice.id} notice={notice} onDismiss={() => dismiss(notice.id)} />
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

function ToastCard({ notice, onDismiss }: { notice: ToastNotice; onDismiss: () => void }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const position = useRef(new Animated.ValueXY()).current;
  const [dragging, setDragging] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 8 || gesture.dy < -8,
        onPanResponderGrant: () => setDragging(true),
        onPanResponderMove: (_, gesture) => position.setValue({ x: gesture.dx, y: Math.min(0, gesture.dy) }),
        onPanResponderRelease: (_, gesture) => {
          if (shouldDismissToast(gesture)) dismissRef.current();
          else Animated.spring(position, { toValue: { x: 0, y: 0 }, useNativeDriver: true }).start();
          setDragging(false);
        },
        onPanResponderTerminate: () => {
          position.setValue({ x: 0, y: 0 });
          setDragging(false);
        },
      }),
    [position],
  );
  useEffect(() => {
    if (dragging) return;
    const timer = setTimeout(() => dismissRef.current(), 8000);
    return () => clearTimeout(timer);
  }, [dragging]);

  return (
    <Animated.View
      {...pan.panHandlers}
      style={[styles.card, { transform: position.getTranslateTransform() }]}
      accessibilityLiveRegion="polite"
      onAccessibilityEscape={onDismiss}>
      <Pressable
        onPress={
          notice.onPress
            ? () => {
                onDismiss();
                notice.onPress?.();
              }
            : undefined
        }
        disabled={!notice.onPress}
        accessibilityRole={notice.onPress ? "button" : undefined}
        accessibilityHint={notice.actionLabel}
        style={styles.body}>
        <Icon name={notice.icon ?? "bell"} size={22} color={colors.text} />
        <View style={styles.copy}>
          <Text style={styles.title} numberOfLines={2}>
            {notice.title}
          </Text>
          <Text style={styles.description} numberOfLines={3}>
            {notice.description}
          </Text>
          {notice.actionLabel ? <Text style={styles.action}>{notice.actionLabel}</Text> : null}
        </View>
      </Pressable>
      <Pressable
        onPress={onDismiss}
        accessibilityRole="button"
        accessibilityLabel="Dismiss notification"
        style={styles.close}>
        <Icon name="x" size={18} color={colors.muted} />
      </Pressable>
    </Animated.View>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return context;
}

const useStyles = makeStyles((colors, type) => ({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.overlay,
    shadowColor: colors.shadow,
    shadowOpacity: 0.24,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  body: { flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 16, paddingRight: 48 },
  copy: { flex: 1, gap: 5 },
  title: { ...type.body, fontWeight: "600", color: colors.text },
  description: { ...type.small, color: colors.muted },
  action: { ...type.small, color: colors.accent, fontWeight: "600" },
  close: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
  },
}));
