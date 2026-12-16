import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { parsePm2List } from "../../src/bin/status";

describe("instance status", () => {
  it("reads pm2's process list, after any warning it prints first", () => {
    const now = Date.now();
    const output =
      ">>>> In-memory PM2 is out-of-date, do:\n>>>> $ pm2 update\n" +
      JSON.stringify([
        {
          name: "web",
          pm_id: 0,
          monit: { memory: 104857600, cpu: 3.5 },
          pm2_env: { status: "online", restart_time: 0, pm_uptime: now - 60_000 },
        },
        { name: "inbox", pm_id: 2, monit: { memory: 0, cpu: 0 }, pm2_env: { status: "errored", restart_time: 15 } },
      ]);
    const [web, inbox] = parsePm2List(output);
    assert.equal(web.name, "web");
    assert.equal(web.status, "online");
    assert.equal(web.memoryBytes, 104857600);
    assert.ok(web.uptimeMs! >= 60_000);
    assert.deepEqual(inbox, {
      name: "inbox",
      pmId: 2,
      status: "errored",
      restarts: 15,
      uptimeMs: null,
      memoryBytes: null,
      cpuPercent: null,
    });
  });
});
