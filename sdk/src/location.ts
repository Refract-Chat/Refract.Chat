import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";
import { parseLinks } from "./messageLinks.js";

/** The latitude range represented by Web Mercator raster maps. */
export const MAP_MAX_LATITUDE = 85.05112878;
export const MAP_TILE_SIZE = 256;
export const MAP_MIN_ZOOM = 1;
export const MAP_MAX_ZOOM = 19;

export interface MapLocation {
  latitude: number;
  longitude: number;
  zoom: number;
}

export interface MapViewport {
  latitude: number;
  longitude: number;
  width: number;
  height: number;
}

/** The marker and the geographic frame the sender chose, independent of screen size. */
export interface SharedMapLocation {
  marker: { latitude: number; longitude: number };
  center: { latitude: number; longitude: number };
  zoom: number;
  width: number;
  height: number;
  /** Ordinary OpenStreetMap URL, without the optional Refract framing fields. */
  url: string;
}

export interface MessageLocation extends SharedMapLocation {
  start: number;
  end: number;
  text: string;
}

const DEFAULT_MAP_WIDTH = 420;
const DEFAULT_MAP_HEIGHT = 240;
const MAX_MAP_DIMENSION = 2048;

function mapDimensions(width: number, height: number): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64)
    return { width: DEFAULT_MAP_WIDTH, height: DEFAULT_MAP_HEIGHT };
  const scale = Math.min(1, MAX_MAP_DIMENSION / Math.max(width, height));
  const normalizedWidth = Math.max(64, Math.round(width * scale));
  return {
    width: normalizedWidth,
    height: Math.max(
      64,
      Math.ceil(normalizedWidth / 8),
      Math.min(MAX_MAP_DIMENSION, normalizedWidth * 8, Math.round(height * scale)),
    ),
  };
}

function openStreetMapUrl(
  marker: SharedMapLocation["marker"],
  center: SharedMapLocation["center"],
  zoom: number,
): string {
  return `https://www.openstreetmap.org/?mlat=${marker.latitude.toFixed(6)}&mlon=${marker.longitude.toFixed(6)}#map=${Math.round(zoom)}/${center.latitude.toFixed(6)}/${center.longitude.toFixed(6)}`;
}

/** Continuous zoom for map gestures; shared links still use an integer level. */
export function clampMapZoom(zoom: number): number {
  return Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, Number.isFinite(zoom) ? zoom : 15));
}

/** Normalize coordinates before projection or sharing a map link. */
export function clampLocation(latitude: number, longitude: number, zoom = 15): MapLocation {
  const finiteLatitude = Number.isFinite(latitude) ? latitude : 0;
  const finiteLongitude = Number.isFinite(longitude) ? longitude : 0;
  return {
    latitude: Math.max(-MAP_MAX_LATITUDE, Math.min(MAP_MAX_LATITUDE, finiteLatitude)),
    longitude: ((((finiteLongitude + 180) % 360) + 360) % 360) - 180,
    zoom: Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, Math.round(Number.isFinite(zoom) ? zoom : 15))),
  };
}

