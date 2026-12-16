// Copies the app icons from the frontend into src/public/brand/ (generated, gitignored), so the
// site and the app share one set. Run by `yarn start` and `yarn build` (`yarn sync`).
import { cpSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(websiteRoot, "src/public/brand");

rmSync(target, { recursive: true, force: true });
cpSync(join(websiteRoot, "../frontend/public/brand/standard"), target, { recursive: true });
console.log("Copied the brand icons.");
