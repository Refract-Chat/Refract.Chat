// Fails unless the npm tarball holds only what the SDK means to publish. It runs before every publish (and in
// `ready`), so a stray file can never reach npm just because it landed in dist/ or src/.
import { execFileSync } from "node:child_process";

const ALLOWED = [/^dist\//, /^src\//, /^package\.json$/, /^README\.md$/, /^LICENSE$/];
const FORBIDDEN = [/(^|\/)\.env/i, /(^|\/)\.npmrc$/i, /\.(pem|key|p12|pfx)$/i, /secret/i, /credential/i];

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
const paths = pack.files.map((file) => file.path);

const problems = paths.filter(
  (path) => !ALLOWED.some((rule) => rule.test(path)) || FORBIDDEN.some((rule) => rule.test(path)),
);
if (!paths.includes("dist/index.js") || !paths.includes("dist/index.d.ts")) {
  problems.push("dist/index.js and dist/index.d.ts are missing: build the SDK first");
}

if (problems.length > 0) {
  console.error(`${pack.name}@${pack.version}: refusing to publish:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`${pack.name}@${pack.version}: ${paths.length} files, ${(pack.size / 1024).toFixed(0)} KiB packed`);
