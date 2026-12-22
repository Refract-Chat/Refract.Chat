import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";

// Replace native modules while exercising the attachment helper itself in Node.
const sourceUrl = new URL("../src/lib/attachments.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(sourceUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const evaluate = runInThisContext(`(function(require, exports, fetch, Blob) { ${outputText}\n})`, {
  filename: sourceUrl.pathname,
});

function attachments({ imagePicker = {}, documentPicker = {}, media = {}, api = {}, fetchFile } = {}) {
  const modules = {
    "expo-image-picker": {
      UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" },
      VideoExportPreset: { H264_1920x1080: "1080p" },
      ...imagePicker,
    },
    "expo-document-picker": documentPicker,
    "expo-file-system": {},
    "@refract-chat/sdk": { ...sdk, api },
    "./media": {
      formatBytes: (bytes) => `${bytes} bytes`,
      keepUploadedPicture: async () => {},
      ...media,
    },
    "./diskCache": { clearAccountCaches() {} },
    "./attachmentDownloads": { cancelAttachmentDownloads() {} },
  };
  const exports = {};
  evaluate(
    (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    exports,
    fetchFile,
    Blob,
  );
  return exports;
}

const owner = { instanceUrl: "https://chat.example.com", userId: 7 };
const cameraAsset = {
  uri: "file:///cache/capture.jpg",
  type: "image",
  fileName: "IMG_1234.HEIC",
  mimeType: "image/heic",
  width: 1920,
  height: 1080,
};
const capture = { canceled: false, assets: [cameraAsset] };
const photo = {
  uri: cameraAsset.uri,
  name: "IMG_1234.jpg",
  mimeType: "image/jpeg",
  isImage: true,
};

test("camera access must be granted before capture opens", async (t) => {
  let grant;
  const permission = new Promise((resolve) => {
    grant = resolve;
  });
  const request = t.mock.fn(() => permission);
  const launch = t.mock.fn(async () => capture);
  const { takePhoto } = attachments({
    imagePicker: { requestCameraPermissionsAsync: request, launchCameraAsync: launch },
  });
  const pending = takePhoto();
  assert.equal(request.mock.callCount(), 1);
  assert.equal(launch.mock.callCount(), 0);
  grant({ granted: true });
  assert.deepEqual(await pending, [photo]);
  assert.equal(launch.mock.callCount(), 1);
  assert.deepEqual(launch.mock.calls[0].arguments[0].mediaTypes, ["images"]);
});

test("denied camera access explains how to enable it and never opens capture", async (t) => {
  const launch = t.mock.fn();
  const { takePhoto } = attachments({
    imagePicker: {
      requestCameraPermissionsAsync: async () => ({ granted: false }),
      launchCameraAsync: launch,
    },
  });
  await assert.rejects(takePhoto(), /Allow camera access in your device settings/);
  assert.equal(launch.mock.callCount(), 0);
});

test("canceling the camera leaves the attachment draft empty", async () => {
  const { takePhoto } = attachments({
    imagePicker: {
      requestCameraPermissionsAsync: async () => ({ granted: true }),
      launchCameraAsync: async () => ({ canceled: true, assets: null }),
    },
  });
  assert.deepEqual(await takePhoto(), []);
});

test("camera photos respect Smaller photos and receive an uploadable filename without a library name", async (t) => {
  const launch = t.mock.fn(async () => ({ ...capture, assets: [{ ...cameraAsset, fileName: null }] }));
  const { takePhoto } = attachments({
    imagePicker: { requestCameraPermissionsAsync: async () => ({ granted: true }), launchCameraAsync: launch },
  });
  const [captured] = await takePhoto();
  assert.match(captured.name, /^photo-\d+-0\.jpg$/);
  assert.equal(captured.mimeType, "image/jpeg");
  await takePhoto({ smaller: true });
  assert.deepEqual(
    launch.mock.calls.map((call) => call.arguments[0].quality),
    [0.9, 0.6],
  );
});

test("existing library photos and videos keep their correct exported types", async (t) => {
  const launch = t.mock.fn(async () => ({
    canceled: false,
    assets: [
      cameraAsset,
      { uri: "file:///cache/video.mp4", type: "video", fileName: "clip.MOV", mimeType: "video/quicktime" },
    ],
  }));
  const { pickMedia } = attachments({ imagePicker: { launchImageLibraryAsync: launch } });
  assert.deepEqual(await pickMedia({ smaller: true }), [
    photo,
    { uri: "file:///cache/video.mp4", name: "clip.mp4", mimeType: "video/mp4", isImage: false },
  ]);
  const options = launch.mock.calls[0].arguments[0];
  assert.equal(options.allowsMultipleSelection, true);
  assert.equal(options.quality, 0.6);
  assert.equal(options.preferredAssetRepresentationMode, "compatible");
});

test("existing files are picked into the cache and cancellation returns no attachments", async (t) => {
  const pick = t.mock.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///cache/notes.txt", name: "notes.txt", mimeType: "text/plain" }],
  }));
  const { pickDocuments } = attachments({ documentPicker: { getDocumentAsync: pick } });
  assert.deepEqual(await pickDocuments(), [
    { uri: "file:///cache/notes.txt", name: "notes.txt", mimeType: "text/plain", isImage: false },
  ]);
  assert.deepEqual(pick.mock.calls[0].arguments[0], { multiple: true, copyToCacheDirectory: true });
  pick.mock.mockImplementation(async () => ({ canceled: true, assets: null }));
  assert.deepEqual(await pickDocuments(), []);
});