/** World-pixel coordinates at the requested integer zoom, using 256px tiles. */
export function projectLocation(latitude: number, longitude: number, zoom: number): { x: number; y: number } {
  const location = clampLocation(latitude, longitude, zoom);
  const size = MAP_TILE_SIZE * 2 ** location.zoom;
  const sine = Math.sin((location.latitude * Math.PI) / 180);
  return {
    x: ((location.longitude + 180) / 360) * size,
    y: Math.max(0, Math.min(size, (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * size)),
  };
}

/** Inverse projection; panning across the date line wraps longitude. */
export function unprojectLocation(x: number, y: number, zoom: number): { latitude: number; longitude: number } {
  const level = clampLocation(0, 0, zoom).zoom;
  const size = MAP_TILE_SIZE * 2 ** level;
  const pixelX = Number.isFinite(x) ? x : size / 2;
  const pixelY = Math.max(0, Math.min(size, Number.isFinite(y) ? y : size / 2));
  const latitude = (Math.atan(Math.sinh(Math.PI * (1 - (2 * pixelY) / size))) * 180) / Math.PI;
  const location = clampLocation(latitude, (pixelX / size) * 360 - 180, level);
  return { latitude: location.latitude, longitude: location.longitude };
}

/** World pixels at fractional zoom, so map content follows a pinch continuously. */
export function projectMapLocation(latitude: number, longitude: number, zoom: number): { x: number; y: number } {
  const level = clampMapZoom(zoom);
  const tileZoom = Math.floor(level);
  const scale = 2 ** (level - tileZoom);
  const point = projectLocation(latitude, longitude, tileZoom);
  return { x: point.x * scale, y: point.y * scale };
}

/** Inverse continuous projection, including date-line wrapping and polar bounds. */
export function unprojectMapLocation(x: number, y: number, zoom: number): { latitude: number; longitude: number } {
  const level = clampMapZoom(zoom);
  const scale = 2 ** (level - Math.floor(level));
  return unprojectLocation(x / scale, y / scale, Math.floor(level));
}

/** Pin offset from a map's center, using the same world copy in every renderer. */
export function mapMarkerOffset(
  marker: SharedMapLocation["marker"],
  center: SharedMapLocation["center"],
  zoom: number,
) {
  const point = projectMapLocation(marker.latitude, marker.longitude, zoom);
  const origin = projectMapLocation(center.latitude, center.longitude, zoom);
  const worldSize = MAP_TILE_SIZE * 2 ** clampMapZoom(zoom);
  return {
    x: ((((point.x - origin.x + worldSize / 2) % worldSize) + worldSize) % worldSize) - worldSize / 2,
    y: point.y - origin.y,
  };
}

/** A normal map URL with optional framing fields for the same view inside chat. */
export function buildOpenStreetMapLocation(
  latitude: number,
  longitude: number,
  zoom = 15,
  viewport?: MapViewport,
): string {
  const location = clampLocation(latitude, longitude, zoom);
  const level = clampMapZoom(zoom);
  const center = viewport ? clampLocation(viewport.latitude, viewport.longitude, level) : location;
  const url = new URL(openStreetMapUrl(location, center, level));
  if (viewport || level !== Math.round(level)) url.searchParams.set("refract_zoom", String(level));
  if (viewport) {
    const size = mapDimensions(viewport.width, viewport.height);
    url.searchParams.set("refract_view", `${size.width}x${size.height}`);
  }
  return url.href;
}

/** Parse only direct pin links on OpenStreetMap; never fetch a supplied URL to discover a map. */
export function parseOpenStreetMapLocation(value: string): SharedMapLocation | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !["www.openstreetmap.org", "openstreetmap.org"].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/"
  )
    return null;
  const number = (value: string | null, min: number, max: number): number | null => {
    if (value === null || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
  };
  // Six-decimal URL coordinates round the Mercator edge slightly beyond the
  // projection's exact bound. Accept that rounding and project at the edge.
  const roundedLatitudeLimit = Number(MAP_MAX_LATITUDE.toFixed(6));
  const readLatitude = (value: string | null) => {
    const latitude = number(value, -roundedLatitudeLimit, roundedLatitudeLimit);
    return latitude === null ? null : Math.max(-MAP_MAX_LATITUDE, Math.min(MAP_MAX_LATITUDE, latitude));
  };
  const latitude = readLatitude(url.searchParams.get("mlat"));
  const longitude = number(url.searchParams.get("mlon"), -180, 180);
  if (latitude === null || longitude === null) return null;
  const marker = { latitude, longitude };
  let center = marker;
  let zoom = 15;
  if (url.hash) {
    const match = /^#map=([^/]+)\/([^/]+)\/([^/&]+)(?:&.*)?$/.exec(url.hash);
    if (!match) return null;
    const level = number(match[1], MAP_MIN_ZOOM, MAP_MAX_ZOOM);
    const lat = readLatitude(match[2]);
    const lon = number(match[3], -180, 180);
    if (level === null || lat === null || lon === null) return null;
    center = { latitude: lat, longitude: lon };
    zoom = level;
  }
  if (url.searchParams.has("refract_zoom")) {
    const level = number(url.searchParams.get("refract_zoom"), MAP_MIN_ZOOM, MAP_MAX_ZOOM);
    if (level === null) return null;
    zoom = level;
  }
  let width = DEFAULT_MAP_WIDTH;
  let height = DEFAULT_MAP_HEIGHT;
  if (url.searchParams.has("refract_view")) {
    const match = /^(\d{2,4})x(\d{2,4})$/.exec(url.searchParams.get("refract_view") ?? "");
    if (!match) return null;
    width = Number(match[1]);
    height = Number(match[2]);
    if (
      width < 64 ||
      width > MAX_MAP_DIMENSION ||
      height < 64 ||
      height > MAX_MAP_DIMENSION ||
      width / height < 1 / 8 ||
      width / height > 8
    )
      return null;
  }
  return { marker, center, zoom, width, height, url: openStreetMapUrl(marker, center, zoom) };
}

