import assert from "node:assert/strict";

import { describe, it } from "mocha";

import {
  COLOR_THEME_CHOICES,
  FUSION_THEME,
  SECRET_LENGTH,
  colorCssVariables,
  findColorTheme,
  isLightColor,
  resolveThemeVariables,
  secretProgress,
} from "../src/colorThemes";
import { COLOR_THEMES } from "../src/types/const";

describe("colour themes", () => {
  it("has a theme for every saved preference value, and Fusion for anything else", () => {
    for (const id of COLOR_THEMES) assert.equal(findColorTheme(id).id, id);
    assert.equal(findColorTheme(undefined), FUSION_THEME);
    assert.equal(findColorTheme("nope"), FUSION_THEME);
    assert.equal(COLOR_THEME_CHOICES.length, COLOR_THEMES.length + 1);
  });

  it("finds the hidden themes by picking the shown ones in turn", () => {
    const shown = COLOR_THEME_CHOICES.filter((theme) => theme !== FUSION_THEME && !theme.hidden);
    let progress = 0;
    for (const theme of shown) progress = secretProgress(progress, theme.id);
    assert.equal(progress, SECRET_LENGTH);
    assert.equal(secretProgress(3, "fusion"), 0);
  });

  it("keeps PURE GOLD separate from the six-theme discovery sequence", () => {
    const gold = findColorTheme("pure-gold");
    assert.equal(gold.name, "PURE GOLD");
    assert.equal(gold.requiresTurbo, true);
    assert.equal(gold.hidden, true);
    assert.equal(SECRET_LENGTH, 6);
    assert.equal(secretProgress(5, "pure-gold"), 0);
    assert.deepEqual(
      COLOR_THEME_CHOICES.filter((theme) => theme.hidden && !theme.requiresTurbo).map((theme) => theme.id),
      ["rainbow", "purple-haze"],
    );
    const resolved = resolveThemeVariables("pure-gold");
    assert.equal(resolved.colors["--primary"], "#ffd343");
    assert.equal(resolved.colors["--fusion-panel"], gold.colors["--secondary"]);
    assert.equal(resolved.glows[0].color, "#ffd343");
  });
});

describe("resolveThemeVariables", () => {
  it("gives Fusion's own solid colours and glows when nothing is chosen", () => {
    const { colors, glows, light } = resolveThemeVariables(undefined);
    assert.equal(colors["--background"], "#080d18");
    assert.equal(colors["--primary"], "#70e3ff");
    assert.equal(colors["--destructive"], "#d4183d");
    assert.equal(colors["--fusion-panel"], "#111c2d");
    assert.equal(colors["--fusion-raised"], "#18253a");
    assert.equal(colors["--fusion-input"], "#0c1626");
    assert.equal(colors["--fusion-hover"], "#243e51");
    assert.equal(colors["--fusion-edge"], "#35485f");
    assert.equal(colors["--fusion-highlight"], "#304156");
    assert.deepEqual(glows, [
      { color: "#1989b2", opacity: 0.18 },
      { color: "#764fd7", opacity: 0.18 },
      { color: "#1f74b7", opacity: 0.14 },
    ]);
    assert.equal(light, false);
  });

  it("derives a theme's surfaces from its colours, as Reduce transparency does on the web", () => {
    const { colors, glows, light } = resolveThemeVariables("oasis");
    const oasis = findColorTheme("oasis").colors;
    assert.equal(colors["--background"], oasis["--background"]);
    assert.equal(colors["--fusion-panel"], oasis["--secondary"]);
    assert.equal(colors["--fusion-overlay"], oasis["--secondary"]);
    assert.equal(colors["--fusion-edge"], oasis["--border"]);
    // #112240 and #163354 half and half
    assert.equal(colors["--fusion-raised"], "#142b4a");
    assert.equal(glows.length, 3);
    assert.equal(glows[0].opacity, 0.18);
    assert.equal(light, false);
    assert.equal(resolveThemeVariables("daylight").light, true);
  });

  it("lays a person's colour CSS over the theme", () => {
    const { colors } = resolveThemeVariables(
      "oasis",
      `/* mine */
      :root {
        --primary: #ff69b4;
        --button-text: var(--background);
        --fusion-panel: rgb(255 0 0 / 50%);
        --border: color-mix(in srgb, var(--primary) 50%, black);
        --foreground: hsl(0, 0%, 100%) !important;
      }
      .sidebar { --primary: #000000; }`,
    );
    assert.equal(colors["--primary"], "#ff69b4");
    assert.equal(colors["--button-text"], findColorTheme("oasis").colors["--background"]);
    assert.equal(colors["--foreground"], "#ffffff");
    // half of pink, half of black
    assert.equal(colors["--border"], "#80355a");
    // translucent red laid over oasis's #0d1b2e background
    assert.equal(colors["--fusion-panel"], "#860e17");
    // the edge follows the new border, since the CSS didn't set it
    assert.equal(colors["--fusion-edge"], "#80355a");
  });

  it("derives surfaces once colour CSS moves Fusion's base colours", () => {
    const { colors } = resolveThemeVariables(undefined, ":root { --secondary: #202020; }");
    assert.equal(colors["--fusion-panel"], "#202020");
    assert.notEqual(colors["--fusion-raised"], "#18253a");
  });

  it("ignores values it can't read, and references that loop", () => {
    const { colors } = resolveThemeVariables(
      undefined,
      ":root { --primary: papayawhip; --accent: var(--accent); --border: var(--missing, #123456); }",
    );
    assert.equal(colors["--primary"], "#70e3ff");
    assert.equal(colors["--accent"], "#20324a");
    assert.equal(colors["--border"], "#123456");
  });

  it("reads the aurora's colour stops, and none as a plain canvas", () => {
    const glow = resolveThemeVariables(
      undefined,
      ":root { --fusion-aurora: radial-gradient(ellipse at 5% 12%, #ff000080, transparent 48%), radial-gradient(circle, rgb(0 0 255 / 25%) 0%, transparent); }",
    ).glows;
    assert.deepEqual(
      glow.map((entry) => entry.color),
      ["#ff0000", "#0000ff"],
    );
    assert.equal(glow[1].opacity, 0.25);
    assert.deepEqual(resolveThemeVariables("rainbow", ":root { --fusion-aurora: none }").glows, []);
  });

  it("only takes variables set on the whole page", () => {
    assert.deepEqual(
      colorCssVariables(
        "html, :root { --a: red; } @media (min-width: 1px) { :root { --b: blue; } } button { --c: green; color: red; }",
      ),
      { "--a": "red" },
    );
  });

  it("tells light colours from dark", () => {
    assert.equal(isLightColor("#ffffff"), true);
    assert.equal(isLightColor("#080d18"), false);
  });
});
