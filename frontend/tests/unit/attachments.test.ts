import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import { api } from "@refract-chat/sdk";
import { instanceStore } from "../../src/lib/stores/instanceStore.ts";
import {
  FALLBACK_UPLOAD_LIMITS,
  attachmentKind,
  playableMimeType,
  previewsInline,
  VIDEO_PREVIEW_MAX_BYTES,
  dataTransferHasFiles,
  describeAttachmentRejection,
  filesFromDataTransfer,
  formatFileSize,
  formatFileSizeLimit,
  getFileExtension,
  getMaxFileSizeBytes,
  isPageDrag,
  markPageDrag,
  selectAttachableFiles,
  uploadFileSizeError,
} from "../../src/lib/attachments.ts";
import { readClipboardForPaste } from "../../src/lib/clipboardPaste.ts";
import { clampImageCropView, imageCropRect, imageCropScales } from "../../src/lib/imageCrop.ts";

describe("banner crop geometry", () => {
  const source = { width: 200, height: 100 };
  const frame = { width: 420, height: 140 };

  it("zooms below contain and preserves transparent margins in a signed crop", () => {
    const scales = imageCropScales(source, frame, true);
    assert.equal(scales.contain, 1.4);
    assert.equal(scales.min, 0.35);
    const view = clampImageCropView({ scale: scales.min, x: 175, y: 52.5 }, source, frame, true);
    assert.deepEqual(imageCropRect(view, source, frame, true), { x: -500, y: -150, width: 1200, height: 400 });
  });

  it("keeps chosen off-centre positions instead of silently cropping away their padding", () => {
    const view = clampImageCropView({ scale: 1, x: 30, y: 20 }, source, frame, true);
    assert.deepEqual(view, { scale: 1, x: 30, y: 20 });
    assert.deepEqual(imageCropRect(view, source, frame, true), { x: -30, y: -20, width: 420, height: 140 });
  });

  it("continues filling the frame for avatar and non-banner uploads", () => {
    const view = clampImageCropView({ scale: 0.1, x: 99, y: 99 }, source, frame);
    assert.deepEqual(view, { scale: 2.1, x: 0, y: 0 });
    const crop = imageCropRect(view, source, frame);
    assert.ok(crop.x >= 0 && crop.y >= 0);
    assert.ok(crop.x + crop.width <= source.width);
    assert.ok(crop.y + crop.height <= source.height);
  });

  it("retains actual image overlap and bounded crop dimensions even at extreme drags and aspect ratios", () => {
    for (const size of [{ width: 8192, height: 1 }, { width: 1, height: 8192 }, source]) {
      const scales = imageCropScales(size, frame, true);
      for (const scale of [scales.min, scales.contain, scales.cover, scales.max]) {
        for (const x of [-1e9, 1e9])
          for (const y of [-1e9, 1e9]) {
            const crop = imageCropRect(clampImageCropView({ scale, x, y }, size, frame, true), size, frame, true);
            assert.ok(crop.x < size.width && crop.x + crop.width > 0, JSON.stringify({ size, crop }));
            assert.ok(crop.y < size.height && crop.y + crop.height > 0, JSON.stringify({ size, crop }));
            const limit = 16 * Math.max(size.width, size.height);
            assert.ok(crop.width <= limit && crop.height <= limit);
            assert.ok(Math.abs(crop.x) <= limit && Math.abs(crop.y) <= limit);
          }
      }
    }
  });
});

const limits = {
  attachmentExtensions: ["txt", "png", "zip"],
  imageExtensions: ["png"],
  maxAttachmentsPerMessage: 3,
  maxFileSizeBytes: 8,
};
const file = (name: string, bytes = 1) => new File([new Uint8Array(bytes)], name);

