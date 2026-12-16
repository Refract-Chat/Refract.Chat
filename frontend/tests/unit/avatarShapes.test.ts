import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { AVATAR_SHAPE_PATHS } from "@refract-chat/sdk";

const css = readFileSync(new URL("../../src/styles/profile.css", import.meta.url), "utf8");

/** the path inside one of the stylesheet's mask variables */
function maskPath(variable: string): string {
  const declaration = css.indexOf(`${variable}: url(`);
  assert.ok(declaration >= 0, `${variable} is missing from profile.css`);
  const marker = "%3Cpath d='";
  const pathStart = css.indexOf(marker, declaration) + marker.length;
  return css.slice(pathStart, css.indexOf("'", pathStart));
}

describe("avatar shapes", () => {
  it("draws the same squircle and hexagon the stylesheet masks with", () => {
    assert.equal(AVATAR_SHAPE_PATHS.squircle, maskPath("--mask-squircle"));
    assert.equal(AVATAR_SHAPE_PATHS.hexagon, maskPath("--mask-hexagon"));
  });

  it("keeps every shape inside its 100x100 box", () => {
    for (const [shape, path] of Object.entries(AVATAR_SHAPE_PATHS)) {
      const numbers = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
      assert.ok(
        numbers.every((value) => value >= 0 && value <= 100),
        shape,
      );
    }
  });
});
