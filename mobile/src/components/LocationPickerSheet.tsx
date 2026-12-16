import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Keyboard,
  Linking,
  PanResponder,
  Pressable,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from "react-native";
import { Image } from "expo-image";
import {
  buildOpenStreetMapLocation,
  clampMapZoom,
  mapMarkerOffset,
  MAP_MAX_LATITUDE,
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
  MAP_TILE_SIZE,
  projectMapLocation,
  unprojectMapLocation,
} from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { applicationId } from "../lib/applicationId";
import { currentLocation, CurrentLocationError } from "../lib/currentLocation";
import { radius } from "../theme";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Sheet, SheetScrollView } from "./Sheet";
import { Text } from "./Text";

interface LocationPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (url: string) => void;
}

type Point = { x: number; y: number };
type MapTouch = Point & { id: number };
type MapGesture =
  | { type: "pan"; id: number; start: Point; origin: Point; zoom: number }
  | { type: "pinch"; ids: [number, number]; distance: number; anchor: Point; zoom: number };

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Manual pins always work; current location asks for foreground access only on request. */
export function LocationPickerSheet({ visible, onClose, onSelect }: LocationPickerSheetProps) {
  const { height } = useWindowDimensions();
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Share a location"
      style={{ height: Math.min(height * 0.75, 620) }}>
      {visible ? <LocationPicker onClose={onClose} onSelect={onSelect} /> : null}
    </Sheet>
  );
}