test("a camera photo uses the message upload pipeline and retains its local preview", async (t) => {
  const guid = "media:chat.example.com:d479de4c-ad01-413e-bf47-5d85cfdb0ceb";
  const upload = t.mock.fn(async () => ({ media: { id: 42, guid, url: "/api/v1/media/message_attachment/photo-id" } }));
  const keep = t.mock.fn(async () => {});
  const fetchFile = t.mock.fn(async () => ({ blob: async () => new Blob(["photo bytes"]) }));
  const { takePhoto, uploadAttachment } = attachments({
    imagePicker: {
      requestCameraPermissionsAsync: async () => ({ granted: true }),
      launchCameraAsync: async () => capture,
    },
    api: { media: { uploadMediaFile: upload } },
    media: { keepUploadedPicture: keep },
    fetchFile,
  });
  const [captured] = await takePhoto();
  const pending = await uploadAttachment(captured, owner);
  assert.equal(fetchFile.mock.calls[0].arguments[0], cameraAsset.uri);
  const input = upload.mock.calls[0].arguments[0];
  assert.equal(input.mediaType, sdk.MediaType.MESSAGE_ATTACHMENT);
  assert.equal(input.filename, "IMG_1234.jpg");
  assert.equal(input.file.type, "image/jpeg");
  assert.equal(await input.file.text(), "photo bytes");
  assert.deepEqual(pending, {
    id: 42,
    media: { guid, url: cameraAsset.uri, filename: "IMG_1234.jpg", extension: "jpg", size: 11, createdAt: null },
  });
  assert.deepEqual(keep.mock.calls[0].arguments, [
    owner,
    cameraAsset.uri,
    "/api/v1/media/message_attachment/photo-id",
    "jpg",
  ]);
});

test("captured photos obey the instance's file type and size limits", async (t) => {
  const upload = t.mock.fn();
  const fetchFile = t.mock.fn(async () => ({ blob: async () => new Blob(["photo bytes"]) }));
  const { uploadAttachment, UploadRefused } = attachments({ api: { media: { uploadMediaFile: upload } }, fetchFile });
  await assert.rejects(uploadAttachment(photo, owner, { attachmentExtensions: ["png"] }), UploadRefused);
  assert.equal(fetchFile.mock.callCount(), 0);
  await assert.rejects(uploadAttachment(photo, owner, { maxFileSizeBytes: 1 }), /exceeds the 1 bytes limit/);
  assert.equal(upload.mock.callCount(), 0);
});

// ---- what can be done with a picture someone sent (src/lib/imageActions.ts) ----

