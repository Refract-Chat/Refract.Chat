import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CALL_HISTORY_POINTS,
  callHistoryPoint,
  CallHistoryStore,
  formatBytes,
  readDataChannels,
  readTransport,
} from "../../src/lib/callStats.ts";

const report = (timestamp: number, bytesSent: number, bytesReceived: number, pairId = "pair", localType = "host") =>
  new Map<string, any>([
    ["t", { id: "t", type: "transport", selectedCandidatePairId: pairId, srtpCipher: "AEAD_AES_128_GCM" }],
    [
      pairId,
      {
        id: pairId,
        type: "candidate-pair",
        timestamp,
        bytesSent,
        bytesReceived,
        currentRoundTripTime: 0.042,
        availableOutgoingBitrate: 2_000_000,
        localCandidateId: "l",
        remoteCandidateId: "r",
      },
    ],
    ["l", { id: "l", type: "local-candidate", protocol: "udp", candidateType: localType }],
    ["r", { id: "r", type: "remote-candidate", address: "203.0.113.5", port: 7882, candidateType: "host" }],
  ]);

describe("call stats", () => {
  it("reads the route, with rates only from the second reading", () => {
    const first = readTransport(report(1_000, 0, 0), null)!;
    assert.equal(first.stats.roundTripMs, 42);
    assert.equal(first.stats.protocol, "udp");
    assert.equal(first.stats.relayed, false);
    assert.equal(first.stats.remoteAddress, "203.0.113.5:7882");
    assert.equal(first.stats.availableSendBitrate, 2_000_000);
    assert.equal(first.stats.srtpCipher, "AEAD_AES_128_GCM");
    assert.equal(first.stats.sendBitrate, null);

    const second = readTransport(report(3_000, 1_000, 2_000), first.sample)!;
    assert.equal(second.stats.sendBitrate, 4_000);
    assert.equal(second.stats.receiveBitrate, 8_000);
  });

  it("starts the rates over on a new candidate pair and spots a relay", () => {
    const first = readTransport(report(1_000, 500, 500), null)!;
    const moved = readTransport(report(3_000, 1_000, 1_000, "other", "relay"), first.sample)!;
    assert.equal(moved.stats.sendBitrate, null);
    assert.equal(moved.stats.relayed, true);
  });

  it("has no route before a pair is chosen", () => {
    assert.equal(readTransport(new Map(), null), null);
  });

  it("counts a data channel open on both transports together", () => {
    const channel = (id: string, bytesSent: number) =>
      new Map([[id, { type: "data-channel", label: "_reliable", bytesSent, bytesReceived: 1, messagesSent: 2 }]]);
    assert.deepEqual(readDataChannels([channel("a", 100), channel("b", 50)]), [
      { label: "_reliable", bytesSent: 150, bytesReceived: 2, messagesSent: 4, messagesReceived: 0 },
    ]);
  });

  it("totals traffic across transports for the graphs", () => {
    const transport = (roundTripMs: number | null, sendBitrate: number | null, receiveBitrate: number | null) =>
      ({ roundTripMs, sendBitrate, receiveBitrate }) as any;
    assert.deepEqual(callHistoryPoint([transport(null, 10, 500), null, transport(40, 200, null)]), {
      pingMs: 40,
      inBitrate: 500,
      outBitrate: 210,
    });
    assert.equal(callHistoryPoint([transport(null, null, null), null]), null);
  });

  it("keeps only the latest history points", () => {
    const history = new CallHistoryStore();
    for (let pingMs = 0; pingMs <= CALL_HISTORY_POINTS; pingMs += 1)
      history.push({ pingMs, inBitrate: null, outBitrate: null });
    assert.equal(history.get().length, CALL_HISTORY_POINTS);
    assert.equal(history.get()[0].pingMs, 1);
    history.clear();
    assert.equal(history.get().length, 0);
  });

  it("formats sizes", () => {
    assert.equal(formatBytes(1_400_000), "1.4 MB");
    assert.equal(formatBytes(820_000), "820 KB");
  });
});
