import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { looksLikeAudio } from "../../src/lib/audioFormat";

describe("soundboard audio signatures", () => {
  it("recognizes additional audio containers and rejects mismatched or truncated files", () => {
    const m4a = Buffer.alloc(24);
    m4a.writeUInt32BE(24, 0);
    m4a.write("ftypM4A ", 4, "ascii");
    const samples: [string, Buffer][] = [
      ["m4a", m4a],
      ["aac", Buffer.from([0xff, 0xf1, 0x50, ...Array(9).fill(0)])],
      ["aac", Buffer.from("ADIF".padEnd(16, "\0"))],
      ["flac", Buffer.from("fLaC".padEnd(16, "\0"))],
      ["opus", Buffer.from("OggS".padEnd(16, "\0"))],
    ];
    for (const [extension, buffer] of samples) {
      assert.equal(looksLikeAudio(buffer, extension), true, extension);
      assert.equal(looksLikeAudio(Buffer.from("<html>not audio</html>"), extension), false, extension);
      assert.equal(looksLikeAudio(buffer.subarray(0, 8), extension), false, extension);
    }
    m4a.writeUInt32BE(1000, 0);
    assert.equal(looksLikeAudio(m4a, "m4a"), false);
    assert.equal(looksLikeAudio(Buffer.from([0xff, 0xfb, ...Array(14).fill(0)]), "aac"), false);
  });
});
