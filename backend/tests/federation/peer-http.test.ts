import { afterEach, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import dns from "node:dns";
import { randomUUID } from "node:crypto";

import ConfigLibrary from "../../src/lib/config";
import { isPrivateAddress } from "../../src/lib/ipAddress";
import storage from "../../src/redis/redis";
import { PeerDownError, lookupForTests, peerFetch, setPeerFetchForTests } from "../../src/federation/http";

describe("federation: requests to other instances", () => {
  let domain: string;
  let calls: number;
  let answer: () => Promise<Response>;
  const send = () => peerFetch(domain, `https://${domain}/x`, {});

  /** A failure from each window `peerFailed` counts, without waiting the window out. */
  const fail = async () => {
    await storage.federation.releaseThrottle(`peer-failure:${domain}`);
    await assert.rejects(send(), /refused/);
  };

  beforeEach(() => {
    domain = `${randomUUID()}.example`;
    calls = 0;
    answer = async () => {
      throw new Error("refused");
    };
    setPeerFetchForTests((async () => {
      calls += 1;
      return answer();
    }) as typeof fetch);
  });
  afterEach(() => setPeerFetchForTests(null));

  it("leaves a peer alone from its third failure in a row, without calling it", async () => {
    await fail();
    await fail();
    assert.equal(await storage.federation.isPeerDown(domain), false);
    await fail();
    assert.equal(await storage.federation.isPeerDown(domain), true);

    const before = calls;
    await assert.rejects(send(), PeerDownError);
    assert.equal(calls, before);
  });

  it("counts requests failing together as one failure", async () => {
    await Promise.all(Array.from({ length: 8 }, () => assert.rejects(send(), /refused/)));
    assert.equal(await storage.federation.isPeerDown(domain), false);
  });

  it("waits longer each time, up to five minutes", async () => {
    const ttl = () => storage.client.ttl(`federation:peer-down:${domain}`);
    for (let i = 0; i < 3; i += 1) await fail();
    assert.ok((await ttl()) <= 15);
    await storage.client.del(`federation:peer-down:${domain}`);
    await fail();
    assert.ok((await ttl()) > 15);
    for (let i = 0; i < 8; i += 1) {
      await storage.client.del(`federation:peer-down:${domain}`);
      await fail();
    }
    assert.ok((await ttl()) <= 300);
  });

  it("forgets the failures when the peer answers, even with a refusal", async () => {
    await fail();
    await fail();
    answer = async () => new Response("no", { status: 403 });
    assert.equal((await send()).status, 403);

    answer = async () => {
      throw new Error("refused");
    };
    await fail();
    await fail();
    assert.equal(await storage.federation.isPeerDown(domain), false);
  });

  describe("name lookups", () => {
    const realLookup = dns.lookup;
    afterEach(() => {
      (dns as any).lookup = realLookup;
    });

    it("run one at a time and share an answer for the same host", async () => {
      const started: string[] = [];
      const finish: (() => void)[] = [];
      (dns as any).lookup = (hostname: string, _options: unknown, callback: any) => {
        started.push(hostname);
        finish.push(() => callback(null, [{ address: "192.0.2.1", family: 4 }]));
      };
      const look = (hostname: string) =>
        new Promise<string>((resolve, reject) =>
          lookupForTests(hostname, {}, (error, address) => (error ? reject(error) : resolve(address as string))),
        );

      const a = look("a.example");
      const again = look("a.example");
      const b = look("b.example");
      assert.deepEqual(started, ["a.example"]);

      finish[0]();
      assert.equal(await a, "192.0.2.1");
      assert.equal(await again, "192.0.2.1");
      assert.deepEqual(started, ["a.example", "b.example"]);
      finish[1]();
      await b;
    });
  });

  describe("private addresses", () => {
    const realLookup = dns.lookup;
    afterEach(() => {
      (dns as any).lookup = realLookup;
    });
    const resolving = (...addresses: string[]) => {
      (dns as any).lookup = (_hostname: string, _options: unknown, callback: any) =>
        callback(
          null,
          addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
        );
    };
    const look = (hostname: string) =>
      new Promise<string>((resolve, reject) =>
        lookupForTests(hostname, {}, (error, address) => (error ? reject(error) : resolve(address as string))),
      );

    it("are told from public ones", () => {
      for (const address of [
        "10.0.0.5",
        "127.0.0.1",
        "169.254.169.254",
        "100.64.1.1",
        "172.20.0.1",
        "192.168.1.1",
        "0.0.0.0",
        "::",
        "::1",
        "fd00::1",
        "fe80::1",
        "fe80::1%eth0",
        "::ffff:7f00:1",
        "::ffff:10.0.0.5",
      ]) {
        assert.equal(isPrivateAddress(address), true, address);
      }
      for (const address of ["8.8.8.8", "192.0.2.1", "2606:4700::1111", "::ffff:8.8.8.8"]) {
        assert.equal(isPrivateAddress(address), false, address);
      }
    });

    it("refuse a name that resolves to one, outside development", async () => {
      ConfigLibrary.setFederationConfigForTests({ development: false });
      for (const addresses of [
        ["10.0.0.5"],
        ["169.254.169.254"],
        ["::1"],
        ["::ffff:7f00:1"],
        ["192.0.2.1", "127.0.0.1"],
      ]) {
        resolving(...addresses);
        await assert.rejects(look(`${randomUUID()}.example`), /resolves to a private address/, addresses.join());
      }
      resolving("192.0.2.1");
      assert.equal(await look(`${randomUUID()}.example`), "192.0.2.1");

      ConfigLibrary.setFederationConfigForTests({ development: true });
      resolving("127.0.0.1");
      assert.equal(await look(`${randomUUID()}.example`), "127.0.0.1");
    });

    it("refuse one written in the address without connecting, outside development", async () => {
      ConfigLibrary.setFederationConfigForTests({ development: false });
      for (const host of ["127.0.0.1", "0x7f.0.0.1", "[::1]", "10.0.0.5:8443"]) {
        await assert.rejects(peerFetch(domain, `https://${host}/x`, {}), /private address/, host);
      }
      assert.equal(calls, 0);

      ConfigLibrary.setFederationConfigForTests({ development: true });
      answer = async () => new Response("ok");
      assert.equal((await peerFetch(domain, "https://127.0.0.1/x", {})).status, 200);
    });
  });
});