const PROTECTED = new RegExp(
  LITERAL_PATTERN_SOURCE + /|\|\|(?:\\[\s\S]|[^\\])+?\|\||!?\[[^\]\n]*\]\([^\n]*?\)/.source,
  "g",
);

/** Bare map pins outside code, escapes, spoilers and labelled Markdown links. */
export function parseMessageLocations(content: string): MessageLocation[] {
  const protectedRanges = [...content.matchAll(PROTECTED)].map((match) => ({
    start: match.index!,
    end: match.index! + match[0].length,
  }));
  return parseLinks(content).flatMap((link) => {
    if (protectedRanges.some((range) => link.start < range.end && link.end > range.start)) return [];
    const location = parseOpenStreetMapLocation(link.href);
    return location ? [{ ...location, start: link.start, end: link.end, text: link.text }] : [];
  });
}

/** Fit the captured frame without cropping; keep the sender's tile level and map labels. */
export function locationPreviewLayout(location: SharedMapLocation, maxWidth = DEFAULT_MAP_WIDTH) {
  const original = mapDimensions(location.width, location.height);
  const width = Math.min(
    original.width,
    Math.max(1, Number.isFinite(maxWidth) ? Math.min(maxWidth, 1024) : DEFAULT_MAP_WIDTH),
  );
  const scale = width / original.width;
  const height = original.height * scale;
  const zoom = clampMapZoom(location.zoom);
  const tileZoom = Math.floor(zoom);
  const tileSize = MAP_TILE_SIZE * 2 ** (zoom - tileZoom) * scale;
  const count = 2 ** tileZoom;
  const origin = projectMapLocation(location.center.latitude, location.center.longitude, zoom);
  const centerX = origin.x * scale;
  const centerY = origin.y * scale;
  const left = centerX - width / 2;
  const top = centerY - height / 2;
  const tiles: { key: string; url: string; left: number; top: number; size: number }[] = [];
  for (
    let row = Math.max(0, Math.floor(top / tileSize));
    row < Math.min(count, Math.ceil((top + height) / tileSize));
    row++
  ) {
    for (let column = Math.floor(left / tileSize); column < Math.ceil((left + width) / tileSize); column++) {
      tiles.push({
        key: `${tileZoom}/${column}/${row}`,
        url: `https://tile.openstreetmap.org/${tileZoom}/${((column % count) + count) % count}/${row}.png`,
        left: column * tileSize - left,
        top: row * tileSize - top,
        size: tileSize,
      });
    }
  }
  const offset = mapMarkerOffset(location.marker, location.center, zoom);
  const x = offset.x * scale + width / 2;
  const y = offset.y * scale + height / 2;
  return { width, height, tiles, marker: { x, y, visible: x >= 0 && x <= width && y >= 0 && y <= height } };
}