describe("file size preflight", () => {
  it("defaults older instance details to 100 MiB", () => {
    const { maxFileSizeBytes: _unused, ...olderLimits } = limits;
    assert.equal(getMaxFileSizeBytes(olderLimits), 104_857_600);
    assert.equal(getMaxFileSizeBytes(FALLBACK_UPLOAD_LIMITS), 104_857_600);
    assert.equal(formatFileSizeLimit(olderLimits), "100 MB");
  });

  it("rejects unsafe advertised limits by retaining the bounded default", () => {
    for (const value of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "8", null]) {
      const advertised = { ...limits, maxFileSizeBytes: value } as typeof limits;
      assert.equal(getMaxFileSizeBytes(advertised), 104_857_600, String(value));
    }
  });

  it("accepts the exact byte limit and rejects the next byte", () => {
    assert.equal(uploadFileSizeError(file("exact.txt", 8), limits), null);
    assert.match(uploadFileSizeError(file("large.txt", 9), limits)!, /large\.txt.*limit per file/);
    assert.equal(selectAttachableFiles([file("exact.txt", 8), file("large.txt", 9)], 0, limits).accepted.length, 1);
  });

  it("measures UTF-8 file content in bytes", () => {
    const unicode = new File(["😀😀"], "unicode.txt", { type: "text/plain" });
    assert.equal(unicode.size, 8);
    assert.equal(uploadFileSizeError(unicode, limits), null);
    assert.match(uploadFileSizeError(unicode, { ...limits, maxFileSizeBytes: 7 })!, /unicode\.txt.*exceeds/);
  });

  it("uses an updated instance limit on the next selection", () => {
    const candidate = file("changed.txt", 6);
    assert.equal(uploadFileSizeError(candidate, limits), null);
    assert.match(uploadFileSizeError(candidate, { ...limits, maxFileSizeBytes: 4 })!, /changed\.txt.*exceeds/);
  });

  it("explains empty files, including files without a name", () => {
    assert.match(uploadFileSizeError(file("empty.txt", 0), limits)!, /empty\.txt is empty/);
    assert.match(uploadFileSizeError(file("", 0), limits)!, /This file is empty/);
  });

  it("names limits in the largest whole unit, up to gigabytes", () => {
    assert.equal(formatFileSizeLimit({ ...limits, maxFileSizeBytes: 1024 * 1024 * 1024 }), "1 GB");
    assert.equal(formatFileSizeLimit({ ...limits, maxFileSizeBytes: 2.25 * 1024 * 1024 }), "2.25 MB");
    assert.equal(formatFileSizeLimit(limits), "8 B");
  });
});

describe("file sizes", () => {
  it("reads in bytes, KB, MB, GB and TB, counted in 1024s", () => {
    const cases: [number, string][] = [
      [0, "0 B"],
      [512, "512 B"],
      [1023, "1023 B"],
      [1024, "1 KB"],
      [1536, "1.5 KB"],
      [12_800, "12.5 KB"],
      [5 * 1024 * 1024, "5 MB"],
      [734_003_200, "700 MB"],
      [1.5 * 1024 ** 3, "1.5 GB"],
      [3 * 1024 ** 4, "3 TB"],
    ];
    for (const [bytes, expected] of cases) assert.equal(formatFileSize(bytes), expected, String(bytes));
  });

  it("carries a value that rounds up to 1024 into the next unit", () => {
    assert.equal(formatFileSize(1024 * 1024 - 1), "1 MB");
    assert.equal(formatFileSize(1024 ** 3 - 1), "1 GB");
  });

  it("gives nothing for a size that is not a size", () => {
    for (const value of [NaN, -1, Infinity]) assert.equal(formatFileSize(value), "", String(value));
  });
});

describe("attachment selection and feedback", () => {
  it("uses the final extension case-insensitively", () => {
    assert.equal(getFileExtension("notes.backup.TXT"), "txt");
    assert.equal(getFileExtension("no-extension"), null);
    assert.equal(getFileExtension("trailing."), null);
    assert.equal(selectAttachableFiles([file("UPPER.PNG")], 0, limits).accepted.length, 1);
  });

  it("rejects unsupported extensions even when a file claims an allowed MIME type", () => {
    const disguised = new File(["x"], "program.exe", { type: "image/png" });
    const selection = selectAttachableFiles([disguised, file("unnamed")], 0, limits);
    assert.deepEqual(selection.accepted, []);
    assert.deepEqual(selection.rejectedNames, ["program.exe", "unnamed"]);
  });

  it("keeps valid files in order without counting rejected files against available slots", () => {
    const first = file("first.txt");
    const second = file("second.png");
    const selection = selectAttachableFiles(
      [file("bad.exe"), file("empty.txt", 0), first, file("large.zip", 9), second, file("third.txt")],
      1,
      limits,
    );
    assert.deepEqual(selection.accepted, [first, second]);
    assert.deepEqual(selection.rejectedNames, ["bad.exe"]);
    assert.deepEqual(selection.emptyNames, ["empty.txt"]);
    assert.deepEqual(selection.oversizedNames, ["large.zip"]);
    assert.equal(selection.overflowCount, 1);
    const explanation = describeAttachmentRejection(selection)!;
    for (const reason of [
      /unsupported file type: bad\.exe/,
      /only 3 attachments/,
      /large\.zip/,
      /empty files.*empty\.txt/,
    ])
      assert.match(explanation, reason);
  });

  it("accepts no further attachments when all slots are occupied", () => {
    for (const existing of [3, 4]) {
      const selection = selectAttachableFiles([file("one.txt"), file("two.txt")], existing, limits);
      assert.deepEqual(selection.accepted, []);
      assert.equal(selection.overflowCount, 2);
    }
  });

  it("returns no rejection message for an entirely valid selection", () => {
    assert.equal(describeAttachmentRejection(selectAttachableFiles([file("one.txt")], 0, limits)), null);
    assert.equal(describeAttachmentRejection(selectAttachableFiles([], 0, limits)), null);
  });

  it("bounds the displayed list of unsupported filenames", () => {
    const selection = selectAttachableFiles(
      ["a", "b", "c", "d", "e"].map((name) => file(`${name}.exe`)),
      0,
      limits,
    );
    assert.equal(describeAttachmentRejection(selection), "unsupported file type: a.exe, b.exe, c.exe and 2 more");
  });
});

