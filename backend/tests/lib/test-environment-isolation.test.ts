import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { it } from "mocha";

const backendRequire = createRequire(resolve("package.json"));

it("keeps dotenv imports inside the test environment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "refract-env-isolation-"));
  const operatorFile = join(directory, ".env");
  const ownedFile = join(directory, "settings.env");
  const sentinel = "TEST_ENV_ORIGIN=operator\n";
  try {
    await writeFile(operatorFile, sentinel);
    const result = spawnSync(
      process.execPath,
      [
        "--require",
        backendRequire.resolve("./.mocharc.js"),
        "--require",
        backendRequire.resolve("tsx/cjs"),
        "--eval",
        `
          const assert = require("node:assert/strict");
          const fs = require("node:fs");
          fs.writeFileSync(process.env.TEST_SETTINGS_ENV_PATH, "TEST_ENV_ORIGIN=owned\\n");
          delete process.env.TEST_ENV_ORIGIN;
          require(${JSON.stringify(backendRequire.resolve("dotenv"))}).config({ quiet: true });
          assert.equal(process.env.TEST_ENV_ORIGIN, "owned", "default dotenv imports must read the owned file");
        `,
      ],
      {
        cwd: directory,
        env: {
          ...process.env,
          NODE_ENV: "production",
          DOTENV_CONFIG_PATH: operatorFile,
          TEST_SETTINGS_ENV_PATH: ownedFile,
        },
        encoding: "utf8",
        windowsHide: true,
        timeout: 10_000,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(operatorFile, "utf8"), sentinel);
    assert.equal(await readFile(ownedFile, "utf8"), "TEST_ENV_ORIGIN=owned\n");
  } finally {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith("refract-env-isolation-"));
    await rm(directory, { recursive: true, force: true });
  }
});