const imageActionsUrl = new URL("../src/lib/imageActions.ts", import.meta.url);
const imageActionsSource = ts.transpileModule(readFileSync(imageActionsUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const evaluateImageActions = runInThisContext(`(function(require, exports) { ${imageActionsSource}\n})`, {
  filename: imageActionsUrl.pathname,
});

/** The module over a pretend phone: its files, clipboard, share sheet and photo library. */
function imageActions({ library, canShare = true, permission = { granted: true } } = {}) {
  const phone = { files: new Map(), downloads: [], shared: [], clipboard: [], saved: [], asked: [] };
  class Directory {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
    }
    create() {}
  }
  class File {
    constructor(...parts) {
      this.uri = parts.map((part) => part.uri ?? part).join("/");
      this.name = this.uri.split("/").pop();
    }
    get exists() {
      return phone.files.has(this.uri);
    }
    delete() {
      phone.files.delete(this.uri);
    }
    async copy(target) {
      assert.ok(phone.files.has(this.uri), `No such file: ${this.uri}`);
      phone.files.set(target.uri, phone.files.get(this.uri));
    }
    async base64() {
      return Buffer.from(phone.files.get(this.uri)).toString("base64");
    }
    static async downloadFileAsync(url, target, options) {
      phone.downloads.push({ url, headers: options.headers });
      phone.files.set(target.uri, `bytes of ${url}`);
      return target;
    }
  }
  const modules = {
    "expo-clipboard": { setImageAsync: async (data) => phone.clipboard.push(data) },
    "expo-file-system": { Directory, File, Paths: { cache: "file:///cache" } },
    "expo-sharing": {
      isAvailableAsync: async () => canShare,
      shareAsync: async (uri, options) => phone.shared.push({ uri, ...options }),
    },
    "expo-media-library": library ?? {
      requestPermissionsAsync: async (writeOnly) => {
        phone.asked.push(writeOnly);
        return permission;
      },
      Asset: { create: async (uri) => phone.saved.push(uri) },
    },
  };
  const exports = {};
  evaluateImageActions((name) => {
    // an app built before the photo library was added has no such native module
    if (modules[name] === "missing") throw new Error(`Cannot find native module '${name}'`);
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return { ...exports, phone };
}

const cached = "file:///cache/attachment-previews/3f0c-guid.png";

test("a sent picture is shared and saved under the name it was sent with", () => {
  const { imageFilename, imageMimeType } = imageActions();
  assert.equal(imageFilename({ uri: cached, filename: "Holiday 2026.PNG" }), "Holiday 2026.png");
  // a name with nothing after it takes the picture's own extension
  assert.equal(imageFilename({ uri: cached, filename: "screenshot" }), "screenshot.png");
  assert.equal(imageFilename({ uri: cached, filename: null }), "image.png");
  assert.equal(imageFilename({ uri: "https://cdn.example.com/a/cat.webp?size=large#top" }), "image.webp");
  assert.equal(imageFilename({ uri: "https://cdn.example.com/render", filename: "" }), "image.jpg");
  // nothing in a name can step outside the folder it is written to
  assert.equal(imageFilename({ uri: cached, filename: "../../etc/passwd.png" }), "_.._etc_passwd.png");
  assert.equal(imageFilename({ uri: cached, filename: `${"long".repeat(40)}.jpg` }).length, 84);
  assert.equal(imageMimeType("Holiday 2026.PNG"), "image/png");
  assert.equal(imageMimeType("photo.jpeg"), "image/jpeg");
  assert.equal(imageMimeType("animation.gif"), "image/gif");
  assert.equal(imageMimeType("mystery"), "image/jpeg");
});

test("sharing a sent picture hands the system a copy with its own name and type", async () => {
  const { shareImage, phone } = imageActions();
  phone.files.set(cached, "picture bytes");
  await shareImage({ uri: cached, filename: "holiday.png" });
  assert.deepEqual(phone.shared, [
    { uri: "file:///cache/attachments/images/holiday.png", mimeType: "image/png", dialogTitle: "holiday.png" },
  ]);
  assert.equal(phone.files.get("file:///cache/attachments/images/holiday.png"), "picture bytes");
  // the cached picture the conversation shows is left where it was
  assert.equal(phone.files.get(cached), "picture bytes");
  assert.deepEqual(phone.downloads, []);

  // another picture sent under the same name replaces the copy rather than failing
  phone.files.set("file:///cache/attachment-previews/other.png", "other bytes");
  await shareImage({ uri: "file:///cache/attachment-previews/other.png", filename: "holiday.png" });
  assert.equal(phone.files.get("file:///cache/attachments/images/holiday.png"), "other bytes");

  const unavailable = imageActions({ canShare: false });
  unavailable.phone.files.set(cached, "picture bytes");
  await assert.rejects(unavailable.shareImage({ uri: cached }), /Sharing isn't available/);
  assert.deepEqual(unavailable.phone.shared, []);
});

test("copying a sent picture puts the picture itself on the clipboard", async () => {
  const { copyImage, phone } = imageActions();
  phone.files.set(cached, "picture bytes");
  await copyImage({ uri: cached, filename: "holiday.png" });
  assert.deepEqual(phone.clipboard, [Buffer.from("picture bytes").toString("base64")]);
});

test("saving a sent picture asks only to add to the photos, and saves nothing when refused", async () => {
  const { saveImage, phone } = imageActions();
  phone.files.set(cached, "picture bytes");
  await saveImage({ uri: cached, filename: "holiday.png" });
  // write-only: the app never asks to read the photo library
  assert.deepEqual(phone.asked, [true]);
  assert.deepEqual(phone.saved, ["file:///cache/attachments/images/holiday.png"]);

  const refused = imageActions({ permission: { granted: false } });
  refused.phone.files.set(cached, "picture bytes");
  await assert.rejects(refused.saveImage({ uri: cached }), /Allow Refract\.Chat to add to your photos/);
  assert.deepEqual(refused.phone.saved, []);
});

test("a picture hosted elsewhere is fetched before it is saved, with only the headers it was given", async () => {
  const { saveImage, phone } = imageActions();
  await saveImage({ uri: "https://cdn.example.com/a/cat.webp", filename: "cat.webp" });
  assert.deepEqual(phone.downloads, [{ url: "https://cdn.example.com/a/cat.webp", headers: undefined }]);
  assert.deepEqual(phone.saved, ["file:///cache/attachments/images/cat.webp"]);

  const signedIn = imageActions();
  await signedIn.shareImage({
    uri: "https://chat.example.com/api/v1/media/other/1",
    headers: { Authorization: "Bearer session" },
    filename: "banner.png",
  });
  assert.deepEqual(signedIn.phone.downloads[0].headers, { Authorization: "Bearer session" });
});

test("an app built before saving was added says so instead of failing, and can still share", async () => {
  const { saveImage, shareImage, SaveUnavailable, phone } = imageActions({ library: "missing" });
  phone.files.set(cached, "picture bytes");
  await assert.rejects(saveImage({ uri: cached, filename: "holiday.png" }), (error) => {
    assert.ok(error instanceof SaveUnavailable);
    assert.match(error.message, /use Share instead/);
    return true;
  });
  await shareImage({ uri: cached, filename: "holiday.png" });
  assert.equal(phone.shared.length, 1);
});

// ---- what another app shares into Refract (src/lib/incomingShare.ts) ----

const incomingShareUrl = new URL("../src/lib/incomingShare.ts", import.meta.url);
const incomingShareSource = ts.transpileModule(readFileSync(incomingShareUrl, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const evaluateIncomingShare = runInThisContext(`(function(require, exports) { ${incomingShareSource}\n})`, {
  filename: incomingShareUrl.pathname,
});

/** The module over a pretend phone: what was shared, its copies of the files, and this app's cache. */
function incomingShare({ payloads = [], resolved = [], unsupported = false, failCopy = () => false } = {}) {
  const phone = { files: new Map(), cleared: 0, resolvedCalls: 0, converted: [], released: 0, deleted: [] };
  const pathOf = (parts) => parts.map((part) => part.uri ?? part).join("/");
  class Directory {
    constructor(...parts) {
      this.uri = pathOf(parts);
    }
    create() {}
    get exists() {
      return [...phone.files.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    delete() {
      phone.deleted.push(this.uri);
      for (const uri of [...phone.files.keys()]) if (uri.startsWith(`${this.uri}/`)) phone.files.delete(uri);
    }
  }
  class File {
    constructor(...parts) {
      this.uri = pathOf(parts);
    }
    async copy(target) {
      if (failCopy(this.uri)) throw new Error("unreadable");
      assert.ok(phone.files.has(this.uri), `No such file: ${this.uri}`);
      assert.ok(!phone.files.has(target.uri), `Already there: ${target.uri}`);
      phone.files.set(target.uri, phone.files.get(this.uri));
    }
    async move(target) {
      await this.copy(target);
      phone.files.delete(this.uri);
    }
  }
  for (const payload of resolved)
    if (payload.contentUri) phone.files.set(payload.contentUri, `bytes of ${payload.contentUri}`);
  const release = () => phone.released++;
  const modules = {
    "expo-file-system": { Directory, File, Paths: { cache: "file:///cache" } },
    "expo-image-manipulator": {
      SaveFormat: { JPEG: "jpeg" },
      ImageManipulator: {
        manipulate: (uri) => ({
          release,
          renderAsync: async () => ({
            release,
            saveAsync: async (options) => {
              phone.converted.push({ uri, ...options });
              const saved = `file:///cache/ImageManipulator/${phone.converted.length}.jpg`;
              phone.files.set(saved, `jpeg of ${uri}`);
              return { uri: saved };
            },
          }),
        }),
      },
    },
    "expo-sharing": {
      getSharedPayloads: () => {
        if (unsupported) throw new Error("No app group");
        return phone.cleared ? [] : payloads;
      },
      getResolvedSharedPayloadsAsync: async () => {
        phone.resolvedCalls++;
        return resolved;
      },
      clearSharedPayloads: () => {
        phone.cleared++;
        for (const payload of resolved) if (payload.contentUri) phone.files.delete(payload.contentUri);
      },
    },
    "@refract-chat/sdk": sdk,
  };
  const exports = {};
  evaluateIncomingShare((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  return { ...exports, phone };
}

const shared = (shareType, value, more = {}) => ({ shareType, value, mimeType: "text/plain", ...more });
const sharedFile = (shareType, contentUri, originalName, contentMimeType) => ({
  shareType,
  value: contentUri,
  mimeType: contentMimeType,
  contentUri,
  contentType: shareType,
  contentMimeType,
  originalName,
  contentSize: 10,
});

test("text and a link shared from another app arrive once, without the link being fetched", async () => {
  const payloads = [
    shared("text", " Look at this "),
    shared("url", "https://example.test/page"),
    shared("text", "Look at this"),
  ];
  const { readIncomingShare, phone } = incomingShare({ payloads });
  const share = await readIncomingShare(1000);
  assert.deepEqual(share, {
    id: "share-1000",
    text: "Look at this" + String.fromCharCode(10) + "https://example.test/page",
    files: [],
    dropped: 0,
  });
  // resolving would fetch the page from the phone, to describe it
  assert.equal(phone.resolvedCalls, 0);
  assert.equal(phone.cleared, 1);
  assert.equal(await readIncomingShare(2000), null, "offered once");
  assert.equal(phone.cleared, 1);
});

test("shared files are kept before the share is cleared, iPhone photos go up as JPEG, and names stay safe", async () => {
  const resolved = [
    sharedFile("image", "file:///group/a/IMG_0001.HEIC", "IMG_0001.HEIC", "image/heic"),
    sharedFile("file", "file:///group/b/report.pdf", "../../report.pdf", "application/pdf"),
    sharedFile("video", "file:///group/c/clip", null, "video/mp4"),
    sharedFile("file", "file:///group/d/report.pdf", "report.pdf", "application/pdf"),
    sharedFile("file", "file:///group/e/broken.zip", "broken.zip", "application/zip"),
    sharedFile("text", "", null, "text/plain"),
  ];
  const { readIncomingShare, phone } = incomingShare({
    payloads: resolved.map(({ shareType, value, mimeType }) => ({ shareType, value, mimeType })),
    resolved,
    failCopy: (uri) => uri.endsWith("broken.zip"),
  });
  const share = await readIncomingShare(5);
  const folder = "file:///cache/shared-in/share-5";
  assert.deepEqual(share.files, [
    { uri: `${folder}/IMG_0001.jpg`, name: "IMG_0001.jpg", mimeType: "image/jpeg", isImage: true },
    // only the last part of a name: it can't step outside the folder it is written to
    { uri: `${folder}/report.pdf`, name: "report.pdf", mimeType: "application/pdf", isImage: false },
    { uri: `${folder}/shared-3.mp4`, name: "shared-3.mp4", mimeType: "video/mp4", isImage: false },
    { uri: `${folder}/report-2.pdf`, name: "report-2.pdf", mimeType: "application/pdf", isImage: false },
  ]);
  assert.equal(share.dropped, 1, "the unreadable file is counted, not fatal");
  assert.deepEqual(phone.converted, [{ uri: "file:///group/a/IMG_0001.HEIC", format: "jpeg", compress: 0.9 }]);
  assert.equal(phone.released, 2, "the converter's native objects are let go");
  // the copies outlive the share's own files, which clearing deletes
  assert.equal(phone.cleared, 1);
  assert.equal(phone.files.has("file:///group/b/report.pdf"), false);
  assert.equal(phone.files.get(`${folder}/report-2.pdf`), "bytes of file:///group/d/report.pdf");
});

test("more files than a message takes are counted as dropped, and two of one name both arrive", async () => {
  const resolved = Array.from({ length: 12 }, (_, index) =>
    sharedFile("image", `file:///group/${index}/photo.png`, "photo.png", "image/png"),
  );
  const { readIncomingShare, MAX_SHARED_FILES } = incomingShare({ payloads: resolved, resolved });
  const share = await readIncomingShare(7);
  assert.equal(share.files.length, MAX_SHARED_FILES);
  assert.equal(share.dropped, 2);
  assert.deepEqual(
    share.files.slice(0, 3).map((file) => file.name),
    ["photo.png", "photo-2.png", "photo-3.png"],
  );
});

test("a build that can't take shares reads nothing rather than failing", async () => {
  const { readIncomingShare, phone } = incomingShare({ unsupported: true });
  assert.equal(await readIncomingShare(), null);
  assert.equal(phone.cleared, 0);
});

test("a share waits for its conversation's composer, and one never sent is deleted", () => {
  const { incomingShares, phone } = incomingShare();
  const first = { id: "share-1", text: "one", files: [], dropped: 0 };
  const second = { id: "share-2", text: "two", files: [], dropped: 0 };
  phone.files.set("file:///cache/shared-in/share-1/a.png", "a");
  phone.files.set("file:///cache/shared-in/share-2/b.png", "b");
  const heard = [];
  const stop = incomingShares.subscribe(() => heard.push(incomingShares.current()?.id ?? null));

  incomingShares.receive(first);
  assert.equal(incomingShares.forChannel(9), null, "not given to any conversation yet");
  // a second share before the first went anywhere replaces it
  incomingShares.receive(second);
  assert.equal(phone.files.has("file:///cache/shared-in/share-1/a.png"), false);
  incomingShares.deliver(9);
  assert.equal(incomingShares.forChannel(9), second);
  assert.equal(incomingShares.forChannel(10), null);
  incomingShares.take("share-1");
  assert.equal(incomingShares.forChannel(9), second, "only its own id takes it");
  incomingShares.take("share-2");
  assert.equal(incomingShares.current(), null);
  // its files are uploading from their copies, so taking it keeps them
  assert.equal(phone.files.get("file:///cache/shared-in/share-2/b.png"), "b");

  incomingShares.receive(first);
  incomingShares.discard();
  assert.equal(incomingShares.current(), null);
  assert.deepEqual(heard, ["share-1", "share-2", "share-2", null, "share-1", null]);
  stop();
});

test("a share can go to conversations the person can post in, and attach files to when it has any", () => {
  const { shareTargets } = incomingShare();
  const dm = { id: 1, type: sdk.ChannelType.PRIVATE, name: null };
  const group = { id: 2, type: sdk.ChannelType.PRIVATE, name: "Weekend plans" };
  const general = { id: 3, type: sdk.ChannelType.SERVER_TEXT, name: "general", serverId: 7 };
  const voice = { id: 4, type: sdk.ChannelType.SERVER_VOICE, name: "Lounge", serverId: 7 };
  const announcements = { id: 5, type: sdk.ChannelType.SERVER_TEXT, name: "announcements", serverId: 7 };
  const media = { id: 6, type: sdk.ChannelType.SERVER_TEXT, name: "media", serverId: 8 };
  const noUploads = new Set([1, 5]);
  const targets = (withFiles, query = "") =>
    shareTargets({
      privateChannels: [dm, group],
      servers: [
        { id: 7, name: "Home" },
        { id: 8, name: "Photography" },
        { id: 9, name: "Not loaded yet" },
      ],
      channelsByServer: { 7: { channels: [general, voice, announcements] }, 8: { channels: [media] } },
      can: (permission, channel) => (permission === "send_messages" ? channel.id !== 5 : !noUploads.has(channel.id)),
      privateName: (channel) => channel.name ?? "Alice",
      withFiles,
      query,
    }).map((section) => [section.title, section.data.map((target) => target.title)]);

  assert.deepEqual(targets(false), [
    ["Direct messages", ["Alice", "Weekend plans"]],
    ["Home", ["#general"]],
    ["Photography", ["#media"]],
  ]);
  assert.deepEqual(targets(true), [
    ["Direct messages", ["Weekend plans"]],
    ["Home", ["#general"]],
    ["Photography", ["#media"]],
  ]);
  // by a conversation's name, or its server's
  assert.deepEqual(targets(false, "PHOTO"), [["Photography", ["#media"]]]);
  assert.deepEqual(targets(false, "week"), [["Direct messages", ["Weekend plans"]]]);
});
