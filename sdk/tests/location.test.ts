import assert from "node:assert/strict";
import { describe, it } from "mocha";
import {
  MAP_MAX_LATITUDE,
  buildOpenStreetMapLocation,
  clampLocation,
  clampMapZoom,
  projectMapLocation,
  unprojectMapLocation,
  projectLocation,
  unprojectLocation,
  parseOpenStreetMapLocation,
  parseMessageLocations,
  locationPreviewLayout,
  mapMarkerOffset,
} from "../src/location.js";

describe("shared map coordinates", () => {
  it("projects fractional zoom continuously and round trips near the date line", () => {
    for (const zoom of [1, 2.25, 8.5, 18.9, 19]) {
      const point = projectMapLocation(-31.9505, 179.9, zoom);
      const origin = projectLocation(-31.9505, 179.9, Math.floor(zoom));
      assert.equal(point.x, origin.x * 2 ** (zoom - Math.floor(zoom)));
      assert.equal(point.y, origin.y * 2 ** (zoom - Math.floor(zoom)));
      const restored = unprojectMapLocation(point.x, point.y, zoom);
      assert.ok(Math.abs(restored.latitude + 31.9505) < 0.000001);
      assert.ok(Math.abs(restored.longitude - 179.9) < 0.000001);
    }
    assert.equal(clampMapZoom(-1), 1);
    assert.equal(clampMapZoom(20), 19);
    assert.equal(clampMapZoom(2.25), 2.25);
    assert.equal(clampMapZoom(NaN), 15);
  });

  it("projects the world centre and round trips locations in both hemispheres", () => {
    assert.deepEqual(projectLocation(0, 0, 1), { x: 256, y: 256 });
    for (const [latitude, longitude] of [
      [-31.9505, 115.8605],
      [51.5074, -0.1278],
      [85, 179.9],
    ]) {
      const pixel = projectLocation(latitude, longitude, 15);
      const actual = unprojectLocation(pixel.x, pixel.y, 15);
      assert.ok(Math.abs(actual.latitude - latitude) < 0.000001);
      assert.ok(Math.abs(actual.longitude - longitude) < 0.000001);
    }
  });

  it("wraps panning over the date line and bounds polar coordinates and zoom", () => {
    assert.deepEqual(clampLocation(90, 190, 50), { latitude: MAP_MAX_LATITUDE, longitude: -170, zoom: 19 });
    assert.deepEqual(clampLocation(-90, -190, -5), { latitude: -MAP_MAX_LATITUDE, longitude: 170, zoom: 1 });
    assert.equal(unprojectLocation(768, 256, 1).longitude, 0);
    assert.equal(unprojectLocation(-256, 256, 1).longitude, 0);
    assert.ok(Math.abs(unprojectLocation(256, -100, 1).latitude - MAP_MAX_LATITUDE) < 0.000001);
    assert.ok(Number.isFinite(projectLocation(90, 0, 15).y));
    assert.deepEqual(clampLocation(NaN, Infinity, NaN), { latitude: 0, longitude: 0, zoom: 15 });
  });

  it("shares a six-decimal marker and matching view in an ordinary OpenStreetMap link", () => {
    const url = new URL(buildOpenStreetMapLocation(-31.9505, 115.8605, 15));
    assert.equal(url.origin, "https://www.openstreetmap.org");
    assert.equal(url.searchParams.get("mlat"), "-31.950500");
    assert.equal(url.searchParams.get("mlon"), "115.860500");
    assert.equal(url.hash, "#map=15/-31.950500/115.860500");
  });

  it("captures a panned view and fractional zoom separately from its marker", () => {
    const shared = buildOpenStreetMapLocation(-31.9505, 115.8605, 14.375, {
      latitude: -31.951,
      longitude: 115.862,
      width: 528,
      height: 288,
    });
    const location = parseOpenStreetMapLocation(shared)!;
    assert.deepEqual(location.marker, { latitude: -31.9505, longitude: 115.8605 });
    assert.deepEqual(location.center, { latitude: -31.951, longitude: 115.862 });
    assert.equal(location.zoom, 14.375);
    assert.equal(location.width, 528);
    assert.equal(location.height, 288);
    assert.equal(new URL(location.url).hash, "#map=14/-31.951000/115.862000");
    assert.equal(new URL(location.url).searchParams.has("refract_view"), false);
    assert.equal(new URL(location.url).searchParams.get("mlat"), "-31.950500");
  });

  it("gives older pin links a useful frame without following a link", () => {
    const location = parseOpenStreetMapLocation(buildOpenStreetMapLocation(51.5074, -0.1278, 15))!;
    assert.equal(location.zoom, 15);
    assert.deepEqual(location.center, location.marker);
    assert.equal(location.width, 420);
    assert.equal(location.height, 240);
    assert.equal(parseOpenStreetMapLocation("https://openstreetmap.org/?mlat=10&mlon=20")!.zoom, 15);
  });

  it("round trips pins and captured centers at both Mercator latitude edges", () => {
    for (const latitude of [MAP_MAX_LATITUDE, -MAP_MAX_LATITUDE]) {
      const location = parseOpenStreetMapLocation(
        buildOpenStreetMapLocation(latitude, 0, 3.5, {
          latitude,
          longitude: 10,
          width: 528,
          height: 288,
        }),
      )!;
      assert.ok(location);
      assert.equal(location.marker.latitude, latitude);
      assert.equal(location.center.latitude, latitude);
      assert.ok(locationPreviewLayout(location).tiles.length > 0);
    }
  });

  it("refuses lookalike hosts, unsafe URLs and invalid map dimensions or coordinates", () => {
    const valid = buildOpenStreetMapLocation(10, 20, 15);
    for (const url of [
      valid.replace("www.openstreetmap.org", "www.openstreetmap.org.evil.test"),
      valid.replace("www.openstreetmap.org", "www.openstreetmap.org@evil.test"),
      valid.replace("https:", "javascript:"),
      valid.replace("https:", "http:"),
      valid.replace("/?", "/user?"),
      valid.replace(".org/", ".org:8443/"),
      valid.replace("mlat=10.000000", "mlat=NaN"),
      valid.replace("mlon=20.000000", "mlon=181"),
      valid.replace("#map=15/", "#map=20/"),
      valid.replace("#map=15/10.000000", "#map=15/91"),
      valid.replace("#map", "&refract_zoom=Infinity#map"),
      ...["0x0", "64x2048", "2048x64", "9999x9999", "528.5x288", "NaNx288"].map((size) =>
        valid.replace("#map", `&refract_view=${size}#map`),
      ),
    ])
      assert.equal(parseOpenStreetMapLocation(url), null, url);
    assert.equal(parseOpenStreetMapLocation("x".repeat(2049)), null);
  });

  it("extracts only visible bare pins with correct message offsets", () => {
    const pin = buildOpenStreetMapLocation(10, 20, 15);
    const second = buildOpenStreetMapLocation(-10, -20, 8.5, {
      latitude: -11,
      longitude: -21,
      width: 360,
      height: 256,
    });
    const content = `Meet here (${pin}). Then ${second}!`;
    const locations = parseMessageLocations(content);
    assert.equal(locations.length, 2);
    assert.equal(locations[1].zoom, 8.5);
    for (const location of locations) assert.equal(content.slice(location.start, location.end), location.text);
    const protectedText = `\`${pin}\`\n\`\`\`text\n${pin}\n\`\`\`\n\\${pin}\n||${pin}||\n||**${pin}**||\n[my map](${pin})`;
    assert.deepEqual(parseMessageLocations(protectedText), []);
  });

  it("preserves geographic framing, tile detail and the marker when a card is resized", () => {
    const location = parseOpenStreetMapLocation(
      buildOpenStreetMapLocation(-31.9505, 115.8605, 14.375, {
        latitude: -31.951,
        longitude: 115.862,
        width: 528,
        height: 288,
      }),
    )!;
    const full = locationPreviewLayout(location, 528);
    const small = locationPreviewLayout(location, 264);
    assert.equal(full.width, 528);
    assert.equal(small.height, 144);
    assert.equal(small.marker.x, full.marker.x / 2);
    assert.equal(small.marker.y, full.marker.y / 2);
    assert.equal(small.marker.visible, true);
    assert.deepEqual(
      small.tiles.map((tile) => tile.url),
      full.tiles.map((tile) => tile.url),
    );
    full.tiles.forEach((tile, index) => {
      assert.match(tile.url, /^https:\/\/tile\.openstreetmap\.org\/14\/\d+\/\d+\.png$/);
      assert.equal(small.tiles[index].left, tile.left / 2);
      assert.equal(small.tiles[index].top, tile.top / 2);
      assert.equal(small.tiles[index].size, tile.size / 2);
    });
    assert.ok(full.tiles.length <= 12);
  });

  it("wraps tiles and markers across the date line and clips offscreen pins", () => {
    const location = parseOpenStreetMapLocation(
      buildOpenStreetMapLocation(0, -179.99, 2.5, {
        latitude: 0,
        longitude: 179.99,
        width: 528,
        height: 288,
      }),
    )!;
    const layout = locationPreviewLayout(location, 264);
    assert.equal(layout.marker.visible, true);
    assert.ok(Math.abs(layout.marker.x - layout.width / 2) < 1);
    assert.ok(
      layout.tiles.every((tile) => /^https:\/\/tile\.openstreetmap\.org\/2\/[0-3]\/[0-3]\.png$/.test(tile.url)),
    );
    const far = { ...location, marker: { latitude: 0, longitude: 0 }, zoom: 15 };
    assert.equal(locationPreviewLayout(far).marker.visible, false);
  });

  it("keeps the same marker copy when it is exactly half a world from the center", () => {
    const location = parseOpenStreetMapLocation(
      buildOpenStreetMapLocation(0, -180, 1, {
        latitude: 0,
        longitude: 0,
        width: 528,
        height: 288,
      }),
    )!;
    assert.equal(mapMarkerOffset(location.marker, location.center, location.zoom).x, -256);
    assert.equal(locationPreviewLayout(location, 528).marker.x, 8);
    assert.equal(locationPreviewLayout(location, 264).marker.x, 4);
  });

  it("keeps the original tile level for fractional zoom just below an integer", () => {
    const zoom = 2.9999999999999996;
    const location = parseOpenStreetMapLocation(
      buildOpenStreetMapLocation(10, 20, zoom, {
        latitude: 10,
        longitude: 20,
        width: 528,
        height: 288,
      }),
    )!;
    assert.equal(location.zoom, zoom);
    assert.ok(locationPreviewLayout(location).tiles.every((tile) => tile.url.includes(".org/2/")));
  });
});