function LocationPicker({ onClose, onSelect }: Omit<LocationPickerSheetProps, "visible">) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const [center, setCenter] = useState({ latitude: 20, longitude: 0 });
  const [zoom, setZoom] = useState(2);
  const [pin, setPin] = useState<{ latitude: number; longitude: number } | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tileFailed, setTileFailed] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationSettings, setLocationSettings] = useState(false);
  const locationRequest = useRef(0);
  const locatingRef = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      locationRequest.current++;
    };
  }, []);
  const latest = useRef({ center, zoom, viewport });
  latest.current = { center, zoom, viewport };
  const gestureRef = useRef<MapGesture | null>(null);
  const mayDropPin = useRef(false);
  const mapOffset = useRef({ x: 0, y: 0 });

  const cancelLocation = () => {
    locationRequest.current++;
    locatingRef.current = false;
    setLocating(false);
  };

  const choosePin = (location: { latitude: number; longitude: number }) => {
    cancelLocation();
    setPin(location);
    setLatitude(location.latitude.toFixed(6));
    setLongitude(location.longitude.toFixed(6));
    setError(null);
    setLocationSettings(false);
  };

  const useCurrentLocation = async () => {
    if (locatingRef.current) return;
    locatingRef.current = true;
    const request = ++locationRequest.current;
    const isCurrent = () => active.current && request === locationRequest.current;
    setLocating(true);
    setError(null);
    setLocationSettings(false);
    try {
      const location = await currentLocation(isCurrent);
      if (!location || !isCurrent()) return;
      Keyboard.dismiss();
      setCenter(location);
      setZoom(15);
      choosePin(location);
    } catch (caught) {
      if (isCurrent()) {
        setError(
          caught instanceof Error ? caught.message : "Couldn't find your location. Try again or place a pin manually.",
        );
        setLocationSettings(caught instanceof CurrentLocationError && caught.canOpenSettings);
      }
    } finally {
      if (isCurrent()) {
        locatingRef.current = false;
        setLocating(false);
      }
    }
  };

  const responder = useMemo(() => {
    const touchesOf = (event: GestureResponderEvent): MapTouch[] =>
      event.nativeEvent.touches.map((touch) => ({
        id: touch.identifier,
        // Every finger uses the map's origin, even if a second touch began
        // on another element or the native touch list changes its order.
        x: touch.pageX - mapOffset.current.x,
        y: touch.pageY - mapOffset.current.y,
      }));
    const updateView = (nextCenter: typeof center, nextZoom: number) => {
      // A finger can lift before React commits the preceding move. Rebase
      // the next gesture against the view the move just requested.
      latest.current = { ...latest.current, center: nextCenter, zoom: nextZoom };
      setCenter(nextCenter);
      setZoom(nextZoom);
    };
    const reconcileTouches = (touches: MapTouch[]): boolean => {
      const current = gestureRef.current;
      const state = latest.current;
      if (touches.length >= 2) {
        mayDropPin.current = false;
        if (current?.type === "pinch" && current.ids.every((id) => touches.some((touch) => touch.id === id)))
          return false;
        const [first, second] = touches;
        const middle = midpoint(first, second);
        const origin = projectMapLocation(state.center.latitude, state.center.longitude, state.zoom);
        gestureRef.current = {
          type: "pinch",
          ids: [first.id, second.id],
          distance: Math.max(1, distance(first, second)),
          anchor: {
            x: origin.x + middle.x - state.viewport.width / 2,
            y: origin.y + middle.y - state.viewport.height / 2,
          },
          zoom: state.zoom,
        };
        return true;
      }
      const touch = touches[0];
      if (!touch || (current?.type === "pan" && current.id === touch.id)) return false;
      if (current) mayDropPin.current = false;
      gestureRef.current = {
        type: "pan",
        id: touch.id,
        start: touch,
        origin: projectMapLocation(state.center.latitude, state.center.longitude, state.zoom),
        zoom: state.zoom,
      };
      return true;
    };
    const endGesture = () => {
      gestureRef.current = null;
      mayDropPin.current = false;
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => {
        cancelLocation();
        Keyboard.dismiss();
        mapOffset.current = {
          x: event.nativeEvent.pageX - event.nativeEvent.locationX,
          y: event.nativeEvent.pageY - event.nativeEvent.locationY,
        };
        gestureRef.current = null;
        const touches = touchesOf(event);
        mayDropPin.current = touches.length === 1;
        reconcileTouches(touches);
      },
      onPanResponderStart: (event) => {
        reconcileTouches(touchesOf(event));
      },
      onPanResponderMove: (event) => {
        const touches = touchesOf(event);
        if (reconcileTouches(touches)) return;
        const current = gestureRef.current;
        if (current?.type === "pinch") {
          const first = touches.find((touch) => touch.id === current.ids[0]);
          const second = touches.find((touch) => touch.id === current.ids[1]);
          if (!first || !second) return;
          const middle = midpoint(first, second);
          const nextZoom = clampMapZoom(
            current.zoom + Math.log2(Math.max(1, distance(first, second)) / current.distance),
          );
          const scale = 2 ** (nextZoom - current.zoom);
          const { viewport: size } = latest.current;
          updateView(
            unprojectMapLocation(
              current.anchor.x * scale - middle.x + size.width / 2,
              current.anchor.y * scale - middle.y + size.height / 2,
              nextZoom,
            ),
            nextZoom,
          );
        } else if (current?.type === "pan") {
          const touch = touches.find((item) => item.id === current.id);
          if (!touch || (mayDropPin.current && distance(touch, current.start) < 6)) return;
          mayDropPin.current = false;
          updateView(
            unprojectMapLocation(
              current.origin.x - touch.x + current.start.x,
              current.origin.y - touch.y + current.start.y,
              current.zoom,
            ),
            current.zoom,
          );
        }
      },
      onPanResponderEnd: (event) => {
        // Two fingers becoming one starts a fresh pan at the remaining
        // finger, without re-enabling taps or jumping the map.
        reconcileTouches(touchesOf(event));
      },
      onPanResponderRelease: (event) => {
        const current = gestureRef.current;
        const point = {
          x: event.nativeEvent.pageX - mapOffset.current.x,
          y: event.nativeEvent.pageY - mapOffset.current.y,
        };
        if (mayDropPin.current && current?.type === "pan" && distance(point, current.start) < 6) {
          const state = latest.current;
          const origin = projectMapLocation(state.center.latitude, state.center.longitude, state.zoom);
          choosePin(
            unprojectMapLocation(
              origin.x + point.x - state.viewport.width / 2,
              origin.y + point.y - state.viewport.height / 2,
              state.zoom,
            ),
          );
        }
        endGesture();
      },
      onPanResponderTerminate: endGesture,
      onPanResponderTerminationRequest: () => false,
    });
  }, []);

  const origin = projectMapLocation(center.latitude, center.longitude, zoom);
  const left = origin.x - viewport.width / 2;
  const top = origin.y - viewport.height / 2;
  const tileZoom = Math.floor(zoom);
  const tileSize = MAP_TILE_SIZE * 2 ** (zoom - tileZoom);
  const tileCount = 2 ** tileZoom;
  const tiles: { x: number; y: number; column: number }[] = [];
  if (viewport.width > 0 && viewport.height > 0) {
    for (let y = Math.floor(top / tileSize); y <= Math.floor((top + viewport.height) / tileSize); y++) {
      if (y < 0 || y >= tileCount) continue;
      for (
        let column = Math.floor(left / tileSize);
        column <= Math.floor((left + viewport.width) / tileSize);
        column++
      ) {
        tiles.push({ x: ((column % tileCount) + tileCount) % tileCount, y, column });
      }
    }
  }
  const pinOffset = pin ? mapMarkerOffset(pin, center, zoom) : null;

  const goToCoordinates = () => {
    const lat = latitude.trim() ? Number(latitude) : NaN;
    const lon = longitude.trim() ? Number(longitude) : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > MAP_MAX_LATITUDE || Math.abs(lon) > 180) {
      setError("Enter a latitude between −85.051128 and 85.051128 and longitude between −180 and 180.");
      return;
    }
    Keyboard.dismiss();
    const location = { latitude: lat, longitude: lon };
    setCenter(location);
    setZoom(15);
    choosePin(location);
  };

  return (
    <SheetScrollView fill contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.hint}>
        Drag to explore, pinch to zoom, then tap to drop a pin. You can also enter coordinates.
      </Text>
      <Button
        title="Use my current location"
        icon="map-pin"
        variant="secondary"
        loading={locating}
        onPress={() => void useCurrentLocation()}
      />
      <View style={styles.coordinates}>
        <TextInput
          accessibilityLabel="Latitude"
          placeholder="Latitude"
          placeholderTextColor={colors.faint}
          value={latitude}
          onChangeText={(value) => {
            cancelLocation();
            setLatitude(value);
            setPin(null);
          }}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          style={styles.input}
        />
        <TextInput
          accessibilityLabel="Longitude"
          placeholder="Longitude"
          placeholderTextColor={colors.faint}
          value={longitude}
          onChangeText={(value) => {
            cancelLocation();
            setLongitude(value);
            setPin(null);
          }}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          style={styles.input}
        />
        <Button title="Go" variant="secondary" onPress={goToCoordinates} />
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      {locationSettings ? (
        <Button
          title="Open settings"
          variant="ghost"
          onPress={() =>
            void Linking.openSettings().catch(() =>
              setError("Open your device settings to allow location access, or place a pin manually."),
            )
          }
        />
      ) : null}
      <View style={[styles.mapFrame, { height: Math.max(180, Math.min(height * 0.35, 320)) }]}>
        <View
          {...responder.panHandlers}
          accessibilityLabel="Location map. Drag to move, pinch to zoom and tap to drop a pin."
          style={styles.map}
          onLayout={(event) => setViewport(event.nativeEvent.layout)}>
          <View pointerEvents="none" style={[styles.tileLayer, styles.tileTreatment]}>
            {tiles.map(({ x, y, column }) => (
              <Image
                key={`${tileZoom}/${column}/${y}`}
                source={{
                  uri: `https://tile.openstreetmap.org/${tileZoom}/${x}/${y}.png`,
                  headers: { "User-Agent": `Refract.Chat (${applicationId}; https://refract.chat)` },
                }}
                cachePolicy="disk"
                transition={0}
                onError={() => setTileFailed(true)}
                style={{
                  position: "absolute",
                  width: tileSize,
                  height: tileSize,
                  left: column * tileSize - left,
                  top: y * tileSize - top,
                }}
              />
            ))}
          </View>
          <View pointerEvents="none" style={styles.tileTint} />
          <View pointerEvents="none" style={styles.tileLayer}>
            {pinOffset ? (
              <View
                style={{
                  position: "absolute",
                  left: viewport.width / 2 + pinOffset.x - 14,
                  top: viewport.height / 2 + pinOffset.y - 28,
                }}>
                <Icon name="map-pin" size={28} color={colors.text} fill={colors.accent} />
              </View>
            ) : null}
          </View>
        </View>
        <View style={styles.zoom}>
          <Button
            title="+"
            onPress={() => {
              cancelLocation();
              setZoom((value) => Math.min(MAP_MAX_ZOOM, value + 1));
            }}
            disabled={zoom >= MAP_MAX_ZOOM}
            variant="secondary"
          />
          <Button
            title="−"
            onPress={() => {
              cancelLocation();
              setZoom((value) => Math.max(MAP_MIN_ZOOM, value - 1));
            }}
            disabled={zoom <= MAP_MIN_ZOOM}
            variant="secondary"
          />
        </View>
      </View>
      <Pressable
        accessibilityRole="link"
        onPress={() => void Linking.openURL("https://www.openstreetmap.org/copyright")}>
        <Text style={styles.attribution}>© OpenStreetMap contributors</Text>
      </Pressable>
      {tileFailed ? (
        <Text style={styles.hint}>Some map tiles couldn't load. You can still enter coordinates.</Text>
      ) : null}
      <View style={styles.actions}>
        <Button title="Cancel" variant="ghost" onPress={onClose} />
        <Button
          title="Add location"
          icon="map-pin"
          disabled={!pin}
          onPress={() =>
            pin &&
            onSelect(
              buildOpenStreetMapLocation(pin.latitude, pin.longitude, zoom, {
                latitude: center.latitude,
                longitude: center.longitude,
                width: viewport.width,
                height: viewport.height,
              }),
            )
          }
        />
      </View>
    </SheetScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { gap: 8, paddingBottom: 4 },
  hint: { color: colors.muted, fontSize: 12 },
  coordinates: { flexDirection: "row", gap: 6 },
  input: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 10,
    fontSize: 13,
  },
  mapFrame: {
    overflow: "hidden",
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  map: { flex: 1, backgroundColor: colors.surface },
  tileLayer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, overflow: "hidden" },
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
  zoom: { position: "absolute", right: 8, top: 8, gap: 4 },
  attribution: { color: colors.muted, fontSize: 11, textAlign: "right", paddingVertical: 4 },
  error: { color: colors.danger, fontSize: 12 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
}));
