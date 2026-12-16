import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { locationPreviewLayout, type SharedMapLocation } from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { applicationId } from "../lib/applicationId";
import { openExternalUrl } from "../lib/links";
import { openLocationInMaps } from "../lib/mapApps";
import { radius } from "../theme";
import { Icon } from "./Icon";
import { Text } from "./Text";

interface LocationPreviewProps {
  location: SharedMapLocation;
  onLongPress?: () => void;
}

/** The shared map is scaled as a whole, preserving the sender's view and pin. */
export function LocationPreview({ location, onLongPress }: LocationPreviewProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const [availableWidth, setAvailableWidth] = useState(300);
  const [failed, setFailed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opening = useRef(false);
  useEffect(() => {
    setFailed(false);
    setCopyStatus("idle");
  }, [location.center.latitude, location.center.longitude, location.zoom, location.url]);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const layout = locationPreviewLayout(
    location,
    Math.min(availableWidth, 300, (240 * location.width) / location.height),
  );
  const markerSize = 28 * (layout.width / location.width);
  const coordinates = `${location.marker.latitude.toFixed(6)}, ${location.marker.longitude.toFixed(6)}`;
  const open = (href: string) =>
    void openExternalUrl(href).catch(() =>
      Alert.alert("Couldn't open that map", "Check that a browser is installed, then try again."),
    );
  const chooseMap = () => {
    if (opening.current) return;
    opening.current = true;
    void openLocationInMaps(location)
      .catch(() => Alert.alert("Couldn't open that map", "Try again, or copy the coordinates into your maps app."))
      .finally(() => {
        opening.current = false;
      });
  };

  return (
    <View
      style={styles.container}
      onLayout={(event) => {
        const width = Math.max(1, Math.min(300, event.nativeEvent.layout.width));
        setAvailableWidth((previous) => (previous === width ? previous : width));
      }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open shared location at ${coordinates}`}
        accessibilityHint="Choose a maps app"
        onPress={(event) => {
          event.stopPropagation();
          chooseMap();
        }}
        onLongPress={
          onLongPress
            ? (event) => {
                event.stopPropagation();
                onLongPress();
              }
            : undefined
        }
        delayLongPress={350}
        style={[styles.map, { width: layout.width, height: layout.height }]}>
        <View pointerEvents="none" style={[styles.tiles, styles.tileTreatment]}>
          {layout.tiles.map((tile) => (
            <Image
              key={tile.key}
              source={{
                uri: tile.url,
                headers: { "User-Agent": `Refract.Chat (${applicationId}; https://refract.chat)` },
              }}
              cachePolicy="disk"
              transition={0}
              onError={() => setFailed(true)}
              style={{ position: "absolute", width: tile.size, height: tile.size, left: tile.left, top: tile.top }}
            />
          ))}
        </View>
        <View pointerEvents="none" style={styles.tileTint} />
        <View pointerEvents="none" style={styles.tiles}>
          {layout.marker.visible ? (
            <View
              style={{
                position: "absolute",
                left: layout.marker.x - markerSize / 2,
                top: layout.marker.y - markerSize,
              }}>
              <Icon name="map-pin" size={markerSize} color={colors.text} fill={colors.accent} />
            </View>
          ) : null}
        </View>
        <View pointerEvents="none" style={styles.openBadge}>
          <Icon name="arrow-right" size={14} color={colors.text} />
          <Text style={styles.openLabel}>Open in maps</Text>
        </View>
        {failed ? (
          <View pointerEvents="none" style={styles.failure}>
            <Text style={styles.failureText}>Map preview couldn't load. Tap to open location.</Text>
          </View>
        ) : null}
      </Pressable>
      <View style={[styles.caption, { width: layout.width }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Copy coordinates ${coordinates}`}
          onPress={(event) => {
            event.stopPropagation();
            void Clipboard.setStringAsync(coordinates)
              .then(
                () => setCopyStatus("copied"),
                () => setCopyStatus("failed"),
              )
              .finally(() => {
                if (copyTimer.current) clearTimeout(copyTimer.current);
                copyTimer.current = setTimeout(() => setCopyStatus("idle"), 2200);
              });
          }}
          style={styles.copyCoordinates}>
          <Icon name={copyStatus === "copied" ? "check" : "copy"} size={11} color={colors.muted} />
          <Text numberOfLines={1} style={styles.label}>
            {copyStatus === "copied" ? "Copied!" : copyStatus === "failed" ? "Copy failed" : coordinates}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="OpenStreetMap attribution"
          onPress={(event) => {
            event.stopPropagation();
            open("https://www.openstreetmap.org/copyright");
          }}>
          <Text style={styles.attribution}>© OpenStreetMap contributors</Text>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: { width: "100%", maxWidth: 300, marginTop: 4, gap: 4 },
  map: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
  },
  tiles: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  tileTreatment: { filter: [{ brightness: 0.88 }] },
  tileTint: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.accent,
    opacity: 0.05,
  },
  openBadge: {
    position: "absolute",
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: radius.md,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  openLabel: { color: colors.text, fontSize: 12 },
  failure: { position: "absolute", bottom: 0, left: 0, right: 0, padding: 8, backgroundColor: colors.overlay },
  failureText: { color: colors.muted, fontSize: 11 },
  caption: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  copyCoordinates: { flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1 },
  label: { color: colors.muted, fontSize: 12, flexShrink: 1, textDecorationLine: "underline" },
  attribution: { color: colors.faint, fontSize: 10 },
}));