describe("clipboard and drop intake", () => {
  it("pastes image bytes instead of the clipboard's text representation", async () => {
    const result = await readClipboardForPaste(
      {
        read: async () => [
          {
            types: ["image/png", "text/plain"],
            getType: async (type: string) => new Blob([type === "image/png" ? "image bytes" : "image URL"], { type }),
          } as ClipboardItem,
        ],
      },
      true,
    );
    assert.equal(result.text, "");
    assert.equal(result.files.length, 1);
    assert.equal(await result.files[0].text(), "image bytes");
  });

  it("plain-text paste does not request image clipboard access", async (t) => {
    const read = t.mock.fn();
    const result = await readClipboardForPaste({ read, readText: async () => "plain text" }, false);
    assert.deepEqual(result, { text: "plain text", files: [] });
    assert.equal(read.mock.callCount(), 0);
  });

  it("pastes an item's text when its image representation cannot be read", async () => {
    const result = await readClipboardForPaste(
      {
        read: async () => [
          {
            types: ["image/png", "text/plain"],
            getType: async (type: string) => {
              if (type === "image/png") throw new Error("Image unavailable");
              return new Blob(["fallback text"]);
            },
          } as ClipboardItem,
        ],
      },
      true,
    );
    assert.deepEqual(result, { files: [], text: "fallback text" });
  });

  it("ignores ordinary dragged text and absent clipboard data", () => {
    assert.deepEqual(filesFromDataTransfer(null), []);
    assert.equal(dataTransferHasFiles(null), false);
    assert.equal(dataTransferHasFiles({ types: ["text/plain"] } as unknown as DataTransfer), false);
    assert.equal(dataTransferHasFiles({ types: ["text/plain", "Files"] } as unknown as DataTransfer), true);
  });

  it("tells an image dragged off the page apart from files dragged in", () => {
    const types = ["text/uri-list", "Files"];
    const transfer = { types, setData: (type: string) => types.push(type) } as unknown as DataTransfer;
    assert.equal(isPageDrag(transfer), false);
    markPageDrag(transfer);
    assert.equal(isPageDrag(transfer), true);
    assert.equal(dataTransferHasFiles(transfer), true);
    assert.equal(isPageDrag(null), false);
    markPageDrag(null);
  });

  it("prefers actual file items and does not also duplicate the files list", () => {
    const selected = file("selected.png");
    const transfer = {
      items: [
        {
          kind: "string",
          getAsFile: () => {
            throw new Error("Text must not be read as a file");
          },
        },
        { kind: "file", getAsFile: () => null },
        { kind: "file", getAsFile: () => selected },
      ],
      files: [selected, file("duplicate.png")],
    } as unknown as DataTransfer;
    assert.deepEqual(filesFromDataTransfer(transfer), [selected]);
  });

  it("falls back to the files list when items cannot provide any files", () => {
    const selected = file("fallback.txt");
    const transfer = { items: [{ kind: "file", getAsFile: () => null }], files: [selected] } as unknown as DataTransfer;
    assert.deepEqual(filesFromDataTransfer(transfer), [selected]);
  });

  it("gives unnamed pasted images usable names without changing their content", async () => {
    const pasted = new File([new Uint8Array([1, 2, 3])], "", { type: "image/png", lastModified: 123 });
    const [normalized] = filesFromDataTransfer({ files: [pasted] } as unknown as DataTransfer);
    assert.match(normalized.name, /^pasted-.*\.png$/);
    assert.equal(normalized.type, "image/png");
    assert.equal(normalized.lastModified, 123);
    assert.deepEqual(new Uint8Array(await normalized.arrayBuffer()), new Uint8Array([1, 2, 3]));
    assert.deepEqual(selectAttachableFiles([normalized], 0, limits).accepted, [normalized]);
  });

  it("keeps useful original filenames and leaves unknown unnamed files rejectable", () => {
    const original = new File(["x"], "chosen.PNG", { type: "image/png" });
    const unknown = new File(["x"], "");
    const normalized = filesFromDataTransfer({ files: [original, unknown] } as unknown as DataTransfer);
    assert.equal(normalized[0], original);
    assert.equal(normalized[1], unknown);
    assert.deepEqual(selectAttachableFiles(normalized, 0, limits).rejectedNames, ["unnamed file"]);
  });
});

describe("showing attachments", () => {
  it("previews images, plays video and audio, and offers everything else as a download", () => {
    assert.equal(attachmentKind("PNG"), "image");
    assert.equal(attachmentKind("avif"), "image");
    assert.equal(attachmentKind("mp4"), "video");
    assert.equal(attachmentKind("WEBM"), "video");
    assert.equal(attachmentKind("mp3"), "audio");
    assert.equal(attachmentKind("wav"), "audio");
    assert.equal(attachmentKind("ogg"), "audio");
    for (const extension of ["pdf", "zip", "svg", "html", "", null, undefined]) {
      assert.equal(attachmentKind(extension), "file", String(extension));
    }
  });

  it("offers a player for any format a browser may play, and none for ones it never does", () => {
    for (const extension of ["mkv", "MKV", "mov", "m4v", "ogv"]) {
      assert.equal(attachmentKind(extension), "video", extension);
    }
    for (const extension of ["flac", "m4a", "aac", "opus", "oga", "weba", "mka"]) {
      assert.equal(attachmentKind(extension), "audio", extension);
    }
    for (const extension of ["avi", "wmv", "flv"]) {
      assert.equal(attachmentKind(extension), "file", extension);
    }
  });

  it("shows images and reasonably sized videos in place, and leaves the rest for a click", () => {
    assert.equal(previewsInline("image", null), true);
    assert.equal(previewsInline("video", 1_838_900), true);
    assert.equal(previewsInline("video", VIDEO_PREVIEW_MAX_BYTES), true);
    assert.equal(previewsInline("video", VIDEO_PREVIEW_MAX_BYTES + 1), false);
    // an unknown size could be anything, so it waits for Play
    assert.equal(previewsInline("video", null), false);
    assert.equal(previewsInline("audio", 1000), false);
    assert.equal(previewsInline("file", 1000), false);
  });

  it("gives playable files the type a media element accepts, whatever the server sent", () => {
    assert.equal(playableMimeType("mp4"), "video/mp4");
    assert.equal(playableMimeType("webm"), "video/webm");
    assert.equal(playableMimeType("MP3"), "audio/mpeg");
    assert.equal(playableMimeType("wav"), "audio/wav");
    assert.equal(playableMimeType("ogg"), "audio/ogg");
    assert.equal(playableMimeType("mkv"), "video/x-matroska");
    assert.equal(playableMimeType("mov"), "video/quicktime");
    assert.equal(playableMimeType("m4a"), "audio/mp4");
    assert.equal(playableMimeType("flac"), "audio/flac");
    assert.equal(playableMimeType("png"), null);
    assert.equal(playableMimeType(null), null);
  });
});

describe("what the instance allows", () => {
  const getLocalDetails = api.instance.getLocalDetails;
  afterEach(() => {
    api.instance.getLocalDetails = getLocalDetails;
  });

  it("keeps the newest answer, and offers only what is safe when there is none", async () => {
    const answers: ((value: unknown) => void)[] = [];
    api.instance.getLocalDetails = (() => new Promise((resolve) => answers.push(resolve))) as any;
    const older = instanceStore.load();
    const newer = instanceStore.load();
    answers[1]({
      instanceDetails: { uploads: { ...FALLBACK_UPLOAD_LIMITS, maxAttachmentsPerMessage: 3 }, federation: true },
    });
    await newer;
    // a settings change was read after it: this answer is out of date
    answers[0]({ instanceDetails: { uploads: { ...FALLBACK_UPLOAD_LIMITS, maxAttachmentsPerMessage: 9 } } });
    await older;
    assert.equal(instanceStore.get().uploadLimits.maxAttachmentsPerMessage, 3);

    instanceStore.resetAfterFailure();
    assert.equal(instanceStore.get().uploadLimits, FALLBACK_UPLOAD_LIMITS);
    assert.equal(instanceStore.get().usersCanCreateServers, false);
    assert.equal(instanceStore.get().federationEnabled, true);
  });
});
